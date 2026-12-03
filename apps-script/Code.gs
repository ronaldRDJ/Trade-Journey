/**
 * CFD journal bridge.
 *
 * Paste this file into Extensions > Apps Script of the "CFD Trading Journal" Google Sheet.
 * The website talks to this script. The script reads the Trades and Settings tabs and
 * writes new MT5 trades into the Import tab. All data stays in your Google Sheet.
 */

const TRADES_SHEET = 'Trades';
const IMPORT_SHEET = 'Import';
const SETTINGS_SHEET = 'Settings';
const BALANCE_LABEL = 'Current balance per MT5 (USD)';
const IMPORT_COLS = 13;
const MAX_IMPORT_ROWS = 990;
const TIME_RE = /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}$/;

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
    if (body.action === 'data') return json_(readData_());
    if (body.action === 'import') return json_(importRows_(body));
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function plain_(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  }
  return v;
}

function readData_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  SpreadsheetApp.flush();

  const sh = ss.getSheetByName(TRADES_SHEET);
  const lastCol = sh.getLastColumn();
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  const range = sh.getRange(2, 1, sh.getMaxRows() - 1, lastCol);
  const values = range.getValues();
  const shown = range.getDisplayValues();
  const textCols = headers.map(function (h) { return /time \(MT5\)|date \(IST\)/i.test(h); });

  const rows = [];
  for (let i = 0; i < values.length; i++) {
    if (values[i][0] === '' || values[i][0] === null) continue;
    rows.push(values[i].map(function (v, j) { return textCols[j] ? shown[i][j] : plain_(v); }));
  }

  const st = ss.getSheetByName(SETTINGS_SHEET).getRange(3, 1, 12, 3).getValues();
  const settings = st
    .filter(function (r) { return r[0] !== '' && r[1] !== ''; })
    .map(function (r) { return { label: String(r[0]), value: plain_(r[1]), note: String(r[2] || '') }; });

  return { ok: true, generatedAt: new Date().toISOString(), headers: headers, rows: rows, settings: settings, instruments: readInstruments_(ss) };
}

/** Reads the Instruments table on the Settings tab: symbol, contract size per lot, pip size. */
function readInstruments_(ss) {
  const grid = ss.getSheetByName(SETTINGS_SHEET).getRange(1, 1, 60, 4).getValues();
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

/** Turns one imported row into the 13 Import columns, or null when it is not a valid position. */
function normRow_(r) {
  if (!Array.isArray(r) || r.length < IMPORT_COLS) return null;
  const num = function (v) { return v === null || v === '' || v === undefined || isNaN(Number(v)) ? null : Number(v); };
  const ticket = num(r[1]);
  if (ticket === null || !TIME_RE.test(String(r[0])) || !TIME_RE.test(String(r[8]))) return null;
  const side = String(r[3]).toLowerCase();
  if (side !== 'buy' && side !== 'sell') return null;
  const vol = num(r[4]), entry = num(r[5]), exit = num(r[9]);
  const comm = num(r[10]), swap = num(r[11]), profit = num(r[12]);
  if (vol === null || entry === null || exit === null || profit === null) return null;
  const sl = num(r[6]), tp = num(r[7]);
  return [
    String(r[0]), ticket, String(r[2]), side, vol, entry,
    sl === null ? '' : sl, tp === null ? '' : tp,
    String(r[8]), exit, comm === null ? 0 : comm, swap === null ? 0 : swap, profit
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

function readImport_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const raw = sh.getRange(2, 1, last - 1, IMPORT_COLS).getValues();
  const out = [];
  raw.forEach(function (r) {
    if (r[1] === '' || isNaN(Number(r[1]))) return;
    const row = r.map(function (v, j) {
      if (v instanceof Date) {
        return Utilities.formatDate(v, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy.MM.dd HH:mm:ss');
      }
      return v;
    });
    out.push(row);
  });
  return out;
}

function importRows_(body) {
  if (!Array.isArray(body.rows) || !body.rows.length) return { ok: false, error: 'No trades to import' };
  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const incoming = body.rows.map(normRow_).filter(function (r) { return r; });
  if (!incoming.length) return { ok: false, error: 'No valid trades found in the file' };

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName(IMPORT_SHEET);
    const existing = mode === 'merge' ? readImport_(sh) : [];
    const res = mergeRows_(existing, incoming, mode);
    if (res.merged.length > MAX_IMPORT_ROWS) {
      return { ok: false, error: 'The Import tab can hold ' + MAX_IMPORT_ROWS + ' trades. Archive older trades first.' };
    }

    const maxRows = sh.getMaxRows();
    sh.getRange(2, 1, maxRows - 1, IMPORT_COLS).clearContent();
    sh.getRange(2, 1, maxRows - 1, 1).setNumberFormat('@');
    sh.getRange(2, 9, maxRows - 1, 1).setNumberFormat('@');
    sh.getRange(2, 1, res.merged.length, IMPORT_COLS).setValues(res.merged);

    if (body.balance !== undefined && body.balance !== null && isFinite(Number(body.balance))) {
      setBalance_(ss, Number(body.balance));
    }
    SpreadsheetApp.flush();
    return { ok: true, mode: mode, received: incoming.length, added: res.added, skipped: res.skipped, total: res.merged.length };
  } finally {
    lock.releaseLock();
  }
}

function setBalance_(ss, balance) {
  const sh = ss.getSheetByName(SETTINGS_SHEET);
  const labels = sh.getRange(1, 1, 30, 1).getValues();
  for (let i = 0; i < labels.length; i++) {
    if (String(labels[i][0]) === BALANCE_LABEL) {
      sh.getRange(i + 1, 2).setValue(balance);
      return;
    }
  }
}
