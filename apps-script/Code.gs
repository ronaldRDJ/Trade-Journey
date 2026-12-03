/**
 * CFD journal bridge, with profiles and PINs.
 *
 * Paste this file into Extensions > Apps Script of the "CFD Trading Journal" Google Sheet.
 * The website talks to this script. The script keeps three tabs it creates for itself:
 *   Profiles  one row per person (name, salted PIN hash, failed tries, lock time)
 *   Accounts  one row per trading account (start balance and rule percentages)
 *   Journal   every imported MT5 trade, stamped with its profile and account
 * The older Import and Trades tabs are not used by the website any more.
 */

const PROFILES_SHEET = 'Profiles';
const ACCOUNTS_SHEET = 'Accounts';
const JOURNAL_SHEET = 'Journal';
const IMPORT_SHEET = 'Import';
const SETTINGS_SHEET = 'Settings';
const IMPORT_COLS = 13;
const TRADE_COLS = 14; // the 13 MT5 columns plus the optional original size units (TradingView paper trading)
const MAX_JOURNAL_ROWS = 15000;
const MAX_TRIES = 5;
const LOCK_MINUTES = 15;
const TIME_RE = /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}$/;
const PROFILE_HEAD = ['Profile', 'PIN hash', 'Salt', 'Failed tries', 'Locked until (ms)', 'Created'];
const ACCOUNT_HEAD = ['Profile', 'Account', 'Start balance', 'Max risk per trade', 'Daily loss limit', 'Max loss limit', 'Profit target', 'Min profitable days', 'Min hold (min)', 'Time offset to IST (h)', 'Max share of daily buffer', 'MT5 balance', 'Rules confirmed', 'Created'];
const JOURNAL_HEAD = ['Profile', 'Account', 'Open time (MT5)', 'Ticket', 'Symbol', 'Type', 'Volume', 'Entry', 'SL', 'TP', 'Close time (MT5)', 'Exit', 'Commission', 'Swap', 'Profit', 'Units (TradingView)'];

/** Run this once. It creates the access key the website asks for and writes it to the log. */
function setupToken() {
  const props = PropertiesService.getScriptProperties();
  let token = props.getProperty('JOURNAL_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('JOURNAL_TOKEN', token);
  }
  Logger.log('Your access key: ' + token);
  return token;
}

function doGet() {
  return json_({ ok: true, service: 'cfd-journal' });
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty('JOURNAL_TOKEN');
    if (!token) return json_({ ok: false, error: 'Run setupToken once in the Apps Script editor' });
    if (body.key !== token) return json_({ ok: false, error: 'Wrong access key' });
    const handlers = {
      profiles: listProfiles_,
      createProfile: createProfile_,
      data: readData_,
      import: importRows_,
      addAccount: addAccount_,
      updateAccount: updateAccount_,
      changePin: changePin_
    };
    const fn = handlers[body.action];
    if (!fn) return json_({ ok: false, error: 'Unknown action' });
    return json_(fn(body));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- small pure helpers (unit tested) ---------- */

function hex_(bytes) {
  return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function hashPin_(salt, pin) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pin, Utilities.Charset.UTF_8));
}

function cleanName_(s) {
  const n = String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
  return n;
}

function validName_(s, what, max) {
  const n = cleanName_(s);
  if (!n) throw new Error('Enter a ' + what + '.');
  if (n.length > max) throw new Error('The ' + what + ' can be at most ' + max + ' characters.');
  if (/[<>=+\-@\t\n\r]/.test(n.charAt(0)) || /[<>]/.test(n)) throw new Error('The ' + what + ' contains characters that are not allowed.');
  return n;
}

function validPin_(pin) {
  if (!/^\d{4,6}$/.test(String(pin === undefined || pin === null ? '' : pin))) throw new Error('The PIN must be 4 to 6 digits.');
  return String(pin);
}

/** Checks a PIN against a Profiles row. Returns the new counters so the caller can store them. */
function pinCheck_(row, pin, now) {
  const fails = Number(row[3]) || 0;
  const lockedUntil = Number(row[4]) || 0;
  if (lockedUntil > now) {
    return { status: 'locked', fails: fails, lockedUntil: lockedUntil, minutes: Math.ceil((lockedUntil - now) / 60000) };
  }
  if (hashPin_(String(row[2]), String(pin)) === String(row[1])) {
    return { status: 'ok', fails: 0, lockedUntil: 0 };
  }
  const f = fails + 1;
  if (f >= MAX_TRIES) return { status: 'wrong', fails: 0, lockedUntil: now + LOCK_MINUTES * 60000, left: 0 };
  return { status: 'wrong', fails: f, lockedUntil: 0, left: MAX_TRIES - f };
}

function num_(v) {
  return v === null || v === '' || v === undefined || isNaN(Number(v)) ? null : Number(v);
}

/** Validates an account sent by the website. Percentages are fractions (0.01 is 1 percent). */
function normAccount_(a) {
  if (!a || typeof a !== 'object') throw new Error('Account details are missing.');
  const name = validName_(a.name, 'account label', 40);
  const within = function (v, lo, hi, label) {
    const n = num_(v);
    if (n === null || n < lo || n > hi) throw new Error(label + ' must be between ' + lo + ' and ' + hi + '.');
    return n;
  };
  return {
    name: name,
    start: within(a.start, 1, 100000000, 'Start balance'),
    risk: within(a.risk, 0.0001, 0.5, 'Max risk per trade'),
    daily: within(a.daily, 0.0001, 1, 'Daily loss limit'),
    maxLoss: within(a.maxLoss, 0.0001, 1, 'Max loss limit'),
    target: within(a.target, 0, 10, 'Profit target'),
    minDays: Math.round(within(a.minDays, 0, 365, 'Minimum profitable days')),
    minHold: within(a.minHold, 0, 1440, 'Minimum hold time'),
    offset: within(a.offset, -14, 14, 'Time offset'),
    share: within(a.share, 0.01, 1, 'Share of the daily buffer')
  };
}

function accountToRow_(profile, a, mtBalance, confirmed, created) {
  return [profile, a.name, a.start, a.risk, a.daily, a.maxLoss, a.target, a.minDays, a.minHold, a.offset, a.share,
    mtBalance === null || mtBalance === undefined ? '' : mtBalance, confirmed ? 'TRUE' : 'FALSE', created];
}

function rowToAccount_(r) {
  return {
    name: String(r[1]), start: Number(r[2]), risk: Number(r[3]), daily: Number(r[4]), maxLoss: Number(r[5]),
    target: Number(r[6]), minDays: Number(r[7]), minHold: Number(r[8]), offset: Number(r[9]), share: Number(r[10]),
    mtBalance: num_(r[11]), confirmed: String(r[12]).toUpperCase() === 'TRUE'
  };
}

/** Turns one imported row into the 14 trade columns (13 plus units), or null when it is not a valid position. */
function normRow_(r) {
  if (!Array.isArray(r) || r.length < IMPORT_COLS) return null;
  const ticket = num_(r[1]);
  if (ticket === null || !TIME_RE.test(String(r[0])) || !TIME_RE.test(String(r[8]))) return null;
  const side = String(r[3]).toLowerCase();
  if (side !== 'buy' && side !== 'sell') return null;
  const vol = num_(r[4]), entry = num_(r[5]), exit = num_(r[9]);
  const comm = num_(r[10]), swap = num_(r[11]), profit = num_(r[12]);
  if (vol === null || entry === null || exit === null || profit === null) return null;
  const sl = num_(r[6]), tp = num_(r[7]);
  const units = r.length > IMPORT_COLS ? num_(r[13]) : null;
  return [
    String(r[0]), ticket, String(r[2]), side, vol, entry,
    sl === null ? '' : sl, tp === null ? '' : tp,
    String(r[8]), exit, comm === null ? 0 : comm, swap === null ? 0 : swap, profit,
    units === null ? '' : units
  ];
}

/** Adds the rows whose ticket is not already known and sorts everything by open time. */
function mergeRows_(existing, incoming, mode) {
  const base = mode === 'replace' ? [] : existing;
  const seen = {};
  base.forEach(function (r) { seen[String(r[1])] = true; });
  const added = [];
  let skipped = 0;
  incoming.forEach(function (r) {
    const k = String(r[1]);
    if (seen[k]) { skipped++; return; }
    seen[k] = true;
    added.push(r);
  });
  const merged = base.concat(added).sort(function (a, b) {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return 1;
    return a[1] - b[1];
  });
  return { merged: merged, added: added.length, skipped: skipped };
}

/* ---------- sheet access ---------- */

function sheet_(ss, name, head, textCols) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
  } else if (String(sh.getRange(1, head.length, 1, 1).getValues()[0][0]) !== head[head.length - 1]) {
    sh.getRange(1, 1, 1, head.length).setValues([head]); // a column was added in a newer version
  }
  return sh;
}

function readTable_(sh, cols) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, cols).getValues();
}

function writeTable_(sh, rows, cols, textCols) {
  const need = rows.length + 1;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  const maxRows = sh.getMaxRows();
  sh.getRange(2, 1, maxRows - 1, cols).clearContent();
  textCols.forEach(function (c) { sh.getRange(2, c, maxRows - 1, 1).setNumberFormat('@'); });
  if (rows.length) {
    const padded = rows.map(function (r) { const o = r.slice(0, cols); while (o.length < cols) o.push(''); return o; });
    sh.getRange(2, 1, rows.length, cols).setValues(padded);
  }
}

function tabs_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return {
    ss: ss,
    profiles: sheet_(ss, PROFILES_SHEET, PROFILE_HEAD),
    accounts: sheet_(ss, ACCOUNTS_SHEET, ACCOUNT_HEAD),
    journal: sheet_(ss, JOURNAL_SHEET, JOURNAL_HEAD)
  };
}

function writeProfiles_(t, rows) { writeTable_(t.profiles, rows, PROFILE_HEAD.length, [1, 2, 3, 6]); }
function writeAccounts_(t, rows) { writeTable_(t.accounts, rows, ACCOUNT_HEAD.length, [1, 2]); }
function writeJournal_(t, rows) { writeTable_(t.journal, rows, JOURNAL_HEAD.length, [1, 2, 3, 11]); }

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function findRow_(rows, name) {
  const key = cleanName_(name).toLowerCase();
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).toLowerCase() === key) return i;
  }
  return -1;
}

/**
 * Verifies the PIN for body.profile. Must be called inside withLock_ because it stores the failed-try counters.
 * Returns the profile row index and its canonical name, or throws with a message for the person.
 */
function auth_(t, body) {
  const rows = readTable_(t.profiles, PROFILE_HEAD.length);
  const i = findRow_(rows, body.profile);
  if (i < 0 || body.pin === undefined || body.pin === null || body.pin === '') throw new Error('Wrong profile or PIN.');
  const row = rows[i];
  const res = pinCheck_(row, body.pin, Date.now());
  if (res.fails !== (Number(row[3]) || 0) || res.lockedUntil !== (Number(row[4]) || 0)) {
    t.profiles.getRange(i + 2, 4, 1, 2).setValues([[res.fails, res.lockedUntil]]);
  }
  if (res.status === 'locked') throw new Error('This profile is locked. Try again in ' + res.minutes + ' minute' + (res.minutes === 1 ? '' : 's') + '.');
  if (res.status === 'wrong') {
    throw new Error(res.left === 0
      ? 'Too many wrong PINs. This profile is locked for ' + LOCK_MINUTES + ' minutes.'
      : 'Wrong PIN. ' + res.left + ' ' + (res.left === 1 ? 'try' : 'tries') + ' left.');
  }
  return { index: i, name: String(row[0]) };
}

/* ---------- actions ---------- */

function listProfiles_() {
  const t = tabs_();
  const names = readTable_(t.profiles, PROFILE_HEAD.length).map(function (r) { return { name: String(r[0]) }; });
  let legacy = null;
  if (!readTable_(t.journal, JOURNAL_HEAD.length).length) {
    const imp = t.ss.getSheetByName(IMPORT_SHEET);
    const count = imp ? readImport_(imp).length : 0;
    if (count) legacy = { count: count, account: legacyAccount_(t.ss) };
  }
  return { ok: true, profiles: names, legacy: legacy };
}

function createProfile_(body) {
  const name = validName_(body.name, 'name', 30);
  const pin = validPin_(body.pin);
  const acct = normAccount_(body.account);
  return withLock_(function () {
    const t = tabs_();
    const profiles = readTable_(t.profiles, PROFILE_HEAD.length);
    if (findRow_(profiles, name) >= 0) throw new Error('A profile called ' + name + ' already exists.');
    const salt = Utilities.getUuid().replace(/-/g, '');
    const now = new Date().toISOString();
    profiles.push([name, hashPin_(salt, pin), salt, 0, 0, now]);

    const accounts = readTable_(t.accounts, ACCOUNT_HEAD.length);
    let journal = readTable_(t.journal, JOURNAL_HEAD.length);
    let adopted = 0;
    let confirmed = true;
    let mt = null;
    if (body.adoptLegacy) {
      const imp = t.ss.getSheetByName(IMPORT_SHEET);
      const legacy = imp ? readImport_(imp) : [];
      if (journal.length || !legacy.length) throw new Error('There are no older trades to adopt.');
      journal = legacy.map(function (r) { return [name, acct.name].concat(r); });
      adopted = journal.length;
      confirmed = false;
      const l = legacyAccount_(t.ss);
      mt = l ? l.mtBalance : null;
    }
    accounts.push(accountToRow_(name, acct, mt, confirmed, now));
    writeProfiles_(t, profiles);
    writeAccounts_(t, accounts);
    if (adopted) writeJournal_(t, journal);
    SpreadsheetApp.flush();
    return { ok: true, profile: name, adopted: adopted };
  });
}

function readData_(body) {
  return withLock_(function () {
    const t = tabs_();
    const who = auth_(t, body);
    const key = who.name.toLowerCase();
    const accounts = readTable_(t.accounts, ACCOUNT_HEAD.length)
      .filter(function (r) { return String(r[0]).toLowerCase() === key; }).map(rowToAccount_);
    const trades = readTable_(t.journal, JOURNAL_HEAD.length)
      .filter(function (r) { return String(r[0]).toLowerCase() === key; })
      .map(function (r) { return r.slice(2, 2 + IMPORT_COLS).concat([String(r[1]), r[15] === '' || r[15] === undefined ? null : Number(r[15])]); });
    return { ok: true, generatedAt: new Date().toISOString(), profile: who.name, accounts: accounts, trades: trades, instruments: readInstruments_(t.ss) };
  });
}

function addAccount_(body) {
  const acct = normAccount_(body.account);
  return withLock_(function () {
    const t = tabs_();
    const who = auth_(t, body);
    const accounts = readTable_(t.accounts, ACCOUNT_HEAD.length);
    const dup = accounts.some(function (r) { return String(r[0]).toLowerCase() === who.name.toLowerCase() && String(r[1]).toLowerCase() === acct.name.toLowerCase(); });
    if (dup) throw new Error('You already have an account called ' + acct.name + '.');
    accounts.push(accountToRow_(who.name, acct, null, true, new Date().toISOString()));
    writeAccounts_(t, accounts);
    SpreadsheetApp.flush();
    return { ok: true, account: acct.name };
  });
}

function updateAccount_(body) {
  const acct = normAccount_(body.account);
  return withLock_(function () {
    const t = tabs_();
    const who = auth_(t, body);
    const accounts = readTable_(t.accounts, ACCOUNT_HEAD.length);
    let found = false;
    accounts.forEach(function (r, i) {
      if (String(r[0]).toLowerCase() === who.name.toLowerCase() && String(r[1]).toLowerCase() === acct.name.toLowerCase()) {
        accounts[i] = accountToRow_(who.name, acct, num_(r[11]), true, r[13]);
        accounts[i][1] = String(r[1]);
        found = true;
      }
    });
    if (!found) throw new Error('That account was not found.');
    writeAccounts_(t, accounts);
    SpreadsheetApp.flush();
    return { ok: true };
  });
}

function changePin_(body) {
  const newPin = validPin_(body.newPin);
  return withLock_(function () {
    const t = tabs_();
    const who = auth_(t, body);
    const salt = Utilities.getUuid().replace(/-/g, '');
    t.profiles.getRange(who.index + 2, 2, 1, 3).setValues([[hashPin_(salt, newPin), salt, 0]]);
    SpreadsheetApp.flush();
    return { ok: true };
  });
}

function importRows_(body) {
  if (!Array.isArray(body.rows) || !body.rows.length) throw new Error('No trades to import');
  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const incoming = body.rows.map(normRow_).filter(function (r) { return r; });
  if (!incoming.length) throw new Error('No valid trades found in the file');
  return withLock_(function () {
    const t = tabs_();
    const who = auth_(t, body);
    const accounts = readTable_(t.accounts, ACCOUNT_HEAD.length);
    const ai = accounts.findIndex(function (r) { return String(r[0]).toLowerCase() === who.name.toLowerCase() && String(r[1]).toLowerCase() === cleanName_(body.account).toLowerCase(); });
    if (ai < 0) throw new Error('Choose one of your accounts to add the trades to.');
    const acctName = String(accounts[ai][1]);

    const journal = readTable_(t.journal, JOURNAL_HEAD.length);
    const mine = function (r) { return String(r[0]).toLowerCase() === who.name.toLowerCase() && String(r[1]) === acctName; };
    const others = journal.filter(function (r) { return !mine(r); });
    const existing = journal.filter(mine).map(function (r) { return r.slice(2); });
    const res = mergeRows_(existing, incoming, mode);
    if (others.length + res.merged.length > MAX_JOURNAL_ROWS) {
      throw new Error('The Journal tab can hold ' + MAX_JOURNAL_ROWS + ' trades in total. Archive older trades first.');
    }
    writeJournal_(t, others.concat(res.merged.map(function (r) { return [who.name, acctName].concat(r); })));

    if (body.balance !== undefined && body.balance !== null && isFinite(Number(body.balance))) {
      accounts[ai][11] = Number(body.balance);
      writeAccounts_(t, accounts);
    }
    SpreadsheetApp.flush();
    return { ok: true, mode: mode, received: incoming.length, added: res.added, skipped: res.skipped, total: res.merged.length };
  });
}

/* ---------- older tabs ---------- */

function readImport_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const raw = sh.getRange(2, 1, last - 1, IMPORT_COLS).getValues();
  const out = [];
  raw.forEach(function (r) {
    if (r[1] === '' || isNaN(Number(r[1]))) return;
    out.push(r.map(function (v) {
      if (v instanceof Date) {
        return Utilities.formatDate(v, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy.MM.dd HH:mm:ss');
      }
      return v;
    }));
  });
  return out;
}

/** Rules from the old Settings tab, offered as the starting point when adopting the older trades. */
function legacyAccount_(ss) {
  const sh = ss.getSheetByName(SETTINGS_SHEET);
  if (!sh) return null;
  const map = {};
  sh.getRange(3, 1, 14, 2).getValues().forEach(function (r) { if (r[0] !== '') map[String(r[0])] = r[1]; });
  const n = function (label, d) { const v = num_(map[label]); return v === null ? d : v; };
  const bal = num_(map['Current balance per MT5 (USD)']);
  return {
    name: String(map['Account'] || 'Account 1'),
    start: n('Starting balance (USD)', 5000),
    risk: n('Max risk per trade (% of balance)', 0.01),
    daily: n('Daily loss limit (% of starting balance)', 0.04),
    maxLoss: n('Max overall loss limit (% of starting balance)', 0.1),
    target: n('Profit target (% of starting balance)', 0.08),
    minDays: n('Minimum profitable days', 3),
    minHold: n('Minimum hold time (minutes)', 2),
    offset: n('Broker time offset to IST (hours)', 0),
    share: n('Max share of remaining daily buffer per trade', 0.5),
    mtBalance: bal
  };
}

/** Reads the Instruments table on the Settings tab: symbol, contract size per lot, pip size. */
function readInstruments_(ss) {
  const sh = ss.getSheetByName(SETTINGS_SHEET);
  if (!sh) return [];
  const grid = sh.getRange(1, 1, 60, 4).getValues();
  const out = [];
  let inTable = false;
  for (let i = 0; i < grid.length; i++) {
    if (!inTable) { inTable = String(grid[i][0]) === 'Symbol'; continue; }
    if (grid[i][0] === '') break;
    const contract = Number(grid[i][1]);
    const pip = Number(grid[i][2]);
    if (contract > 0 && pip > 0) out.push({ symbol: String(grid[i][0]), contract: contract, pip: pip });
  }
  return out;
}
