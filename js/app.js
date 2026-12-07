(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const DATE_RE = /^\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}$/;
  const LABEL = {
    start: 'Starting balance (USD)',
    mt5Balance: 'Current balance per MT5 (USD)',
    account: 'Account',
    daily: 'Daily loss limit (% of starting balance)',
    maxLoss: 'Max overall loss limit (% of starting balance)',
    target: 'Profit target (% of starting balance)',
    minDays: 'Minimum profitable days',
    minHold: 'Minimum hold time (minutes)',
    risk: 'Max risk per trade (% of balance)',
    share: 'Max share of remaining daily buffer per trade'
  };
  const DEFAULT_INSTR = [
    { symbol: 'XAUUSD', contract: 100, pip: 0.1 },
    { symbol: 'NAS100', contract: 10, pip: 1 }
  ];

  const state = {
    cfg: { url: '', key: '' },
    instruments: DEFAULT_INSTR.slice(),
    calMonth: '', perfMode: 'pct', calcSym: '',
    profile: '', pin: '', profiles: [], legacy: null, accounts: [], acct: '', raw: [], importAcct: '',
    trades: [],
    settings: {},
    generatedAt: null,
    parsed: null,
    sort: { key: 'close', dir: -1 },
    showAll: false,
    charts: {}
  };

  /* ---------- helpers ---------- */
  const lsGet = (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* storage blocked */ } };
  const ssGet = (k) => { try { return sessionStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const ssSet = (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { /* storage blocked */ } };
  const ssDel = (k) => { try { sessionStorage.removeItem(k); } catch (e) { /* storage blocked */ } };
  const setMode = (m) => { document.body.setAttribute('data-mode', m); };
  const COLORS = ['#1f8fff', '#8a5cf6', '#e08a2c', '#1fa97a', '#d9527a', '#4aa3b8'];
  const colorOf = (name) => { let h = 0; String(name).split('').forEach((c) => { h = (h * 31 + c.charCodeAt(0)) >>> 0; }); return COLORS[h % COLORS.length]; };
  const initialOf = (name) => (String(name).trim().charAt(0) || '?').toUpperCase();

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const near0 = (n) => Math.abs(n) < 0.005;
  const money = (n, d = 2) => {
    const v = near0(n) ? 0 : n;
    return (v < 0 ? '-' : '') + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  const signed = (n) => (n > 0.005 ? '+' : '') + money(n);
  const pct = (n, d = 1) => (n * 100).toFixed(d) + '%';
  const tone = (n) => (n > 0.005 ? 'pos' : n < -0.005 ? 'neg' : '');
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  const setting = (label) => state.settings[label];
  const num = (label, fallback) => {
    const s = setting(label);
    const v = s ? Number(s.value) : NaN;
    return Number.isFinite(v) ? v : fallback;
  };

  /* ---------- API ---------- */
  function api(action, payload) {
    const body = Object.assign({ key: state.cfg.key, action }, payload || {});
    return fetch(state.cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow'
    })
      .then((res) => {
        if (!res.ok) throw new Error('The server answered ' + res.status + '.');
        return res.text();
      })
      .then((text) => {
        let data;
        try { data = JSON.parse(text); } catch (e) {
          throw new Error('The web app did not return data. Check the URL, and that access is set to Anyone.');
        }
        if (!data.ok) throw new Error(data.error || 'Request failed.');
        return data;
      });
  }

  const papi = (action, payload) => api(action, Object.assign({ profile: state.profile, pin: state.pin }, payload || {}));

  /* ---------- data ---------- */
  function ingestProfile(data) {
    state.accounts = data.accounts || [];
    state.raw = data.trades || [];
    const known = {};
    DEFAULT_INSTR.forEach((i) => { known[i.symbol] = i; });
    (data.instruments || []).forEach((i) => {
      const sym = String(i.symbol).replace(/\.x$/i, '');
      if (Number(i.contract) > 0 && Number(i.pip) > 0) known[sym] = { symbol: sym, contract: Number(i.contract), pip: Number(i.pip) };
    });
    state.instruments = Object.keys(known).map((k) => known[k]);
    state.generatedAt = data.generatedAt;
    const names = state.accounts.map((x) => x.name);
    if (!state.acctChosen) {
      state.acctChosen = true;
      const saved = lsGet('cfdj.acct.' + state.profile);
      state.acct = saved === '__all' && names.length > 1 ? '' : (names.indexOf(saved) >= 0 ? saved : (names[0] || ''));
    } else if (state.acct !== '' && names.indexOf(state.acct) < 0) {
      state.acct = names[0] || '';
    }
    applyAccount();
  }

  const IST_SESSIONS = [[2.5, 'New York'], [5.5, 'Off hours'], [13, 'Asia'], [18.5, 'London'], [24, 'New York']];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function parseMt5(str, offsetH) {
    const m = /^(\d{4})\.(\d{2})\.(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(str);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + (offsetH || 0) * 3600000;
  }
  const pad2 = (n) => String(n).padStart(2, '0');

  /* Turns raw MT5 rows into the trade objects the dashboard uses. Balance and drawdown run across the rows given. */
  function derive(rows, accounts, start) {
    const byName = {};
    accounts.forEach((a) => { byName[a.name] = a; });
    const instr = {};
    state.instruments.forEach((i) => { instr[i.symbol] = i; });
    const sorted = rows.slice().sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1]));
    let bal = start;
    let peak = start;
    return sorted.map((r) => {
      const a = byName[r[13]] || accounts[0] || { offset: 0, minHold: 2 };
      const symbol = String(r[2]).replace(/\.x$/i, '');
      const ins = instr[symbol];
      const o = parseMt5(r[0], a.offset);
      const c = parseMt5(r[8], a.offset);
      const net = Math.round((Number(r[12]) + Number(r[10]) + Number(r[11])) * 100) / 100;
      const diff = r[3] === 'buy' ? r[9] - r[5] : r[5] - r[9];
      const held = o != null && c != null ? Math.round((c - o) / 6000) / 10 : null;
      const od = new Date(o || 0);
      const cd = new Date(c || 0);
      const hour = od.getUTCHours() + od.getUTCMinutes() / 60;
      bal = Math.round((bal + net) * 100) / 100;
      peak = Math.max(peak, bal);
      return {
        ticket: String(r[1]), symbol, side: r[3], open: String(r[0]).replace(/\./g, '-'), close: String(r[8]).replace(/\./g, '-'),
        lots: Number(r[4]), entry: Number(r[5]), exit: Number(r[9]), net,
        pips: ins ? Math.round(diff / ins.pip * 10) / 10 : null,
        held,
        session: IST_SESSIONS.find((x) => hour < x[0])[1],
        weekday: WEEKDAYS[od.getUTCDay()],
        closeDate: cd.getUTCFullYear() + '-' + pad2(cd.getUTCMonth() + 1) + '-' + pad2(cd.getUTCDate()),
        noSL: r[6] === '' || r[6] == null,
        underMin: o != null && c != null && (c - o) / 60000 < a.minHold,
        balance: bal, dd: Math.round((bal - peak) * 100) / 100,
        contract: ins ? ins.contract : null, pipSize: ins ? ins.pip : null, account: r[13],
        sl: r[6] === '' || r[6] == null ? null : Number(r[6]), tp: r[7] === '' || r[7] == null ? null : Number(r[7]),
        units: r[14] == null || r[14] === '' ? null : Number(r[14])
      };
    });
  }

  function applyAccount() {
    const one = state.acct ? state.accounts.find((a) => a.name === state.acct) : null;
    const accts = one ? [one] : state.accounts;
    const rows = state.raw.filter((r) => !one || r[13] === one.name);
    const start = sum(accts.map((a) => a.start));
    const first = accts[0] || {};
    const S = {};
    const put = (label, value, note) => { S[label] = { label, value, note: note || '' }; };
    const ph = one && !one.confirmed ? 'Placeholder. Open Edit account to confirm.' : '';
    put(LABEL.start, start);
    put(LABEL.mt5Balance, accts.length && accts.every((a) => a.mtBalance != null) ? sum(accts.map((a) => a.mtBalance)) : null);
    put(LABEL.account, one ? one.name : 'All accounts');
    put(LABEL.risk, first.risk);
    put(LABEL.share, first.share);
    put(LABEL.daily, first.daily, ph);
    put(LABEL.maxLoss, first.maxLoss, ph);
    put(LABEL.target, first.target, ph);
    put(LABEL.minDays, first.minDays, ph);
    put(LABEL.minHold, first.minHold);
    state.settings = S;
    state.trades = derive(rows, accts, start);
    state.calMonth = '';
  }

  function stats() {
    const t = state.trades;
    const start = num(LABEL.start, 0);
    const net = sum(t.map((x) => x.net));
    const wins = t.filter((x) => x.net > 0);
    const losses = t.filter((x) => x.net < 0);
    const grossW = sum(wins.map((x) => x.net));
    const grossL = -sum(losses.map((x) => x.net));
    const days = {};
    t.forEach((x) => { days[x.closeDate] = (days[x.closeDate] || 0) + x.net; });
    const dayList = Object.keys(days).sort().map((d) => ({ date: d, net: days[d] }));
    const balances = t.map((x) => x.balance).filter((v) => v != null);
    return {
      start, net, n: t.length, wins: wins.length, losses: losses.length,
      winRate: t.length ? wins.length / t.length : 0,
      avgWin: wins.length ? grossW / wins.length : 0,
      avgLoss: losses.length ? -grossL / losses.length : 0,
      pf: grossL ? grossW / grossL : 0,
      expectancy: t.length ? net / t.length : 0,
      maxDD: Math.min(0, ...t.map((x) => (x.dd == null ? 0 : x.dd))),
      noSL: t.length ? t.filter((x) => x.noSL).length / t.length : 0,
      underMin: t.length ? t.filter((x) => x.underMin).length / t.length : 0,
      balance: start + net,
      peak: Math.max(start, ...balances),
      days: dayList
    };
  }

  /* ---------- rendering ---------- */
  function setSub(text) { $('#sub').textContent = text; }

  function showBanner(kind, html) {
    $('#banner').innerHTML = html ? '<div class="banner ' + kind + '">' + html + '</div>' : '';
  }

  function renderDisconnected() {
    setMode('off');
    setSub('Not connected');
    showBanner('', '<strong>Connect your Google Sheet to see your journal.</strong> Use the Connect button, then paste the web app URL and access key from the setup steps.');
    ['#kpis', '#gauges', '#breakdowns', '#tSess', '#perf', '#calTile', '#tStreak', '#tBar'].forEach((s) => { $(s).innerHTML = ''; });
    ['#tCount', '#tWin', '#tAvg', '#tBal'].forEach((k) => { $(k).textContent = '—'; });
    $('#weekly').innerHTML = '';
    $('#tradeTable').innerHTML = '';
    $('#tradeCount').textContent = '';
    destroyCharts();
    renderCalc();
  }

  function renderAll() {
    const s = stats();
    const acct = setting(LABEL.account);
    fillWho();
    const when = state.generatedAt ? new Date(state.generatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
    setSub([state.profile, acct ? acct.value : '', s.n + ' trades', when ? 'updated ' + when : ''].filter(Boolean).join(' · '));
    renderBanner(s);
    renderKpis(s);
    renderTiles(s);
    renderSessions();
    renderPerf(s);
    renderCal(s);
    renderGauges(s);
    renderCharts(s);
    renderBreakdowns();
    renderWeekly();
    renderTradeFilters();
    renderTrades();
    renderCalc();
    if (state.parsed) renderImportPreview();
  }

  function renderBanner(s) {
    const notes = [];
    const placeholders = Object.values(state.settings).filter((x) => /^placeholder/i.test(x.note)).map((x) => x.label);
    if (placeholders.length) {
      notes.push('<div class="banner warn"><strong>Some rules are placeholders.</strong> Open Edit account to confirm these so the gauges are right: ' + placeholders.map(esc).join('; ') + '.</div>');
    }
    const mt5 = setting(LABEL.mt5Balance);
    if (mt5 && mt5.value != null && mt5.value !== '' && Number.isFinite(Number(mt5.value)) && Math.abs(Number(mt5.value) - s.balance) > 0.01) {
      notes.push('<div class="banner warn"><strong>Balance mismatch.</strong> The journal shows ' + money(s.balance) + ' but MT5 reported ' + money(Number(mt5.value)) + '. Import your latest report to catch up.</div>');
    }
    $('#banner').innerHTML = notes.join('');
  }

  function renderKpis(s) {
    const items = [
      ['Net P&L', signed(s.net), tone(s.net), pct(s.start ? s.net / s.start : 0) + ' of start'],
      ['Balance', money(s.balance), '', 'Start ' + money(s.start)],
      ['Trades', String(s.n), '', s.wins + ' wins, ' + s.losses + ' losses'],
      ['Win rate', pct(s.winRate), '', ''],
      ['Profit factor', s.pf.toFixed(2), s.pf >= 1 ? 'pos' : s.n ? 'neg' : '', 'Gross win / gross loss'],
      ['Average win', money(s.avgWin), 'pos', ''],
      ['Average loss', money(s.avgLoss), 'neg', 'Win / loss ' + (s.avgLoss ? (s.avgWin / -s.avgLoss).toFixed(2) : '0.00')],
      ['Expectancy', signed(s.expectancy), tone(s.expectancy), 'Per trade'],
      ['Max drawdown', money(s.maxDD), tone(s.maxDD), pct(s.start ? s.maxDD / s.start : 0) + ' of start'],
      ['No stop loss', pct(s.noSL), s.noSL > 0.5 ? 'neg' : '', 'Share of trades'],
      ['Under minimum hold', pct(s.underMin), '', 'Under ' + num(LABEL.minHold, 2) + ' min']
    ];
    $('#kpis').innerHTML = items.map((k) => (
      '<div class="kpi"><div class="label">' + esc(k[0]) + '</div><div class="value ' + k[2] + '">' + esc(k[1]) + '</div><div class="sub">' + esc(k[3]) + '</div></div>'
    )).join('');
  }

  function gaugeStatus(used) {
    if (used >= 0.8) return ['bad', 'Danger'];
    if (used >= 0.5) return ['warn', 'Caution'];
    return ['', 'OK'];
  }

  function renderGauges(s) {
    if (!state.acct) { $('#gauges').innerHTML = '<p class="muted" style="padding:12px 0">Rule gauges belong to one account. Pick an account at the top to see them.</p>'; return; }
    const dailyLimit = s.start * num(LABEL.daily, 0.04);
    const maxPct = num(LABEL.maxLoss, 0.1);
    const floor = s.start * (1 - maxPct);
    const targetAmt = s.start * num(LABEL.target, 0.08);
    const minDays = num(LABEL.minDays, 0);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const todayNet = sum(state.trades.filter((t) => t.closeDate === today).map((t) => t.net));
    const worst = s.days.reduce((w, d) => (d.net < w.net ? d : w), { net: 0, date: '' });
    const profitDays = s.days.filter((d) => d.net > 0).length;

    const rows = [];
    const usedToday = dailyLimit ? Math.max(0, -todayNet) / dailyLimit : 0;
    rows.push(['Today\'s net P&L', signed(todayNet) + ' against a ' + money(-dailyLimit) + ' daily limit', usedToday, gaugeStatus(usedToday)]);
    const usedMax = s.start * maxPct ? Math.max(0, s.start - s.balance) / (s.start * maxPct) : 0;
    rows.push(['Balance vs max-loss floor', money(s.balance) + ' now. Floor ' + money(floor) + ', ' + money(s.balance - floor) + ' left', usedMax, gaugeStatus(usedMax)]);
    const prog = targetAmt ? Math.min(1, Math.max(0, s.net / targetAmt)) : 0;
    rows.push(['Profit target', signed(s.net) + ' of ' + money(targetAmt), prog, s.net >= targetAmt ? ['', 'Met'] : ['neutral', 'In progress'], true]);
    const dprog = minDays ? Math.min(1, profitDays / minDays) : 1;
    rows.push(['Profitable days', profitDays + ' of ' + minDays + ' needed', dprog, profitDays >= minDays ? ['', 'Met'] : ['neutral', 'In progress'], true]);
    const usedWorst = dailyLimit ? Math.max(0, -worst.net) / dailyLimit : 0;
    rows.push(['Worst day', signed(worst.net) + (worst.date ? ' on ' + worst.date : ''), usedWorst, gaugeStatus(usedWorst)]);
    rows.push(['Peak balance', money(s.peak) + ', now ' + money(s.balance - s.peak) + ' from peak', 0, ['neutral', 'Info'], true]);

    $('#gauges').innerHTML = rows.map((g) => {
      const st = g[3];
      const barTone = g[4] ? '' : st[0];
      return '<div class="gauge"><div><div class="name">' + esc(g[0]) + '</div><div class="detail">' + esc(g[1]) + '</div></div>' +
        '<div class="track" role="img" aria-label="' + esc(g[0]) + ' ' + Math.round(g[2] * 100) + ' percent"><div class="fill ' + barTone + '" style="width:' + Math.round(g[2] * 100) + '%"></div></div>' +
        '<span class="status ' + st[0] + '">' + esc(st[1]) + (g[4] ? '' : ', ' + Math.round(g[2] * 100) + '% used') + '</span></div>';
    }).join('');
  }

  function destroyCharts() {
    Object.keys(state.charts).forEach((k) => { state.charts[k].destroy(); delete state.charts[k]; });
  }

  function renderCharts(s) {
    destroyCharts();
    if (typeof Chart === 'undefined') return;
    const grid = cssVar('--line');
    const muted = cssVar('--muted');
    const good = cssVar('--good');
    const bad = cssVar('--bad');
    const accent = cssVar('--accent');
    const axis = { ticks: { color: muted, font: { size: 11 } }, grid: { color: grid } };
    const tip = { callbacks: { label: (c) => ' ' + money(c.parsed.y) } };

    const balances = [s.start].concat(state.trades.map((t) => t.balance == null ? s.start : t.balance));
    const mk = (c, a1, a0) => {
      const ar = c.chartArea; if (!ar) return a1;
      const g = c.ctx.createLinearGradient(0, ar.top, 0, ar.bottom);
      g.addColorStop(0, a1); g.addColorStop(1, a0); return g;
    };
    state.charts.eq = new Chart($('#chartBalance'), {
      type: 'line',
      data: {
        labels: balances.map((_, i) => i),
        datasets: [{ data: balances, borderColor: accent, backgroundColor: (c) => mk(c.chart, accent + '66', accent + '05'), fill: true, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { title: (i) => i[0].label === '0' ? 'Start' : 'Trade ' + i[0].label, label: tip.callbacks.label } } },
        scales: { x: Object.assign({}, axis, { grid: { display: false }, ticks: { color: muted, maxTicksLimit: 8 } }), y: Object.assign({}, axis, { grid: { color: grid + '80' }, ticks: { color: muted, callback: (v) => v.toFixed(0) } }) }
      }
    });

    state.charts.count = new Chart($('#chartCount'), {
      type: 'line',
      data: { labels: s.days.map((d) => d.date), datasets: [{ data: s.days.map((d) => state.trades.filter((t) => t.closeDate === d.date).length), borderColor: accent, backgroundColor: (c) => mk(c.chart, accent + '55', accent + '00'), fill: true, borderWidth: 2, pointRadius: 0, tension: 0 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ' ' + c.parsed.y + ' trades' } } }, scales: { x: { display: false }, y: { display: false, beginAtZero: true } } }
    });

    state.charts.win = new Chart($('#chartWin'), {
      type: 'doughnut',
      data: { labels: ['Wins', 'Losses'], datasets: [{ data: [s.wins, s.losses], backgroundColor: [accent, bad], borderWidth: 0 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, rotation: -90, circumference: 180, cutout: '62%', plugins: { legend: { display: false } } }
    });

    state.charts.daily = new Chart($('#chartDaily'), {
      type: 'bar',
      data: {
        labels: s.days.map((d) => d.date.slice(5)),
        datasets: [{ data: s.days.map((d) => Math.round(d.net * 100) / 100), backgroundColor: s.days.map((d) => (d.net >= 0 ? good : bad)), borderRadius: 3, maxBarThickness: 28 }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: tip },
        scales: { x: Object.assign({}, axis, { grid: { display: false } }), y: Object.assign({}, axis, { ticks: { color: muted, callback: (v) => '$' + v } }) }
      }
    });
  }

  function streaks(list) {
    // list: array of net values in time order
    let cur = 0, bestW = 0, bestL = 0, run = 0;
    list.forEach((v) => {
      if (v > 0) { run = run > 0 ? run + 1 : 1; bestW = Math.max(bestW, run); }
      else if (v < 0) { run = run < 0 ? run - 1 : -1; bestL = Math.max(bestL, -run); }
      else run = 0;
    });
    cur = run;
    return { cur: cur, bestW: bestW, bestL: bestL };
  }

  function renderTiles(s) {
    $('#tCount').textContent = String(s.n);
    $('#tWin').textContent = (s.winRate * 100).toFixed(2) + '%';
    const ratio = s.avgLoss ? s.avgWin / -s.avgLoss : 0;
    $('#tAvg').textContent = ratio.toFixed(2);
    const tot = s.avgWin + Math.abs(s.avgLoss);
    $('#tBar').innerHTML = tot ? '<i class="w" style="width:' + (s.avgWin / tot * 100).toFixed(1) + '%"></i><i class="l" style="width:' + (Math.abs(s.avgLoss) / tot * 100).toFixed(1) + '%"></i>' : '';
    $('#tBal').textContent = money(s.balance);
    const blk = (label, st) => '<div class="streak"><div class="now ' + (st.cur > 0 ? 'pos' : st.cur < 0 ? 'neg' : '') + '">' + Math.abs(st.cur) + '</div><div class="mx"><span class="badge" title="Longest winning streak">' + st.bestW + '</span><span class="badge l" title="Longest losing streak">' + st.bestL + '</span></div><div class="lbl">' + label + (st.cur < 0 ? ' (losing now)' : st.cur > 0 ? ' (winning now)' : '') + '</div></div>';
    $('#tStreak').innerHTML = blk('Days', streaks(s.days.map((d) => d.net))) + blk('Trades', streaks(state.trades.map((t) => t.net)));
  }

  function renderSessions() {
    const order = ['Asia', 'London', 'New York', 'Off hours'];
    const groups = group(state.trades, (t) => t.session || 'Unknown', order);
    $('#tSess').innerHTML = groups.map((g) => {
      const w = g.items.filter((x) => x.net > 0).length;
      const rate = g.items.length ? w / g.items.length : 0;
      const net = sum(g.items.map((x) => x.net));
      return '<div class="sess"><span class="nm">' + esc(g.label) + '</span><div class="track" role="img" aria-label="' + esc(g.label) + ' win rate ' + Math.round(rate * 100) + ' percent"><div class="fill" style="width:' + Math.round(rate * 100) + '%"></div></div><span class="pc">' + (rate * 100).toFixed(1) + '%</span><span class="meta">' + w + ' of ' + g.items.length + ' trades won · <span class="' + tone(net) + '">' + signed(net) + '</span></span></div>';
    }).join('') + '<p class="muted" style="font-size:12px;margin:6px 0 0">Sessions use the time offset set in Edit account.</p>';
  }

  function renderPerf(s) {
    const start = s.start || 1;
    const lastDay = s.days.length ? s.days[s.days.length - 1].date : '';
    const dayNet = s.days.length ? s.days[s.days.length - 1].net : 0;
    const wk = lastDay ? weekStart(lastDay) : '';
    const wkNet = sum(s.days.filter((d) => weekStart(d.date) === wk).map((d) => d.net));
    const mo = lastDay.slice(0, 7);
    const moNet = sum(s.days.filter((d) => d.date.slice(0, 7) === mo).map((d) => d.net));
    const usd = state.perfMode === 'usd';
    const fmt = (v) => (usd ? signed(v) : (v >= 0 ? '+' : '') + (v / start * 100).toFixed(2) + '%');
    $('#perf').innerHTML =
      '<h3>Performance</h3><div class="bar"><div class="a"><div class="muted">Gain %</div><b class="' + tone(s.net) + '">' + (s.net >= 0 ? '+' : '') + (s.net / start * 100).toFixed(2) + '%</b></div><div class="a" style="text-align:right"><div class="muted">NET P&amp;L</div><b class="' + tone(s.net) + '">' + signed(s.net) + '</b></div></div>' +
      '<div class="sub-h"><span>Period returns</span><span class="seg"><button type="button" data-pm="pct" class="' + (usd ? '' : 'on') + '">%</button><button type="button" data-pm="usd" class="' + (usd ? 'on' : '') + '">$</button></span></div>' +
      '<div class="periods"><div>Last day<div class="v">' + fmt(dayNet) + '</div></div><div>Last week<div class="v">' + fmt(wkNet) + '</div></div><div>Last month<div class="v">' + fmt(moNet) + '</div></div><div>All time<div class="v">' + fmt(s.net) + '</div></div></div>' +
      '<div class="sub-h"><span>Risk</span></div><div class="kv">' +
      '<div><span>Max balance drawdown</span><span class="neg">' + money(s.maxDD) + ' (' + (s.maxDD / start * 100).toFixed(2) + '%)</span></div>' +
      '<div><span>Start balance</span><span>' + money(s.start) + '</span></div>' +
      '<div><span>Current balance</span><span>' + money(s.balance) + '</span></div>' +
      '<div><span>Highest balance</span><span>' + money(s.peak) + '</span></div></div>';
  }

  function renderCal(s) {
    if (!state.trades.length) { $('#calTile').innerHTML = ''; return; }
    if (!state.calMonth) state.calMonth = s.days[s.days.length - 1].date.slice(0, 7);
    const [Y, M] = state.calMonth.split('-').map(Number);
    const first = new Date(Date.UTC(Y, M - 1, 1));
    const dim = new Date(Date.UTC(Y, M, 0)).getUTCDate();
    const dayMap = {};
    s.days.forEach((d) => { dayMap[d.date] = d.net; });
    const cnt = {};
    state.trades.forEach((t) => { cnt[t.closeDate] = (cnt[t.closeDate] || 0) + 1; });
    const monthTrades = state.trades.filter((t) => t.closeDate.slice(0, 7) === state.calMonth);
    const mNet = sum(monthTrades.map((t) => t.net));
    const start = s.start || 1;
    const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const pad = (n) => String(n).padStart(2, '0');
    const cellOf = (dt, inMonth) => {
      const key = dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
      const v = dayMap[key];
      const d = dt.getUTCDate();
      if (!inMonth) return '<div class="c out">' + d + '</div>';
      if (v == null) return '<div class="c' + (key === todayStr ? ' today' : '') + '">' + d + '</div>';
      return '<div class="c ' + (v >= 0 ? 'win' : 'loss') + '" title="' + (cnt[key] || 0) + ' trades"><span class="d">' + d + '</span>' + money(v).replace('$', '') + '<small>' + (v / start * 100).toFixed(2) + '%</small></div>';
    };
    let html = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Total'].map((x) => '<div class="dow">' + x + '</div>').join('');
    const cur = new Date(first); cur.setUTCDate(1 - first.getUTCDay());
    const monthEnd = Date.UTC(Y, M - 1, dim);
    for (let w = 0; w < 6; w++) {
      if (cur.getTime() > monthEnd) break;
      let wsum = 0, any = false, inAny = false;
      for (let k = 0; k < 7; k++) {
        const inMonth = cur.getUTCMonth() === M - 1;
        if (inMonth) { inAny = true; const key = cur.getUTCFullYear() + '-' + pad(M) + '-' + pad(cur.getUTCDate()); if (dayMap[key] != null) { wsum += dayMap[key]; any = true; } }
        html += cellOf(cur, inMonth);
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      html += any ? '<div class="c tot ' + (wsum >= 0 ? 'win' : 'loss') + '">' + signed(wsum) + '<small>' + (wsum / start * 100).toFixed(2) + '%</small></div>' : '<div class="c tot out"></div>';
    }
    const label = first.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    $('#calTile').innerHTML =
      '<div class="cal-head"><div class="cal-nav"><button type="button" id="calPrev" aria-label="Previous month">‹</button><span id="calLabel">' + label + '</span><button type="button" id="calNext" aria-label="Next month">›</button></div>' +
      '<div class="cal-chips"><div>Trades<b>' + monthTrades.length + '</b></div><div>Wins<b>' + monthTrades.filter((t) => t.net > 0).length + '</b></div><div>Profits<b>' + money(mNet).replace('$', '') + '</b></div><div>Percent<b>' + (mNet / start * 100).toFixed(2) + '%</b></div></div></div>' +
      '<div class="cal">' + html + '</div>';
  }

  function openDrawer(ticket) {
    const t = state.trades.find((x) => x.ticket === ticket);
    if (!t) return;
    const kv = (a, b) => '<div><span class="muted">' + a + '</span><span>' + b + '</span></div>';
    $('#drawer').innerHTML =
      '<div class="dh"><div><div class="sym">' + esc(t.symbol) + '<span class="pill ' + t.side + '">' + esc(t.side === 'buy' ? 'Buy' : 'Sell') + '</span></div><div class="muted">' + (t.entry == null ? '' : t.entry.toLocaleString('en-US')) + ' → ' + (t.exit == null ? '' : t.exit.toLocaleString('en-US')) + '</div></div>' +
      '<div style="text-align:right"><div class="big-num ' + tone(t.net) + '">' + signed(t.net) + '</div><div class="muted">Volume: ' + (t.lots == null ? '' : t.lots.toFixed(2)) + '</div></div></div>' +
      '<button type="button" id="drawerClose">Close</button>' +
      '<div class="kv">' + (t.units != null ? kv('TradingView units', t.units) : '') + kv('Account', esc(t.account)) + kv('Ticket', esc(t.ticket)) + kv('Opened (MT5)', esc(t.open)) + kv('Closed (MT5)', esc(t.close)) +
      kv('Stop loss / take profit', (t.sl == null ? 'none' : t.sl.toLocaleString('en-US')) + ' / ' + (t.tp == null ? 'none' : t.tp.toLocaleString('en-US'))) + kv('Pips', t.pips == null ? '' : t.pips.toFixed(1)) + kv('Held', t.held == null ? '' : t.held.toFixed(1) + ' min') + kv('Session (IST)', esc(t.session)) + kv('Weekday', esc(t.weekday)) +
      kv('Balance after', t.balance == null ? '' : money(t.balance)) + kv('Drawdown from peak', t.dd == null ? '' : money(t.dd)) + '</div>' +
      '<div class="tags">' + (t.noSL ? '<span class="tag">No SL</span>' : '') + (t.underMin ? '<span class="tag">Under min</span>' : '') + '</div>';
    $('#drawer').hidden = false; $('#drawerBg').hidden = false;
    $('#drawerClose').focus();
  }
  function closeDrawer() { $('#drawer').hidden = true; $('#drawerBg').hidden = true; }

  function group(trades, keyFn, order) {
    const map = {};
    trades.forEach((t) => { const k = keyFn(t); (map[k] = map[k] || []).push(t); });
    let keys = Object.keys(map);
    if (order) keys = order.filter((k) => map[k]).concat(keys.filter((k) => order.indexOf(k) < 0));
    else keys.sort((a, b) => map[b].length - map[a].length);
    return keys.map((k) => ({ label: k, items: map[k] }));
  }

  function renderBreakdowns() {
    const t = state.trades;
    const minHold = num(LABEL.minHold, 2);
    const blocks = [
      ['By symbol', group(t, (x) => x.symbol)],
      ['By direction', group(t, (x) => (x.side === 'buy' ? 'Buy' : 'Sell'), ['Buy', 'Sell'])],
      ['By session (IST)', group(t, (x) => x.session, ['Asia', 'London', 'New York', 'Off hours'])],
      ['By weekday', group(t, (x) => x.weekday, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])],
      ['Stop loss', group(t, (x) => (x.noSL ? 'No stop loss' : 'With stop loss'), ['With stop loss', 'No stop loss'])],
      ['Hold time', group(t, (x) => (x.underMin ? 'Under ' + minHold + ' min' : minHold + ' min or longer'), [minHold + ' min or longer', 'Under ' + minHold + ' min'])]
    ];
    $('#breakdowns').innerHTML = blocks.map((b) => {
      const rows = b[1].map((g) => {
        const net = sum(g.items.map((x) => x.net));
        const w = g.items.filter((x) => x.net > 0).length;
        return '<tr><td>' + esc(g.label) + '</td><td class="num">' + g.items.length + '</td><td class="num ' + tone(net) + '">' + signed(net) + '</td><td class="num">' + pct(w / g.items.length) + '</td><td class="num ' + tone(net) + '">' + signed(net / g.items.length) + '</td></tr>';
      }).join('');
      return '<div class="card table-wrap"><h3 style="padding:8px 8px 0">' + esc(b[0]) + '</h3><table class="data"><thead><tr><th></th><th class="num">Trades</th><th class="num">Net</th><th class="num">Win rate</th><th class="num">Avg</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }).join('');
  }

  function weekStart(dateStr) {
    const d = new Date(dateStr + 'T00:00:00Z');
    const back = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - back);
    return d.toISOString().slice(0, 10);
  }

  function renderWeekly() {
    const groups = group(state.trades, (t) => weekStart(t.closeDate)).sort((a, b) => (a.label < b.label ? 1 : -1));
    const rows = groups.map((g) => {
      const nets = g.items.map((x) => x.net);
      const net = sum(nets);
      return '<tr><td>' + g.label + '</td><td class="num">' + g.items.length + '</td><td class="num ' + tone(net) + '">' + signed(net) + '</td><td class="num">' + pct(g.items.filter((x) => x.net > 0).length / g.items.length) + '</td><td class="num pos">' + signed(Math.max(...nets)) + '</td><td class="num neg">' + signed(Math.min(...nets)) + '</td><td class="num">' + g.items.filter((x) => x.noSL).length + '</td><td class="num">' + g.items.filter((x) => x.underMin).length + '</td></tr>';
    }).join('');
    $('#weekly').innerHTML = '<thead><tr><th>Week starting (Mon)</th><th class="num">Trades</th><th class="num">Net P&amp;L</th><th class="num">Win rate</th><th class="num">Best</th><th class="num">Worst</th><th class="num">No SL</th><th class="num">Under min</th></tr></thead><tbody>' + rows + '</tbody>';
  }

  function renderTradeFilters() {
    const sel = $('#fSymbol');
    const cur = sel.value;
    const symbols = Array.from(new Set(state.trades.map((t) => t.symbol))).sort();
    sel.innerHTML = '<option value="">All</option>' + symbols.map((s) => '<option>' + esc(s) + '</option>').join('');
    sel.value = symbols.indexOf(cur) >= 0 ? cur : '';
  }

  function renderTrades() {
    const sym = $('#fSymbol').value;
    const show = $('#fShow').value;
    const q = $('#fTicket').value.trim();
    let list = state.trades.filter((t) => (
      (!sym || t.symbol === sym) &&
      (!q || t.ticket.indexOf(q) >= 0) &&
      (show === '' || (show === 'win' && t.net > 0) || (show === 'loss' && t.net < 0) || (show === 'nosl' && t.noSL) || (show === 'under' && t.underMin))
    ));
    const key = state.sort.key;
    const dir = state.sort.dir;
    list = list.slice().sort((a, b) => {
      const x = a[key], y = b[key];
      return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
    const total = list.length;
    const limit = state.showAll ? total : 100;
    const view = list.slice(0, limit);
    $('#tradeCount').textContent = total + ' of ' + state.trades.length + ' trades';
    $('#btnAll').hidden = total <= limit;

    const th = (k, label, numeric) => '<th class="sortable' + (numeric ? ' num' : '') + '" data-sort="' + k + '">' + label + (state.sort.key === k ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : '') + '</th>';
    const hasUnits = state.trades.some((t) => t.units != null);
    const head = '<thead><tr>' + th('close', 'Closed (MT5 time)') + '<th>Symbol</th><th>Side</th><th class="num">Lots</th>' + (hasUnits ? '<th class="num" title="Original size in TradingView units">Units</th>' : '') + '<th class="num">Entry</th><th class="num">Exit</th>' + th('net', 'Net P&amp;L', true) + th('pips', 'Pips', true) + th('held', 'Held (min)', true) + '<th>Session</th><th>Flags</th></tr></thead>';
    const body = view.map((t) => (
      '<tr class="row-btn" tabindex="0" data-ticket="' + esc(t.ticket) + '"><td>' + esc(t.close.slice(0, 16)) + '</td><td>' + esc(t.symbol) + '</td><td class="side-' + t.side + '">' + esc(t.side) + '</td><td class="num">' + (t.lots == null ? '' : t.lots.toFixed(2)) + '</td>' + (hasUnits ? '<td class="num">' + (t.units == null ? '' : t.units) + '</td>' : '') + '<td class="num">' + (t.entry == null ? '' : t.entry.toLocaleString('en-US')) + '</td><td class="num">' + (t.exit == null ? '' : t.exit.toLocaleString('en-US')) + '</td><td class="num ' + tone(t.net) + '">' + signed(t.net) + '</td><td class="num">' + (t.pips == null ? '' : t.pips.toFixed(1)) + '</td><td class="num">' + (t.held == null ? '' : t.held.toFixed(1)) + '</td><td>' + esc(t.session) + '</td><td>' + (t.noSL ? '<span class="tag">No SL</span>' : '') + (t.underMin ? '<span class="tag">Under min</span>' : '') + '</td></tr>'
    )).join('');
    $('#tradeTable').innerHTML = head + '<tbody>' + body + '</tbody>';
  }

  /* ---------- risk and reward calculator ---------- */
  const CALC_MODES = {
    tpd: { label: 'Profit target ($)', dollars: true, example: 100 },
    sld: { label: 'Max loss ($)', dollars: true, example: 100 },
    tpp: { label: 'Target (pips)', dollars: false, example: 200 },
    slp: { label: 'Stop loss (pips)', dollars: false, example: 50 }
  };

  // Largest risk in dollars allowed right now, and which limit is the tightest.
  function riskContext() {
    if (!Object.keys(state.settings).length || !state.acct) return null;
    const s = stats();
    const riskPct = num(LABEL.risk, 0.01);
    const share = num(LABEL.share, 0.5);
    const dailyLimit = s.start * num(LABEL.daily, 0.04);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const todayNet = sum(state.trades.filter((t) => t.closeDate === today).map((t) => t.net));
    const dailyBuffer = dailyLimit - Math.max(0, -todayNet);
    const maxLossBuffer = s.balance - s.start * (1 - num(LABEL.maxLoss, 0.1));
    const options = [
      [s.balance * riskPct, 'your ' + String(+(riskPct * 100).toFixed(2)) + '% risk limit'],
      [dailyBuffer * share, Math.round(share * 100) + '% of what is left of today\'s loss limit'],
      [maxLossBuffer, 'the room left above your max-loss floor']
    ];
    const best = options.reduce((a, b) => (b[0] < a[0] ? b : a));
    return { balance: s.balance, cap: Math.max(0, best[0]), binding: best[1] };
  }

  function calcNote() {
    if (!state.cfg.url || !state.cfg.key) return 'Connect your sheet to check this against your balance and risk limits.';
    if (!state.profile) return 'Open a profile to check this against your balance and risk limits.';
    return 'Pick one account at the top to check this against its balance and risk limits.';
  }

  function saveCalc() {
    lsSet('cfdj.calc', JSON.stringify({ mode: $('#cMode').value, ratio: $('#cRatio').value, dir: $('#cDir').value, sym: $('#cSym').value, lots: state.lotsTouched ? $('#cLots').value : '' }));
  }

  function syncRatioChips() {
    document.querySelectorAll('.ratio-row .chip').forEach((b) => {
      b.classList.toggle('on', parseFloat(b.getAttribute('data-r')) === parseFloat($('#cRatio').value));
    });
  }

  function restoreCalc() {
    try {
      const o = JSON.parse(lsGet('cfdj.calc') || '{}');
      if (o.mode && CALC_MODES[o.mode]) { $('#cMode').value = o.mode; $('#cVal').value = CALC_MODES[o.mode].example; state.lotsTouched = parseFloat(o.lots) > 0; $('#cLots').value = state.lotsTouched ? o.lots : (CALC_MODES[o.mode].dollars ? '0.05' : ''); }
      if (o.ratio && parseFloat(o.ratio) > 0) $('#cRatio').value = o.ratio;
      if (o.dir === 'buy' || o.dir === 'sell') $('#cDir').value = o.dir;
      if (o.sym) state.calcSym = o.sym;
    } catch (e) { /* ignore a bad saved value */ }
    syncRatioChips();
  }

  function renderCalc() {
    const sel = $('#cSym');
    const cur = sel.value || state.calcSym;
    sel.innerHTML = state.instruments.map((i) => '<option>' + esc(i.symbol) + '</option>').join('');
    if (state.instruments.some((i) => i.symbol === cur)) sel.value = cur;
    runCalc();
  }

  function runCalc() {
    const mode = $('#cMode').value;
    const m = CALC_MODES[mode];
    $('#cLotLabel').textContent = m.dollars ? 'Lot size' : 'Your lot size (optional)';
    $('#cLots').placeholder = m.dollars ? '' : 'Blank = suggested';
    $('#cValLabel').textContent = m.label;
    const r = parseFloat($('#cRatio').value);
    const v = parseFloat($('#cVal').value);
    const L = parseFloat($('#cLots').value);
    const inst = state.instruments.find((i) => i.symbol === $('#cSym').value);
    const ref = $('#cRef');
    ref.innerHTML = inst ? '<table class="data ref"><caption class="muted">Dollars per pip by lot size, ' + esc(inst.symbol) + '</caption><thead><tr><th>Lot size</th><th class="num">$ per pip</th></tr></thead><tbody>' +
      [1, 0.1, 0.01].map((l) => '<tr><td>' + l.toFixed(2) + '</td><td class="num">' + money(l * inst.contract * inst.pip) + '</td></tr>').join('') + '</tbody></table>' : '';
    let err = '';
    if (!inst) err = 'Pick a symbol.';
    else if (!(r > 0)) err = 'Enter a ratio above 0.';
    else if (!(v > 0)) err = 'Enter a value above 0.';
    else if (m.dollars && !(L > 0)) err = 'Enter a lot size above 0.';
    else if ($('#cLots').value !== '' && !(L > 0)) err = 'Enter a lot size above 0, or leave it blank to get a suggestion.';
    $('#cErr').textContent = err;
    const out = $('#cOut');
    out.hidden = !!err;
    if (err) return;
    saveCalc();

    const ctx = riskContext();
    const pv = inst.contract * inst.pip;
    const buy = $('#cDir').value === 'buy';
    const f1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
    const px = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const floorLots = (x) => Math.floor(x * 100 + 1e-9) / 100;
    const userLots = L > 0 ? L : null;
    let slP, tpP, lots, risk, reward;
    if (m.dollars) {
      reward = mode === 'tpd' ? v : v * r;
      risk = reward / r;
      lots = L;
      tpP = reward / (lots * pv);
      slP = risk / (lots * pv);
    } else {
      tpP = mode === 'tpp' ? v : v * r;
      slP = tpP / r;
    }
    // The most lots that keep the loss inside your limit at this stop distance.
    const suggested = ctx ? floorLots(ctx.cap / (slP * pv)) : null;
    if (!m.dollars) {
      lots = userLots != null ? userLots : suggested;
      risk = lots == null ? null : lots * slP * pv;
      reward = lots == null ? null : lots * tpP * pv;
    }

    const entry = parseFloat($('#cEntry').value);
    const hasEntry = Number.isFinite(entry) && entry > 0;
    const d = buy ? 1 : -1;
    const slPx = hasEntry ? entry - d * slP * inst.pip : null;
    const tpPx = hasEntry ? entry + d * tpP * inst.pip : null;

    let good = true;
    let msg;
    if (!ctx) {
      good = null;
      msg = calcNote();
    } else if (!m.dollars && userLots == null && lots < 0.01) {
      good = false;
      msg = 'A stop this wide needs under 0.01 lots to stay inside your limit of ' + money(ctx.cap) + ' (' + ctx.binding + '). The smallest trade, 0.01 lots, would risk ' + money(0.01 * slP * pv) + '. Tighten the stop.';
    } else if (risk > ctx.cap + 0.005) {
      good = false;
      const fit = suggested;
      msg = 'Risk is ' + money(risk) + ', above your limit of ' + money(ctx.cap) + ' (' + ctx.binding + ').' + (fit >= 0.01 ? ' Use up to ' + fit.toFixed(2) + ' lots instead.' : ' No lot size fits this stop. Tighten the stop.');
    } else {
      msg = 'Within your limit of ' + money(ctx.cap) + ' (' + ctx.binding + '). Reward to risk ' + (+r.toFixed(2)) + ' : 1.' + (userLots != null && suggested >= 0.01 ? ' Suggested max for this stop: ' + suggested.toFixed(2) + ' lots.' : '');
    }

    const sized = lots != null && lots >= 0.01;
    const lotText = lots == null ? (state.cfg.url && state.cfg.key && state.profile ? 'Pick an account to size' : 'Connect to size') : sized ? lots.toFixed(2) + ' lots' : 'Below 0.01';
    const riskText = risk == null || !sized ? '—' : money(risk);
    const rewardText = reward == null || !sized ? '—' : money(reward);
    const rpText = ctx && sized ? (risk / ctx.balance * 100).toFixed(2) + '%' : '—';
    const rw = sized ? (reward / (reward + risk)) * 100 : 0;
    const box = (title, big, rows) => '<div class="box"><p class="t">' + title + '</p><div class="big">' + esc(big) + '</div>' +
      rows.map((x) => '<div class="row"><span>' + x[0] + '</span><span>' + esc(x[1]) + '</span></div>').join('') + '</div>';
    const copyText = sized ? [inst.symbol + ' ' + (buy ? 'Buy' : 'Sell'), lots.toFixed(2) + ' lots',
      hasEntry ? 'SL ' + slPx.toFixed(2) + ', TP ' + tpPx.toFixed(2) : 'SL ' + f1(slP) + ' pips, TP ' + f1(tpP) + ' pips'].join(', ') : '';

    out.innerHTML =
      (sized ? '<div class="rbar" role="img" aria-label="Risk ' + riskText + ' compared with reward ' + rewardText + '"><div class="risk" style="width:' + (100 - rw) + '%">Risk ' + esc(riskText) + '</div><div class="reward" style="width:' + rw + '%">Reward ' + esc(rewardText) + '</div></div>' : '') +
      '<div class="boxes">' +
      box('Stop loss', f1(slP) + ' pips', [['MT5 points', Math.round(slP * inst.pip / 0.01).toLocaleString('en-US')], ['Loss if hit', sized ? '-' + riskText : '—'], ['Price level', hasEntry ? px(slPx) : 'Add entry price']]) +
      box('Take profit', f1(tpP) + ' pips', [['MT5 points', Math.round(tpP * inst.pip / 0.01).toLocaleString('en-US')], ['Profit if hit', sized ? '+' + rewardText : '—'], ['Price level', hasEntry ? px(tpPx) : 'Add entry price']]) +
      box(userLots != null ? 'Your lot size' : 'Suggested lot size', lotText,
        (userLots != null ? [['Suggested max', suggested == null ? '—' : suggested >= 0.01 ? suggested.toFixed(2) + ' lots' : 'Below 0.01']] : []).concat([['$ per pip at ' + (sized ? lots.toFixed(2) : '—') + ' lots', sized ? money(lots * pv) : '—'], ['Risk of balance', rpText], ['$ per pip at 1 lot', money(pv)]])) +
      '</div><div class="chk ' + (good === true ? 'ok' : good === false ? 'bad' : 'neutral') + '">' + esc(msg) + '</div>' +
      (copyText ? '<button type="button" id="cCopy" data-copy="' + esc(copyText) + '">Copy for MT5</button>' : '');
  }

  /* ---------- import ---------- */
  function isPosition(r) {
    return DATE_RE.test(String(r[0])) && typeof r[1] === 'number' && typeof r[5] === 'number' &&
      typeof r[9] === 'number' && DATE_RE.test(String(r[8])) && /^(buy|sell)$/i.test(String(r[3]));
  }

  function parseReport(buf) {
    const wb = XLSX.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
    let start = 0;
    let end = rows.length;
    for (let i = 0; i < rows.length; i++) { if (rows[i][0] === 'Positions') { start = i + 1; break; } }
    for (let i = start; i < rows.length; i++) { if (['Orders', 'Deals', 'Results'].indexOf(rows[i][0]) >= 0) { end = i; break; } }
    const trades = [];
    for (let i = start; i < end; i++) {
      const r = rows[i];
      if (!isPosition(r)) continue;
      const f = (v) => (v == null || v === '' ? 0 : parseFloat(v));
      const opt = (v) => (v == null || v === '' ? null : Number(v));
      trades.push([String(r[0]), Number(r[1]), String(r[2]), String(r[3]).toLowerCase(), parseFloat(r[4]), Number(r[5]), opt(r[6]), opt(r[7]), String(r[8]), Number(r[9]), f(r[10]), f(r[11]), f(r[12])]);
    }
    let balance = null;
    rows.forEach((r) => {
      const j = r.indexOf('Balance:');
      if (j >= 0 && balance == null) {
        for (let k = j + 1; k < r.length; k++) { if (typeof r[k] === 'number') { balance = r[k]; break; } }
      }
    });
    return { rows: trades, balance };
  }

  /* ---------- TradingView paper trading CSV files ---------- */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let q = false;
    const t = text.replace(/^﻿/, '');
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (q) {
        if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && t[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function tableOf(rows) {
    const head = rows[0] || [];
    return rows.slice(1).map((r) => { const o = {}; head.forEach((h, i) => { o[h.trim()] = (r[i] == null ? '' : r[i]).trim(); }); return o; });
  }

  function csvKind(head) {
    const h = head.map((x) => x.trim());
    const has = (...n) => n.every((x) => h.indexOf(x) >= 0);
    if (has('Trade number', 'Type', 'Net PnL USD', 'Order ID')) return 'trades';
    if (has('Placing time', 'Closing time', 'Order ID', 'Status')) return 'orders';
    if (has('Balance before', 'Balance after', 'Realized PnL (value)')) return 'balance';
    return 'other';
  }

  const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const tvStamp = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s); return m ? m[1] + '.' + m[2] + '.' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + m[6] : null; };
  const tvMinute = (s) => { const m = /^([A-Za-z]{3}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2})$/.exec(s); return m && MONTHS[m[1]] ? m[3] + '.' + pad2(MONTHS[m[1]]) + '.' + pad2(+m[2]) + ' ' + pad2(+m[4]) + ':' + m[5] + ':00' : null; };
  const stampMs = (s) => parseMt5(s, 0);

  /* tables: { trades, orders, balance } as arrays of header-keyed objects; returns the same shape parseReport gives. */
  function parseTradingView(t) {
    const notes = [];
    const orders = t.orders || [];
    const fills = {};
    orders.forEach((o) => { if (o.Status === 'Filled') fills[o['Order ID']] = tvStamp(o['Closing time']); });
    const pairs = {};
    t.trades.forEach((r) => {
      const k = r['Trade number'];
      const p = pairs[k] = pairs[k] || {};
      p[/^Exit/.test(r.Type) ? 'exit' : 'entry'] = r;
    });
    const instr = {};
    state.instruments.forEach((i) => { instr[i.symbol] = i; });
    const rows = [];
    const seen = {};
    const unknown = {};
    let incomplete = 0;
    Object.keys(pairs).sort((a, b) => a - b).forEach((k) => {
      const en = pairs[k].entry;
      const ex = pairs[k].exit;
      if (!en || !ex) { incomplete++; return; }
      const symbol = en.Symbol.replace(/^.*:/, '');
      const ins = instr[symbol];
      const qty = Number(en['Size (qty)']);
      if (!ins) { unknown[symbol] = (unknown[symbol] || 0) + 1; return; }
      const openT = (fills[en['Order ID']] && tvStamp0(fills[en['Order ID']])) || tvMinute(en['Date and time']);
      const closeT = (fills[ex['Order ID']] && tvStamp0(fills[ex['Order ID']])) || tvMinute(ex['Date and time']);
      if (!openT || !closeT) { incomplete++; return; }
      const side = /long/i.test(en.Type) ? 'buy' : 'sell';
      const opp = side === 'buy' ? 'Sell' : 'Buy';
      let sl = null;
      let tp = null;
      let slAt = -1;
      let tpAt = -1;
      const o0 = stampMs(openT);
      const x0 = stampMs(closeT);
      orders.forEach((o) => {
        if (o.Symbol !== en.Symbol || o.Side !== opp || o['Order ID'] === en['Order ID'] || (o.Status !== 'Filled' && o.Status !== 'Cancelled')) return;
        const pl = tvStamp(o['Placing time']); const cl = tvStamp(o['Closing time']);
        if (!pl || !cl) return;
        const pm = stampMs(tvStamp0(pl)); const cm = stampMs(tvStamp0(cl));
        if (pm < o0 || Math.abs(cm - x0) > 1000) return;
        if ((o.Type === 'Stop' || o.Type === 'Stop Loss') && o['Stop price'] !== '' && pm >= slAt) { sl = Number(o['Stop price']); slAt = pm; }
        if ((o.Type === 'Limit' || o.Type === 'Take Profit') && o['Limit price'] !== '' && pm >= tpAt) { tp = Number(o['Limit price']); tpAt = pm; }
      });
      let ticket = Number(en['Order ID']);
      seen[ticket] = (seen[ticket] || 0) + 1;
      if (seen[ticket] > 1) ticket += (seen[ticket] - 1) / 1000;
      const profit = Number(en['Net PnL USD']);
      const comm = -Math.abs(Number(en['Commission USD'] || 0));
      rows.push([openT, ticket, symbol, side, Math.round(qty / ins.contract * 10000) / 10000, Number(en.Price), sl, tp, closeT, Number(ex.Price), comm, 0, profit - comm - 0, qty]);
    });
    if (incomplete) notes.push(incomplete + ' trade' + (incomplete === 1 ? ' was' : 's were') + ' skipped because the file has only half of the entry and exit rows.');
    Object.keys(unknown).forEach((u) => notes.push(unknown[u] + ' ' + u + ' trade' + (unknown[u] === 1 ? ' was' : 's were') + ' skipped because ' + u + ' is not in your instruments table (Settings tab).'));
    if (!orders.length) notes.push('Times are to the minute and stop loss and take profit levels are blank. Add the order-history file as well for exact times and levels.');
    let balance = null;
    let startBalance = null;
    if (t.balance && t.balance.length) {
      const sorted = t.balance.slice().sort((a, b) => (a.Time < b.Time ? -1 : 1));
      startBalance = Number(sorted[0]['Balance before']);
      balance = Math.round(Number(sorted[sorted.length - 1]['Balance after']) * 100) / 100;
    }
    return { rows, balance, startBalance, notes, source: 'TradingView paper trading' };
  }
  const tvStamp0 = (s) => s; // stamps are already in yyyy.MM.dd HH:mm:ss form

  function showImportError(html) {
    state.parsed = null;
    $('#importResult').innerHTML = '<div class="banner bad">' + html + '</div>';
  }

  function readFile(file) {
    const isCsv = /\.csv$/i.test(file.name) || /csv|text\/plain/.test(file.type || '');
    return isCsv ? file.text().then((text) => ({ file, csv: parseCsv(text) })) : file.arrayBuffer().then((buf) => ({ file, buf }));
  }

  function handleFiles(list) {
    const files = Array.from(list || []);
    if (!files.length) return;
    $('#importResult').innerHTML = '<p class="muted">Reading ' + esc(files.map((f) => f.name).join(', ')) + '...</p>';
    Promise.all(files.map(readFile)).then((items) => {
      const book = items.find((x) => x.buf);
      if (book) {
        const parsed = parseReport(book.buf);
        parsed.fileName = book.file.name;
        if (!parsed.rows.length) {
          showImportError('<strong>No trades found in this file.</strong> In MT5, open the History tab, right-click, choose Positions, then Report, then Open XML (MS Excel), and use that file. For TradingView paper trading, drop the CSV files instead.');
          return;
        }
        state.parsed = parsed;
        renderImportPreview();
        return;
      }
      const t = {};
      const ignored = [];
      items.forEach((x) => {
        const k = x.csv.length ? csvKind(x.csv[0]) : 'other';
        if (k === 'other') ignored.push(x.file.name); else t[k] = (t[k] || []).concat(tableOf(x.csv));
      });
      if (!t.trades) {
        showImportError('<strong>This does not look like a trade file I can read.</strong> For TradingView paper trading, drop the <em>trade-history</em> CSV (it has the Trade number and Net PnL columns), together with <em>order-history-all</em> for exact times and stop loss levels. For MT5, use the Excel report.');
        return;
      }
      const parsed = parseTradingView(t);
      parsed.fileName = 'TradingView paper trading (' + items.length + ' file' + (items.length === 1 ? '' : 's') + ')';
      if (ignored.length) parsed.notes.push('Not needed, so left out: ' + ignored.join(', ') + '.');
      if (!parsed.rows.length) { showImportError('<strong>No closed trades were found.</strong> ' + esc(parsed.notes.join(' '))); return; }
      state.parsed = parsed;
      renderImportPreview();
    }).catch((e) => showImportError('<strong>Could not read the file.</strong> ' + esc(e.message)));
  }

  const acctStart = (name) => { const a = state.accounts.find((x) => x.name === name); return a ? a.start : 0; };
  const startMismatch = (p) => p.startBalance != null && Math.abs(acctStart(state.importAcct) - p.startBalance) >= 0.5;

  function renderImportPreview() {
    const p = state.parsed;
    if (p.startBalance != null && !p.acctSet) {
      p.acctSet = true;
      const match = state.accounts.find((a) => Math.abs(a.start - p.startBalance) < 0.5);
      if (match) state.importAcct = match.name;
    }
    if (!state.accounts.some((a) => a.name === state.importAcct)) state.importAcct = state.acct || (state.accounts[0] ? state.accounts[0].name : '');
    const known = new Set(state.raw.filter((r) => r[13] === state.importAcct).map((r) => String(r[1])));
    const fresh = p.rows.filter((r) => !known.has(String(r[1])));
    const opens = p.rows.map((r) => r[0]).sort();
    const closes = p.rows.map((r) => r[8]).sort();
    const connected = state.cfg.url && state.cfg.key && state.profile;
    const netOf = (r) => r[12] + r[10] + r[11];
    const preview = fresh.slice(0, 8).map((r) => '<tr><td>' + esc(r[8].slice(0, 16)) + '</td><td>' + esc(r[2].replace(/\.x$/i, '')) + '</td><td class="side-' + r[3] + '">' + r[3] + '</td><td class="num">' + r[4].toFixed(2) + '</td><td class="num ' + tone(netOf(r)) + '">' + signed(netOf(r)) + '</td></tr>').join('');

    $('#importResult').innerHTML =
      '<p><strong>' + esc(p.fileName) + '</strong></p>' +
      (p.notes || []).map((n) => '<div class="banner warn">' + esc(n) + '</div>').join('') +
      (startMismatch(p) ? '<div class="banner warn"><strong>Check the account.</strong> This file starts at ' + money(p.startBalance) + ' but ' + esc(state.importAcct) + ' starts at ' + money(acctStart(state.importAcct)) + '. If these are paper trades, add a separate account first (account menu, + Add account), then drop the files again.</div>' : '') +
      '<div class="summary">' +
      '<div><div class="label">Trades in file</div><div class="value">' + p.rows.length + '</div></div>' +
      '<div><div class="label">New to your sheet</div><div class="value">' + (connected ? fresh.length : 'Connect first') + '</div></div>' +
      '<div><div class="label">Period</div><div class="value" style="font-size:14px">' + esc(opens[0].slice(0, 10).replace(/\./g, '-')) + ' to ' + esc(closes[closes.length - 1].slice(0, 10).replace(/\./g, '-')) + '</div></div>' +
      '<div><div class="label">Balance in report</div><div class="value">' + (p.balance == null ? 'Not found' : money(p.balance)) + '</div></div>' +
      (p.startBalance != null ? '<div><div class="label">Start balance in file</div><div class="value">' + money(p.startBalance) + '</div></div>' : '') +
      '</div>' +
      (connected && fresh.length ? '<div class="table-wrap"><table class="data"><thead><tr><th>Closed</th><th>Symbol</th><th>Side</th><th class="num">Lots</th><th class="num">Net</th></tr></thead><tbody>' + preview + '</tbody></table>' + (fresh.length > 8 ? '<p class="muted" style="padding:0 8px">and ' + (fresh.length - 8) + ' more</p>' : '') + '</div>' : '') +
      (connected && !fresh.length ? '<p class="muted">Every trade in this file is already in your sheet.</p>' : '') +
      '<div class="import-actions">' +
      '<label>Add to account <select id="importAcct">' + state.accounts.map((a) => '<option' + (a.name === state.importAcct ? ' selected' : '') + '>' + esc(a.name) + '</option>').join('') + '</select></label>' +
      '<button id="btnImport" class="primary" type="button">' + (fresh.length ? 'Add ' + fresh.length + ' new trade' + (fresh.length === 1 ? '' : 's') + ' to Google Sheet' : (p.balance != null ? 'Update balance only' : 'Nothing new to add')) + '</button>' +
      '<label>Mode <select id="importMode"><option value="merge">Add new trades only</option><option value="replace">Replace all trades with this file</option></select></label>' +
      '</div><div id="importMsg" aria-live="polite"></div>';

    $('#btnImport').addEventListener('click', doImport);
    $('#importAcct').addEventListener('change', (e) => { state.importAcct = e.target.value; renderImportPreview(); });
  }

  function doImport() {
    const p = state.parsed;
    const msg = $('#importMsg');
    if (!state.cfg.url || !state.cfg.key) { openDialog(); return; }
    const acct = $('#importAcct').value;
    const mode = $('#importMode').value;
    if (startMismatch(p) && !window.confirm('This file starts at ' + money(p.startBalance) + ' but ' + acct + ' starts at ' + money(acctStart(acct)) + '. Add these trades to ' + acct + ' anyway?')) return;
    if (mode === 'replace' && !window.confirm('Replace every trade in ' + acct + ' with the ' + p.rows.length + ' trades in this file? Trades of this account that are not in the file will be removed. Your other accounts are not touched.')) return;
    const btn = $('#btnImport');
    btn.disabled = true;
    msg.innerHTML = '<p class="muted">Sending to your Google Sheet...</p>';
    papi('import', { account: acct, rows: p.rows, mode, balance: p.balance }).then((res) => {
      state.acct = acct; lsSet('cfdj.acct.' + state.profile, acct);
      state.parsed = null;
      $('#importResult').innerHTML = '<div class="banner good"><strong>Done.</strong> Added ' + res.added + ' new trade' + (res.added === 1 ? '' : 's') + ', skipped ' + res.skipped + ' already in ' + esc(acct) + '. It now holds ' + res.total + ' trades.</div>';
      return load();
    }).catch((e) => {
      btn.disabled = false;
      msg.innerHTML = '<div class="banner bad"><strong>Import failed.</strong> ' + esc(e.message) + '</div>';
    });
  }

  /* ---------- connection dialog ---------- */
  function openDialog() {
    $('#inUrl').value = state.cfg.url;
    $('#inKey').value = state.cfg.key;
    $('#connectError').textContent = '';
    $('#dlg').showModal();
  }

  /* ---------- profiles ---------- */
  function clearProfile() {
    state.profile = ''; state.pin = ''; state.raw = []; state.accounts = []; state.trades = []; state.settings = {};
    state.acct = ''; state.acctChosen = false; state.parsed = null; state.generatedAt = null;
    ssDel('cfdj.sess');
    $('#importResult').innerHTML = '';
    destroyCharts(); closeDrawer();
  }

  function showGate() {
    setMode('gate');
    setSub('Choose a profile');
    showBanner('', '');
    $('#gateBody').innerHTML = '<p class="muted" style="text-align:center;padding:40px 0">Loading profiles...</p>';
    renderCalc();
    return api('profiles').then((d) => {
      state.profiles = d.profiles || []; state.legacy = d.legacy || null;
      renderGate();
    }).catch((e) => {
      $('#gateBody').innerHTML = '';
      showBanner('bad', '<strong>Could not load profiles.</strong> ' + esc(e.message));
      setSub('Connection problem');
    });
  }

  function renderGate() {
    const cards = state.profiles.map((p) => '<button type="button" class="pc" data-name="' + esc(p.name) + '"><div class="av" style="background:' + colorOf(p.name) + '">' + esc(initialOf(p.name)) + '</div><b>' + esc(p.name) + '</b><span class="s">Enter PIN</span></button>').join('');
    $('#gateBody').innerHTML = '<div class="pick"><h2>Who\'s trading?</h2><div class="muted">' + (state.profiles.length ? 'Pick your profile and enter your PIN.' : 'No profiles yet. Add the first one.') + '</div>' +
      '<div class="cards">' + cards + '<button type="button" class="pc add" id="addProfile"><div class="av">+</div><b>Add profile</b><span class="s">Name and PIN</span></button></div>' +
      '<p class="muted" style="font-size:12px;margin-top:20px">A PIN keeps casual visitors out. The owner of the Google Sheet can still see every profile in the sheet.</p></div>';
  }

  function openPin(name) {
    $('#pinForm').setAttribute('data-name', name);
    $('#pinTitle').textContent = 'Enter PIN for ' + name;
    $('#pinIn').value = ''; $('#pinError').textContent = '';
    $('#pinGo').disabled = false;
    $('#pinDlg').showModal();
    $('#pinIn').focus();
  }

  function enter(d, pin) {
    state.profile = d.profile; state.pin = pin; state.acctChosen = false;
    ssSet('cfdj.sess', JSON.stringify({ name: d.profile, pin: pin }));
    ingestProfile(d);
    setMode('app');
    renderAll();
  }

  function fillWho() {
    const av = $('#avatar');
    av.textContent = initialOf(state.profile); av.style.background = colorOf(state.profile);
    const many = state.accounts.length > 1;
    $('#acctSel').innerHTML = (many ? '<option value="__all">All accounts</option>' : '') +
      state.accounts.map((a) => '<option value="' + esc(a.name) + '">' + esc(a.name) + '</option>').join('') + '<option value="__add">+ Add account...</option>';
    $('#acctSel').value = state.acct || (many ? '__all' : (state.accounts[0] ? state.accounts[0].name : ''));
  }

  const FORM_FIELDS = ['fName', 'fPin', 'fPin2', 'fAcct', 'fStart', 'fRisk', 'fDaily', 'fMax', 'fTarget', 'fMinDays', 'fMinHold', 'fOffset', 'fShare'];
  function openForm(mode) {
    state.formMode = mode;
    FORM_FIELDS.forEach((f) => { $('#' + f).value = ''; });
    const pc = (v) => String(+(v * 100).toFixed(4));
    let a = { name: '', start: 5000, risk: 0.01, daily: 0.04, maxLoss: 0.1, target: 0.08, minDays: 3, minHold: 2, offset: 0, share: 0.5 };
    $('#fAdoptWrap').hidden = true; $('#fAdopt').checked = false;
    if (mode === 'edit') a = state.accounts.find((x) => x.name === state.acct) || a;
    if (mode === 'newProfile' && state.legacy && state.legacy.account) {
      a = Object.assign({}, state.legacy.account);
      $('#fAdoptWrap').hidden = false; $('#fAdopt').checked = true;
      $('#fAdoptText').textContent = 'Move my ' + state.legacy.count + ' existing trades into this account';
    }
    $('#fProfileBlock').hidden = mode !== 'newProfile';
    $('#formTitle').textContent = mode === 'newProfile' ? 'Add profile' : mode === 'edit' ? 'Edit account' : 'Add account';
    $('#fAcct').value = a.name; $('#fAcct').disabled = mode === 'edit';
    $('#fStart').value = a.start; $('#fRisk').value = pc(a.risk); $('#fDaily').value = pc(a.daily); $('#fMax').value = pc(a.maxLoss);
    $('#fTarget').value = pc(a.target); $('#fMinDays').value = a.minDays; $('#fMinHold').value = a.minHold; $('#fOffset').value = a.offset; $('#fShare').value = pc(a.share);
    $('#formError').textContent = ''; $('#formGo').disabled = false;
    $('#formDlg').showModal();
    (mode === 'newProfile' ? $('#fName') : mode === 'edit' ? $('#fStart') : $('#fAcct')).focus();
  }

  function readForm() {
    const n = (id) => Number($('#' + id).value);
    return {
      name: $('#fAcct').value.trim(), start: n('fStart'), risk: n('fRisk') / 100, daily: n('fDaily') / 100, maxLoss: n('fMax') / 100,
      target: n('fTarget') / 100, minDays: n('fMinDays'), minHold: n('fMinHold'), offset: n('fOffset'), share: n('fShare') / 100
    };
  }

  function loadData() {
    setSub('Loading...');
    return papi('data').then((d) => { enter(d, state.pin); }).catch((e) => {
      if (/PIN|profile|locked/i.test(e.message)) {
        clearProfile();
        return showGate().then(() => showBanner('bad', '<strong>' + esc(e.message) + '</strong>'));
      }
      showBanner('bad', '<strong>Could not load your data.</strong> ' + esc(e.message));
      setSub('Connection problem');
    });
  }

  function load() {
    if (!state.cfg.url || !state.cfg.key) { renderDisconnected(); return Promise.resolve(); }
    if (!state.profile) return showGate();
    return loadData();
  }

  function wire() {
    $('#btnConnect').addEventListener('click', openDialog);
    $('#btnRefresh').addEventListener('click', load);
    $('#btnCancel').addEventListener('click', () => $('#dlg').close());
    $('#btnForget').addEventListener('click', () => {
      lsDel('cfdj.url'); lsDel('cfdj.key');
      state.cfg = { url: '', key: '' }; clearProfile();
      $('#dlg').close();
      renderDisconnected();
    });
    $('#connectForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const url = $('#inUrl').value.trim();
      const key = $('#inKey').value.trim();
      const save = $('#btnSave');
      save.disabled = true;
      $('#connectError').textContent = '';
      const prev = state.cfg;
      state.cfg = { url, key };
      api('profiles').then(() => {
        lsSet('cfdj.url', url); lsSet('cfdj.key', key);
        $('#dlg').close();
        clearProfile();
        return showGate();
      }).catch((err) => {
        state.cfg = prev;
        $('#connectError').textContent = err.message;
      }).then(() => { save.disabled = false; });
    });

    $('#gateBody').addEventListener('click', (e) => {
      if (e.target.closest('#addProfile')) { openForm('newProfile'); return; }
      const c = e.target.closest('.pc[data-name]');
      if (c) openPin(c.getAttribute('data-name'));
    });
    $('#pinCancel').addEventListener('click', () => $('#pinDlg').close());
    $('#pinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('#pinForm').getAttribute('data-name');
      const pin = $('#pinIn').value;
      $('#pinGo').disabled = true; $('#pinError').textContent = '';
      api('data', { profile: name, pin }).then((d) => { $('#pinDlg').close(); enter(d, pin); }).catch((err) => {
        $('#pinError').textContent = err.message; $('#pinIn').value = ''; $('#pinIn').focus();
      }).then(() => { $('#pinGo').disabled = false; });
    });

    $('#formCancel').addEventListener('click', () => $('#formDlg').close());
    $('#formForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const mode = state.formMode;
      const err = $('#formError');
      const acct = readForm();
      err.textContent = '';
      const done = (p) => { $('#formGo').disabled = true; return p.catch((x) => { err.textContent = x.message; }).then(() => { $('#formGo').disabled = false; }); };
      if (mode === 'newProfile') {
        const name = $('#fName').value.trim(); const pin = $('#fPin').value;
        if (!name) { err.textContent = 'Enter your name.'; return; }
        if (!/^\d{4,6}$/.test(pin)) { err.textContent = 'The PIN must be 4 to 6 digits.'; return; }
        if (pin !== $('#fPin2').value) { err.textContent = 'The two PINs do not match.'; return; }
        done(api('createProfile', { name, pin, account: acct, adoptLegacy: !$('#fAdoptWrap').hidden && $('#fAdopt').checked })
          .then(() => api('data', { profile: name, pin }))
          .then((d) => { $('#formDlg').close(); enter(d, pin); }));
      } else if (mode === 'addAccount') {
        done(papi('addAccount', { account: acct }).then(() => { state.acct = acct.name; lsSet('cfdj.acct.' + state.profile, acct.name); $('#formDlg').close(); return loadData(); }));
      } else {
        done(papi('updateAccount', { account: acct }).then(() => { $('#formDlg').close(); return loadData(); }));
      }
    });

    $('#acctSel').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === '__add') { fillWho(); openForm('addAccount'); return; }
      state.acct = v === '__all' ? '' : v;
      lsSet('cfdj.acct.' + state.profile, v);
      state.importAcct = '';
      applyAccount(); renderAll();
    });
    $('#btnEditAcct').addEventListener('click', () => {
      if (!state.acct) { showBanner('', '<strong>Pick one account at the top first,</strong> then choose Edit account.'); return; }
      openForm('edit');
    });
    $('#btnSwitch').addEventListener('click', () => { clearProfile(); showGate(); });
    $('#btnLock').addEventListener('click', () => { const n = state.profile; clearProfile(); showGate().then(() => openPin(n)); });
    $('#btnPin').addEventListener('click', () => {
      ['chgOld', 'chgNew', 'chgNew2'].forEach((i) => { $('#' + i).value = ''; });
      $('#chgError').textContent = ''; $('#chgDlg').showModal(); $('#chgOld').focus();
    });
    $('#chgCancel').addEventListener('click', () => $('#chgDlg').close());
    $('#chgForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = $('#chgError'); err.textContent = '';
      const np = $('#chgNew').value;
      if (!/^\d{4,6}$/.test(np)) { err.textContent = 'The new PIN must be 4 to 6 digits.'; return; }
      if (np !== $('#chgNew2').value) { err.textContent = 'The two new PINs do not match.'; return; }
      api('changePin', { profile: state.profile, pin: $('#chgOld').value, newPin: np }).then(() => {
        state.pin = np; ssSet('cfdj.sess', JSON.stringify({ name: state.profile, pin: np }));
        $('#chgDlg').close();
        showBanner('good', '<strong>PIN changed.</strong>');
      }).catch((x) => { err.textContent = x.message; });
    });

    ['#fSymbol', '#fShow'].forEach((s) => $(s).addEventListener('change', () => { state.showAll = false; renderTrades(); }));
    $('#fTicket').addEventListener('input', () => { state.showAll = false; renderTrades(); });
    $('#btnAll').addEventListener('click', () => { state.showAll = true; renderTrades(); });
    $('#tradeTable').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (!th) return;
      const k = th.getAttribute('data-sort');
      state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : -1 };
      renderTrades();
    });

    restoreCalc();
    $('#cLots').addEventListener('input', () => { state.lotsTouched = $('#cLots').value !== ''; });
    ['#cSym', '#cDir', '#cEntry', '#cVal', '#cLots', '#cRatio'].forEach((s) => {
      $(s).addEventListener('input', () => { if (s === '#cRatio') syncRatioChips(); runCalc(); });
      if ($(s).tagName === 'SELECT') $(s).addEventListener('change', runCalc);
    });
    $('#cMode').addEventListener('change', () => {
      const cm = CALC_MODES[$('#cMode').value];
      $('#cVal').value = cm.example;
      if (cm.dollars && !(parseFloat($('#cLots').value) > 0)) { $('#cLots').value = '0.05'; state.lotsTouched = false; }
      if (!cm.dollars && !state.lotsTouched) $('#cLots').value = '';
      runCalc();
    });
    document.querySelectorAll('.ratio-row .chip').forEach((b) => b.addEventListener('click', () => {
      $('#cRatio').value = b.getAttribute('data-r'); syncRatioChips(); runCalc();
    }));
    $('#tradeTable').addEventListener('click', (e) => { const r = e.target.closest('tr[data-ticket]'); if (r) openDrawer(r.getAttribute('data-ticket')); });
    $('#tradeTable').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const r = e.target.closest('tr[data-ticket]'); if (r) openDrawer(r.getAttribute('data-ticket')); } });
    $('#drawerBg').addEventListener('click', closeDrawer);
    $('#drawer').addEventListener('click', (e) => { if (e.target.closest('#drawerClose')) closeDrawer(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
    $('#calTile').addEventListener('click', (e) => {
      const b = e.target.closest('#calPrev, #calNext'); if (!b || !state.calMonth) return;
      const [y, m] = state.calMonth.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 + (b.id === 'calNext' ? 1 : -1), 1));
      state.calMonth = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); renderCal(stats());
    });
    $('#perf').addEventListener('click', (e) => { const b = e.target.closest('[data-pm]'); if (b) { state.perfMode = b.getAttribute('data-pm'); renderPerf(stats()); } });
    $('#cOut').addEventListener('click', (e) => {
      const b = e.target.closest('#cCopy');
      if (!b) return;
      const text = b.getAttribute('data-copy');
      const done = () => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy for MT5'; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => { b.textContent = 'Copy failed'; });
      else b.textContent = 'Copy not available here';
    });

    const drop = $('#drop');
    $('#file').addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => handleFiles(e.dataTransfer.files));

    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (state.trades.length) renderCharts(stats()); });
    }
  }

  state.cfg = { url: lsGet('cfdj.url'), key: lsGet('cfdj.key') };
  try { const sess = JSON.parse(ssGet('cfdj.sess') || 'null'); if (sess && sess.name && sess.pin) { state.profile = sess.name; state.pin = sess.pin; } } catch (e) { /* ignore a bad session */ }
  wire();
  load();
})();
