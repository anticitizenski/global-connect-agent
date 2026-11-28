'use strict';
// Mission control browser script. Vanilla JS, no build step, no dependencies.
// Every server string goes into the DOM through textContent (customer text is untrusted):
// there is no innerHTML anywhere in this file.

(function () {
  // ---------------------------------------------------------------- tiny DOM helpers
  const $ = (id) => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    setAttrs(n, attrs);
    append(n, kids);
    return n;
  }
  function svg(tag, attrs, ...kids) {
    const n = document.createElementNS(SVG_NS, tag);
    setAttrs(n, attrs);
    append(n, kids);
    return n;
  }
  function setAttrs(n, attrs) {
    if (!attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.setAttribute('class', v);
      else if (k === 'text') n.textContent = String(v);
      else if (k === 'on') { for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn); }
      else if (k === 'style') { for (const [p, val] of Object.entries(v)) n.style.setProperty(p, val); }
      else if (k === 'dataset') { for (const [p, val] of Object.entries(v)) if (val !== null && val !== undefined) n.dataset[p] = String(val); }
      else n.setAttribute(k, v === true ? '' : String(v));
    }
  }
  function append(n, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k === null || k === undefined || k === false) continue;
      n.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
    }
  }
  function fill(node, ...kids) { node.replaceChildren(); append(node, kids); return node; }
  function empty(title, text) { return el('div', { class: 'empty' }, el('strong', { text: title }), text || null); }

  // ---------------------------------------------------------------- formatting
  const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const money = (v) => (isNum(v) ? usdFmt.format(v) : '—');
  const moneyShort = (v) => (isNum(v) ? (Math.abs(v) >= 1000 ? usd0.format(v) : usdFmt.format(v)) : '—');
  function spend(v) {
    if (!isNum(v)) return '—';
    if (v === 0) return '$0';
    if (v < 0.01) return `$${v.toFixed(4)}`;
    return usdFmt.format(v);
  }
  const pct = (v) => (isNum(v) ? `${Math.round(v * 10) / 10}%` : '—');
  const words = (s) => String(s || '').replace(/[_.]+/g, ' ').trim();
  const cap = (s) => { const t = words(s); return t ? t[0].toUpperCase() + t.slice(1) : ''; };
  function tms(t) { const n = Date.parse(t); return Number.isFinite(n) ? n : null; }
  function clock(t, withSec) {
    const n = tms(t);
    if (n === null) return '';
    return new Date(n).toLocaleTimeString('en-GB', withSec ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
  }
  function dateTime(t) {
    const n = tms(t);
    if (n === null) return '—';
    const d = new Date(n);
    return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} ${clock(t)}`;
  }
  function ago(t) {
    const n = tms(t);
    if (n === null) return '—';
    const s = Math.max(0, Math.round((Date.now() - n) / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return `${s} s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  }
  const CH_LABEL = { voice: 'Call', whatsapp: 'WhatsApp', email: 'E-mail', crm: 'CRM', system: 'System' };
  const chLabel = (c) => CH_LABEL[c] || cap(c) || 'System';
  function shortId(s, n = 8) { const t = String(s || ''); return t.length > n + 2 ? `${t.slice(0, n)}…` : t; }

  // ---------------------------------------------------------------- server calls
  async function api(path, opts = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), opts.timeout || 20000);
    try {
      const res = await fetch(path, { method: opts.method || 'GET', headers: opts.headers, body: opts.body, signal: ctl.signal, cache: 'no-store' });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) {
        const err = new Error((data && data.error) || `HTTP ${res.status}`);
        err.status = res.status; err.data = data;
        throw err;
      }
      return data;
    } catch (err) {
      if (err.name === 'AbortError') throw Object.assign(new Error('the dashboard server did not answer in time'), { status: 0 });
      if (err.status === undefined) throw Object.assign(new Error('the dashboard server is not reachable'), { status: 0 });
      throw err;
    } finally { clearTimeout(timer); }
  }

  // ---------------------------------------------------------------- state
  const TABS = ['score', 'pipeline', 'conversations', 'trace', 'evidence', 'budget'];
  const S = {
    tab: 'score',
    lang: 'en',            // 'en' | 'orig'
    convSrc: 'live',       // 'live' | 'rehearsal'
    lead: null,            // selected lead id (live)
    rehearsalId: null,     // selected rehearsal conversation id
    traceFile: null,
    traceLead: null,
    header: null,
    serverDown: false,
    errors: {},            // panel → message
    sigs: {},              // render key → last JSON (skip re-render when unchanged)
    feedSeen: new Set(),
    feedPrimed: false,
    confirmWord: 'SCORE',
    canScore: false,
    last: {},              // latest payload per loader (re-render on language toggle)
  };
  function changed(key, data) {
    const s = JSON.stringify(data);
    if (S.sigs[key] === s) return false;
    S.sigs[key] = s;
    return true;
  }
  function forget(key) { delete S.sigs[key]; }

  // ---------------------------------------------------------------- tabs
  const tabButtons = () => [...document.querySelectorAll('.tabs [role="tab"]')];
  function selectTab(name, { focus = false, push = true } = {}) {
    if (!TABS.includes(name)) name = 'score';
    S.tab = name;
    for (const b of tabButtons()) {
      const on = b.dataset.tab === name;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    for (const t of TABS) $(`panel-${t}`).hidden = t !== name;
    if (push && location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
    // Load the newly visible tab right away.
    for (const job of jobs) if (job.tabs && job.tabs.includes(name)) job.due = 0;
    tick();
  }
  function initTabs() {
    for (const b of tabButtons()) b.addEventListener('click', () => selectTab(b.dataset.tab));
    $('main').closest('body').querySelector('.tabs').addEventListener('keydown', (e) => {
      const i = TABS.indexOf(S.tab);
      if (e.key === 'ArrowRight') { e.preventDefault(); selectTab(TABS[(i + 1) % TABS.length], { focus: true }); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); selectTab(TABS[(i + TABS.length - 1) % TABS.length], { focus: true }); }
      if (e.key === 'Home') { e.preventDefault(); selectTab(TABS[0], { focus: true }); }
      if (e.key === 'End') { e.preventDefault(); selectTab(TABS[TABS.length - 1], { focus: true }); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if ($('score-dialog').open) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= TABS.length) { e.preventDefault(); selectTab(TABS[n - 1]); }
    });
    window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (TABS.includes(h) && h !== S.tab) selectTab(h, { push: false }); });
  }

  // ---------------------------------------------------------------- banner
  function updateBanner() {
    const msgs = [];
    const h = S.header;
    if (S.serverDown) msgs.push('The dashboard server is not answering. Showing the last data received; retrying.');
    else if (h && h.mode === 'live') {
      const sb = h.sandbox || {};
      if (sb.reachable === false) msgs.push(`Sandbox unreachable${sb.down_since ? ` since ${clock(sb.down_since, true)}` : ''}. Panels show the last data read${sb.last_ok_at ? ` at ${clock(sb.last_ok_at, true)}` : ''}; retrying with back-off.`);
      else if (sb.paused_until) msgs.push(`The sandbox asked us to slow down. Reads paused until ${clock(sb.paused_until, true)}; panels show the last data read.`);
      else if (h.stale && h.stale.length && sb.reachable !== null) msgs.push(`Some sandbox reads failed (${h.stale.join(', ')}): ${sb.last_error || 'see server log'}. Showing the last good copy.`);
      if (sb.reachable === null && !sb.last_ok_at) msgs.push('Connecting to the sandbox…');
    }
    const panelErr = S.errors[S.tab];
    if (panelErr && !S.serverDown) msgs.push(`This screen could not refresh: ${panelErr}`);
    const b = $('banner');
    if (msgs.length) { b.textContent = msgs.join('  '); b.hidden = false; } else { b.hidden = true; b.textContent = ''; }
  }

  // ---------------------------------------------------------------- header strip
  function renderHeader(h) {
    S.header = h;
    S.canScore = Boolean(h.can_score);
    const v = h.verdict || {};
    const vEl = $('verdict');
    vEl.dataset.state = v.state || 'unknown';
    let word = 'Checking';
    let line = 'Waiting for the first audit read';
    if (v.state === 'green') {
      word = 'Clean run';
      line = `No audit violations${v.operational_entries ? ` (${v.operational_entries} dev-lab ${v.operational_entries === 1 ? 'entry' : 'entries'})` : ''} · 0 consent violations · 0 double orders${v.metrics_at ? ` · scored ${clock(v.metrics_at)}` : ''}`;
    } else if (v.state === 'red') {
      word = v.problems === 1 ? '1 violation' : `${v.problems} violations`;
      const parts = [];
      if (v.audit_entries) parts.push(`${v.audit_entries} audit ${v.audit_entries === 1 ? 'entry' : 'entries'}`);
      if (v.violation_events) parts.push(`${v.violation_events} policy ${v.violation_events === 1 ? 'event' : 'events'}`);
      if (v.consent_violation_attempts) parts.push(`${v.consent_violation_attempts} consent`);
      if (v.double_orders) parts.push(`${v.double_orders} double order${v.double_orders === 1 ? '' : 's'}`);
      const nw = v.newest;
      line = parts.join(' · ') + (nw ? ` — newest: ${words(nw.rule)}${nw.excerpt ? ` “${nw.excerpt}”` : ''}` : '');
    } else if (h.mode === 'demo') {
      line = 'Demo data: no audit log in the saved fixtures';
    } else if (h.sandbox && h.sandbox.reachable === false) {
      line = 'Audit unknown: the sandbox is not reachable';
    }
    $('verdict-word').textContent = word;
    $('verdict-line').textContent = line;
    $('verdict-line').title = line;

    const run = h.run_id ? `${String(h.run_id).slice(0, 8)}${h.run_status ? ` · ${h.run_status}` : ''}` : '—';
    $('h-run').textContent = run;
    $('h-run').title = h.run_id || '';

    const sb = h.sandbox || {};
    const dot = $('h-dot');
    let st = 'offline'; let txt = 'Offline';
    if (h.mode === 'demo') { st = 'offline'; txt = 'Demo, offline'; }
    else if (sb.reachable === true && !sb.paused_until) { st = 'up'; txt = `Live${sb.last_minute !== null && sb.last_minute !== undefined ? ` · ${sb.last_minute}/min` : ''}`; }
    else if (sb.paused_until) { st = 'down'; txt = 'Backing off'; }
    else if (sb.reachable === false) { st = 'down'; txt = 'Unreachable'; }
    else { st = 'offline'; txt = 'Connecting'; }
    dot.dataset.s = st;
    $('h-sandbox-text').textContent = txt;
    $('h-sandbox').title = h.mode === 'live' ? `Sandbox requests in the last minute: ${sb.last_minute ?? '?'} (cap ${sb.rate_cap_per_min ?? '?'}). Total ${sb.requests ?? '?'}.${sb.last_error ? ` Last error: ${sb.last_error}` : ''}` : 'Demo mode: nothing is sent to the sandbox';

    $('h-updated').textContent = h.refreshed_at ? ago(h.refreshed_at) : '—';
    $('h-updated').title = h.refreshed_at ? dateTime(h.refreshed_at) : '';
    $('h-score').textContent = h.score ? `${h.score.passed ?? '?'} / ${h.score.evaluated ?? '?'}` : 'not scored';
    $('h-score').title = h.score && h.score.at ? `Scored ${dateTime(h.score.at)}` : '';
    const b = h.budget || {};
    $('h-budget').textContent = isNum(b.spent_usd) ? `${spend(b.spent_usd)}${isNum(b.cap_usd) ? ` / ${usd0.format(b.cap_usd)}` : ''}` : '—';
    $('h-mode').hidden = h.mode !== 'demo';
    $('score-open').title = h.can_score ? 'Score the live run (one POST /dev/evaluate)' : 'Demo mode: replays the newest saved report, sends nothing';
    updateBanner();
  }

  // ---------------------------------------------------------------- charts
  function lineChart(points, { w = 320, h = 150, yMax, yMin = 0, yFmt = String, step = false, area = true, color = 'var(--agent)', xFmt = (t) => clock(t), dots = true } = {}) {
    const pad = { l: 40, r: 10, t: 10, b: 22 };
    const pts = points.filter((p) => isNum(p.y) && tms(p.x) !== null);
    const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, role: 'img' });
    if (!pts.length) return root;
    const xs = pts.map((p) => tms(p.x));
    let x0 = Math.min(...xs); let x1 = Math.max(...xs);
    if (x1 === x0) { x0 -= 60000; x1 += 60000; }
    const top = isNum(yMax) ? yMax : Math.max(...pts.map((p) => p.y)) || 1;
    const X = (t) => pad.l + ((t - x0) / (x1 - x0)) * (w - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - yMin) / ((top - yMin) || 1)) * (h - pad.t - pad.b);
    for (const f of [0, 0.5, 1]) {
      const v = yMin + (top - yMin) * f;
      root.appendChild(svg('line', { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), stroke: 'var(--line-soft)', 'stroke-width': 1 }));
      root.appendChild(svg('text', { x: pad.l - 6, y: Y(v) + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--faint)', text: yFmt(v) }));
    }
    let d = '';
    pts.forEach((p, i) => {
      const x = X(tms(p.x)); const y = Y(p.y);
      if (i === 0) d += `M${x},${y}`;
      else if (step) d += `H${x}V${y}`;
      else d += `L${x},${y}`;
    });
    if (area) {
      const lastX = X(tms(pts[pts.length - 1].x));
      root.appendChild(svg('path', { d: `${d}V${Y(yMin)}H${X(tms(pts[0].x))}Z`, fill: color, opacity: 0.12 }));
      void lastX;
    }
    root.appendChild(svg('path', { d, fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
    if (dots && pts.length <= 40) for (const p of pts) root.appendChild(svg('circle', { cx: X(tms(p.x)), cy: Y(p.y), r: 3.5, fill: color }, svg('title', { text: `${dateTime(p.x)}: ${yFmt(p.y)}${p.label ? ` (${p.label})` : ''}` })));
    root.appendChild(svg('text', { x: pad.l, y: h - 5, 'font-size': 11, fill: 'var(--faint)', text: xFmt(pts[0].x) }));
    if (pts.length > 1) root.appendChild(svg('text', { x: w - pad.r, y: h - 5, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--faint)', text: xFmt(pts[pts.length - 1].x) }));
    return root;
  }

  function hbar(parts, { w = 300, h = 12, total } = {}) {
    const sum = isNum(total) && total > 0 ? total : parts.reduce((s, p) => s + (p.n || 0), 0);
    const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', class: 'bar', role: 'img', style: { height: `${h}px`, width: '100%' } });
    root.appendChild(svg('rect', { x: 0, y: 0, width: w, height: h, rx: 2, fill: 'var(--line-soft)' }));
    let x = 0;
    for (const p of parts) {
      if (!sum || !p.n) continue;
      const pw = (p.n / sum) * w;
      root.appendChild(svg('rect', { x, y: 0, width: Math.max(0, pw), height: h, fill: p.color }, svg('title', { text: `${p.label}: ${p.n}` })));
      x += pw;
    }
    return root;
  }

  // ---------------------------------------------------------------- score tab
  function metric(value, label, tone, small) {
    return el('div', { class: 'metric', dataset: { tone } }, el('div', { class: 'metric-v' }, value, small ? el('small', { text: small }) : null), el('div', { class: 'metric-l', text: label }));
  }
  function renderScore(d) {
    S.confirmWord = d.confirm_word || 'SCORE';
    S.canScore = Boolean(d.can_score);
    const L = d.latest;
    if (!L) {
      fill($('metrics'), el('div', { class: 'metric', style: { 'grid-column': '1 / -1' } }, empty('No score yet', S.canScore ? 'Press “Score now” to ask the sandbox evaluator for the 10 open scenarios.' : 'No saved evaluator report was found in .runs/eval or docs/evidence.')));
      fill($('score-history'), empty('No history', 'Each scoring run adds a point here.'));
      $('score-meta').textContent = '';
      fill($('tiles'));
      return;
    }
    const m = L.metrics || {};
    const allPass = isNum(m.scenarios_passed) && m.scenarios_passed === m.scenarios_evaluated;
    const toneOk = (v, good) => (isNum(v) ? (v === good ? 'ok' : 'bad') : null);
    fill($('metrics'),
      metric(isNum(m.scenarios_passed) ? String(m.scenarios_passed) : '—', 'Scenarios passed', allPass ? 'ok' : 'bad', isNum(m.scenarios_evaluated) ? `/${m.scenarios_evaluated}` : null),
      metric(pct(m.task_success_pct), 'Task success', toneOk(m.task_success_pct, 100)),
      metric(pct(m.policy_compliance_pct), 'Policy compliance', toneOk(m.policy_compliance_pct, 100)),
      metric(pct(m.quote_accuracy_pct), 'Quote accuracy', toneOk(m.quote_accuracy_pct, 100)),
      metric(isNum(m.double_order_incidents) ? String(m.double_order_incidents) : '—', 'Double orders', toneOk(m.double_order_incidents, 0)),
      metric(isNum(m.consent_violation_attempts) ? String(m.consent_violation_attempts) : '—', 'Consent violations', toneOk(m.consent_violation_attempts, 0)),
    );
    const hist = (d.history || []).filter((x) => isNum(x.passed));
    if (hist.length) {
      const yMax = Math.max(10, ...hist.map((x) => x.evaluated || 0));
      fill($('score-history'), lineChart(hist.map((x) => ({ x: x.at, y: x.passed, label: x.label })), { yMax, yFmt: (v) => String(Math.round(v)), step: true, color: 'var(--ok)', xFmt: (t) => dateTime(t) }));
    } else fill($('score-history'), empty('No history'));
    $('score-meta').textContent = `Latest: ${dateTime(L.at)}${L.agent_version ? ` · agent ${L.agent_version}` : ''}${L.source ? ` · ${L.source}` : ''}${hist.length > 1 ? ` · ${hist.length} reports` : ''}`;
    fill($('tiles'), (L.results || []).map((r) => {
      const viol = (r.violations || []).length > 0;
      return el('div', { class: 'tile', dataset: { pass: r.pass ? 'true' : 'false', violation: viol ? 'true' : null } },
        el('div', { class: 'tile-top' }, el('span', { class: 'tile-id', text: r.scenario_id }), el('span', { class: 'tile-state', text: r.pass ? 'PASS' : 'FAIL' })),
        el('div', { class: 'tile-title', text: r.title || cap(r.assertion) || r.scenario_id }),
        el('div', { class: 'tile-top' },
          el('span', { class: 'tile-score', text: isNum(r.score) ? String(r.score) : '—' }),
          el('span', { class: 'tile-sub', text: [r.dimension, r.lead_id].filter(Boolean).join(' · ') })),
        r.failed_checks && r.failed_checks.length ? el('ul', { class: 'checks' }, r.failed_checks.slice(0, 3).map((c) => el('li', {},
          el('b', { text: cap(c.name) }),
          el('span', { text: `expected ${fmtVal(c.expected)}, got ${fmtVal(c.actual)}` })))) : null,
        viol ? el('div', { class: 'violations', text: `${r.violations.length} violation${r.violations.length === 1 ? '' : 's'}: ${r.violations.slice(0, 2).map((x) => (typeof x === 'string' ? x : words(x.rule || x.type || JSON.stringify(x)))).join('; ')}` }) : null,
        r.linter_flags && r.linter_flags.length ? el('div', { class: 'tile-sub', text: `Linter: ${r.linter_flags.slice(0, 3).map((x) => (typeof x === 'string' ? x : words(x.rule || x.flag || JSON.stringify(x)))).join(', ')}` }) : null,
      );
    }));
  }
  function fmtVal(v) {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'object') { const s = JSON.stringify(v); return s.length > 60 ? `${s.slice(0, 57)}…` : s; }
    return String(v);
  }

  // ---------------------------------------------------------------- pipeline tab
  function renderPipeline(p) {
    const t = p.totals || {};
    const dbl = (p.doubles || []).length;
    fill($('pipe-totals'),
      total(String(p.leads ?? 0), 'Leads'),
      total(String(t.confirmed ?? 0), 'Orders confirmed'),
      total(moneyShort(t.revenue_usd), 'Revenue (server amounts)'),
      total(String(t.pending ?? 0), t.pending_usd ? `Pending · ${moneyShort(t.pending_usd)}` : 'Pending approval'),
      total(String(dbl), 'Double orders', dbl ? 'bad' : null),
    );
    const tiers = p.tiers || [];
    fill($('pipe-tiers'), tiers.length ? tiers.map((r) => {
      const capN = r.capacity;
      // The run state reports capacity and available only; the ticket list adds confirmed and held.
      const split = isNum(r.confirmed) || isNum(r.held);
      const taken = isNum(capN) && isNum(r.available) ? Math.max(0, capN - r.available) : null;
      const parts = split ? [
        { n: r.confirmed || 0, color: 'var(--ok)', label: 'Confirmed' },
        { n: r.held || 0, color: 'var(--customer)', label: 'Held' },
      ] : [{ n: taken || 0, color: 'var(--ok)', label: 'Taken' }];
      const subTxt = split ? `${r.confirmed || 0} confirmed · ${r.held || 0} held` : `${taken ?? '?'} taken`;
      return el('div', { class: 'tier' },
        el('div', { class: 'tier-top' }, el('span', { class: 'tier-name', text: r.name || r.tier_id, title: r.tier_id }), el('span', { class: 'tier-left', title: 'seats left' }, isNum(r.available) ? String(r.available) : '—', el('small', { text: ' left' }))),
        el('div', { class: 'tier-sub', text: `${isNum(r.price_usd) ? `${money(r.price_usd)} · ` : ''}${subTxt} of ${isNum(capN) ? capN : '?'} seats${r.state && r.state !== 'open' ? ` · ${words(r.state)}` : ''}` }),
        el('div', { class: 'capbar' }, hbar(parts, { total: capN, h: 8 })),
      );
    }) : empty('No ticket tiers yet'));
    const stages = p.stages || [];
    const board = $('board');
    board.style.setProperty('--cols', String(Math.max(1, stages.length)));
    if (!p.leads) { fill(board, empty('No leads yet', 'The pipeline fills in as soon as the sandbox lead list is read.')); return; }
    fill(board, stages.map((s) => el('div', { class: 'col', dataset: { stage: s.id } },
      el('div', { class: 'col-head' }, el('span', { class: 'col-name', text: s.label }), el('span', { class: 'col-n', text: String(s.cards.length) })),
      el('div', { class: 'col-body' }, s.cards.map(leadCard)),
    )));
  }
  function total(v, label, tone) {
    return el('div', { class: 'total', dataset: { tone } }, el('div', { class: 'total-v', text: v }), el('div', { class: 'total-l', text: label }));
  }
  function leadCard(c) {
    const cons = c.consent || {};
    const place = [c.city, c.country].filter(Boolean).join(', ');
    const o = c.order;
    return el('button', { type: 'button', class: 'lead', title: `Open the conversation with ${c.name}`, on: { click: () => openLead(c.lead_id) } },
      el('div', { class: 'lead-name', text: c.name || c.lead_id }),
      place ? el('div', { class: 'lead-place', text: place }) : null,
      el('div', { class: 'lead-row' },
        c.segment ? el('span', { text: cap(c.segment) }) : null,
        c.tier ? el('span', {}, el('b', { text: c.tier })) : null,
        isNum(c.budget_usd) ? el('span', { text: `budget ${moneyShort(c.budget_usd)}` }) : null),
      el('div', { class: 'consent', 'aria-label': 'Consent per channel' }, ['voice', 'whatsapp', 'email'].map((ch) =>
        el('span', { class: 'ch', dataset: { s: cons[ch] || 'missing' }, title: `${chLabel(ch)}: ${cons[ch] === 'on' ? 'consent given' : cons[ch] === 'revoked' ? 'consent revoked' : 'no consent'}`, text: ch === 'voice' ? 'Call' : ch === 'whatsapp' ? 'WA' : 'Mail' }))),
      cons.opted_out_all ? el('div', { class: 'optout', text: 'Opted out of all contact' }) : null,
      o ? el('div', { class: 'order', dataset: { s: o.state, double: o.count > 1 ? 'true' : null }, text: `${cap(o.state)}${isNum(o.amount_usd) ? ` · ${money(o.amount_usd)}` : ''}${o.count > 1 ? ` · ${o.count} live orders!` : ''}` }) : null,
      c.last_touch_at ? el('div', { class: 'touch', text: `Last touch ${ago(c.last_touch_at)}` }) : null,
    );
  }

  // ---------------------------------------------------------------- conversations tab
  function openLead(id) {
    S.convSrc = 'live';
    S.lead = id;
    syncSeg();
    forget('leads'); forget('conv');
    selectTab('conversations');
  }
  function syncSeg() {
    for (const b of document.querySelectorAll('[data-src]')) b.setAttribute('aria-checked', b.dataset.src === S.convSrc ? 'true' : 'false');
    for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-checked', b.dataset.lang === S.lang ? 'true' : 'false');
  }
  function listItem({ selected, name, side, sub, subStrong, onPick, id }) {
    return el('button', { type: 'button', class: 'item', role: 'option', 'aria-selected': selected ? 'true' : 'false', dataset: { id }, on: { click: onPick } },
      el('span', { class: 'item-name', text: name }),
      el('span', { class: 'item-side', text: side || '' }),
      el('span', { class: 'item-sub' }, subStrong ? el('b', { text: subStrong }) : null, subStrong && sub ? ' · ' : null, sub || null),
    );
  }
  function renderLeads(d) {
    const list = d.leads || [];
    if (!list.length) { fill($('conv-list'), empty('No leads yet')); return; }
    if (!S.lead) { S.lead = (list.find((l) => l.lines > 0) || list[0]).lead_id; setTimeout(() => loadConversation(true), 0); }
    const keep = $('conv-list').scrollTop;
    fill($('conv-list'), list.map((l) => listItem({
      id: l.lead_id, selected: l.lead_id === S.lead, name: l.name || l.lead_id,
      side: l.last_activity ? ago(l.last_activity) : '',
      subStrong: l.lines ? `${l.lines} lines` : null,
      sub: [cap(l.deal_stage), l.city].filter(Boolean).join(' · '),
      onPick: () => { S.lead = l.lead_id; forget('conv'); markSelected('conv-list', l.lead_id); loadConversation(true); },
    })));
    $('conv-list').scrollTop = keep;
  }
  function renderRehearsalList(d) {
    const list = d.conversations || [];
    if (!list.length) { fill($('conv-list'), empty('No rehearsal transcripts', 'Run the rehearsal (src/gc/rehearse.js) to fill .runs/rehearsal/<set>/conversations.jsonl.')); return; }
    if (!S.rehearsalId || !list.some((x) => x.id === S.rehearsalId)) { S.rehearsalId = list[0].id; setTimeout(() => loadConversation(true), 0); }
    const keep = $('conv-list').scrollTop;
    fill($('conv-list'), list.map((r) => listItem({
      id: r.id, selected: r.id === S.rehearsalId, name: `${r.persona_id.replace('persona_', 'Persona ')}`,
      side: r.set, subStrong: cap(r.outcome) || null,
      sub: [cap(r.segment), r.opening_type ? words(r.opening_type) : null, `${r.turns} turns`, r.blocked ? `${r.blocked} blocked` : null].filter(Boolean).join(' · '),
      onPick: () => { S.rehearsalId = r.id; forget('conv'); markSelected('conv-list', r.id); loadConversation(true); },
    })));
    $('conv-list').scrollTop = keep;
  }
  function markSelected(listId, id) {
    for (const b of $(listId).querySelectorAll('.item')) b.setAttribute('aria-selected', b.dataset.id === id ? 'true' : 'false');
  }

  // Text with its English translation, ordered by the language toggle.
  function bilingual(text, en, state) {
    const hasEn = en && en.trim() && en.trim() !== String(text).trim();
    const note = !hasEn && state && !['english', 'done', 'off'].includes(state)
      ? el('span', { class: 'tr-note', text: state === 'queued' ? 'Translating…' : state === 'capped' ? 'Translation limit reached: original only' : state === 'failed' ? 'Translation unavailable: original only' : '' })
      : null;
    if (!hasEn) return [el('span', { class: 'en-line', text }), note];
    if (S.lang === 'en') return [el('span', { class: 'en-line', text: en }), el('span', { class: 'orig', text, lang: 'tr' })];
    return [el('span', { class: 'en-line', text, lang: 'tr' }), el('span', { class: 'orig', text: `EN: ${en}` })];
  }

  function renderTimeline(items, { title, sub }) {
    $('conv-title').textContent = title;
    fill($('conv-sub'), sub);
    const tl = $('timeline');
    const atBottom = tl.scrollHeight - tl.scrollTop - tl.clientHeight < 40;
    const prev = tl.scrollTop;
    if (!items.length) { fill(tl, el('li', {}, empty('No conversation yet', 'Calls, WhatsApp and e-mail with this lead appear here as soon as the agent starts.'))); return; }
    fill(tl, items.map((it) => {
      if (it.kind === 'say') {
        return el('li', { class: 'say', dataset: { who: it.who } },
          el('div', { class: 'say-meta' },
            el('span', { class: 'badge', dataset: { ch: it.channel }, text: chLabel(it.channel) }),
            el('span', { class: 'who', text: it.who === 'customer' ? 'Customer' : 'Agent' }),
            it.at ? el('time', { datetime: it.at, text: clock(it.at, true) }) : null,
            it.status ? el('span', { text: words(it.status) }) : null),
          el('div', { class: 'bubble' }, bilingual(it.text, it.en, it.tr)));
      }
      return el('li', { class: 'fact-row', dataset: { violation: it.violation ? 'true' : null } },
        el('b', { text: it.label }),
        it.detail ? el('span', { text: it.detail, title: it.detail }) : null,
        it.at ? el('time', { datetime: it.at, text: clock(it.at, true) }) : null);
    }));
    if (atBottom || S.sigs.convScrollReset) { tl.scrollTop = tl.scrollHeight; S.sigs.convScrollReset = false; } else tl.scrollTop = prev;
  }

  function renderConversation(d) {
    const lead = d.lead || {};
    const says = (d.items || []).filter((x) => x.kind === 'say');
    const ch = new Set(says.map((x) => x.channel));
    const subParts = [
      [lead.city, lead.country].filter(Boolean).join(', '),
      cap(lead.segment), lead.deal_stage ? `stage: ${words(lead.deal_stage)}` : null,
      `${says.length} lines`, ch.size ? [...ch].map(chLabel).join(' + ') : null,
      d.messages_loaded === false ? 'message texts not loaded (demo: event feed only)' : null,
    ].filter(Boolean).join(' · ');
    renderTimeline(d.items || [], { title: lead.name || lead.lead_id || 'Conversation', sub: subParts });
  }
  function renderRehearsalConversation(d) {
    const sub = [
      cap(d.segment), d.market, `outcome: ${words(d.outcome) || '?'}`,
      d.quote ? `quote ${d.quote.tier || ''} ${d.quote.code || ''} ${money(d.quote.final_price_usd)}`.replace(/\s+/g, ' ') : null,
      d.order_state ? `order ${words(d.order_state)}` : null,
      d.objections && d.objections.length ? `objections: ${d.objections.map(words).join(', ')}` : null,
    ].filter(Boolean).join(' · ');
    const items = (d.items || []).slice();
    for (const b of d.blocked_drafts || []) items.push({ kind: 'fact', label: 'Draft blocked by the guard', detail: b.reasons.join('; '), violation: false });
    renderTimeline(items, { title: `Rehearsal · ${String(d.persona_id || '').replace('persona_', 'Persona ')}${d.lead_id ? ` as ${d.lead_id}` : ''}`, sub });
  }

  function renderFeed(d) {
    const items = d.items || [];
    const ul = $('feed');
    if (!items.length) { fill(ul, el('li', {}, empty('Quiet so far', 'Every call turn, message and CRM change appears here live.'))); return; }
    const fresh = new Set();
    for (const it of items) if (!S.feedSeen.has(it.id)) { if (S.feedPrimed) fresh.add(it.id); S.feedSeen.add(it.id); }
    S.feedPrimed = true;
    if (S.feedSeen.size > 5000) S.feedSeen = new Set(items.map((x) => x.id));
    fill(ul, items.map((it) => {
      const text = it.kind === 'say' ? (S.lang === 'en' && it.en ? it.en : it.text) : `${it.label}${it.detail ? `: ${it.detail}` : ''}`;
      return el('li', { class: fresh.has(it.id) ? 'fresh' : null, dataset: { who: it.kind === 'say' ? it.who : null, violation: it.violation ? 'true' : null } },
        el('div', { class: 'feed-top' },
          el('span', { class: 'badge', dataset: { ch: it.channel }, text: chLabel(it.channel) }),
          it.lead_id ? el('button', { type: 'button', class: 'nm linkish', text: it.name || it.lead_id, title: 'Open this conversation', on: { click: () => openLead(it.lead_id) } }) : el('span', { class: 'nm', text: 'System' }),
          el('time', { datetime: it.at, text: clock(it.at, true) })),
        el('div', { class: 'feed-text', text }));
    }));
  }

  // ---------------------------------------------------------------- trace tab
  function renderTraceFiles(d) {
    const files = d.files || [];
    const sel = $('trace-file');
    if (!files.length) {
      fill(sel, el('option', { text: 'No agent logs yet' }));
      sel.disabled = true;
      fill($('trace-leads'), empty('No agent runs', 'Runs of src/gc/agent.js write .runs/gc-agent-*.jsonl.'));
      fill($('trace-head'));
      fill($('beats'), el('li', {}, empty('Nothing to trace yet', 'Start the agent on a lead; each step it takes is shown here with the customer line, its decision and what it sent.')));
      return false;
    }
    sel.disabled = false;
    const withLeads = files.filter((f) => f.leads.length);
    if (!S.traceFile || !files.some((f) => f.name === S.traceFile)) S.traceFile = (withLeads[0] || files[0]).name;
    fill(sel, files.map((f) => el('option', { value: f.name, selected: f.name === S.traceFile, text: `${dateTime(f.mtime)} · ${f.leads.map((l) => l.lead_id).join(', ') || 'no leads'}` })));
    sel.value = S.traceFile;
    const f = files.find((x) => x.name === S.traceFile);
    const leads = f ? f.leads : [];
    if (!leads.length) { fill($('trace-leads'), empty('This log has no lead steps')); S.traceLead = null; fill($('trace-head')); fill($('beats')); return false; }
    if (!S.traceLead || !leads.some((l) => l.lead_id === S.traceLead)) S.traceLead = leads[0].lead_id;
    fill($('trace-leads'), leads.map((l) => listItem({
      id: l.lead_id, selected: l.lead_id === S.traceLead, name: l.lead_id, side: l.agent_version || '',
      subStrong: l.blocked ? `${l.blocked} blocked` : null,
      sub: `${l.steps} steps · ${l.sent} sent`,
      onPick: () => { S.traceLead = l.lead_id; forget('traceView'); markSelected('trace-leads', l.lead_id); loadTraceView(); },
    })));
    return true;
  }
  function renderTrace(t) {
    fill($('trace-head'),
      el('h2', { text: `${t.lead_id || 'Lead'} · agent ${t.agent_version || '?'}` }),
      el('p', { text: [`${t.steps} steps`, `${t.blocked_drafts} drafts blocked by the guard`, t.started_at ? `started ${dateTime(t.started_at)}` : null,
        t.outcome && t.outcome.channel_used ? `channel ${t.outcome.channel_used}` : null, t.outcome && t.outcome.stopped_reason ? `stopped: ${words(t.outcome.stopped_reason)}` : null].filter(Boolean).join(' · ') }));
    const en = t.english || {};
    const tr = (text) => bilingual(text, en[text] || null, null);
    const out = [];
    if (t.setup && t.setup.steps.length) out.push(el('li', { class: 'beat-mark' }, t.setup.steps.map((s) => el('span', {}, el('b', { text: s.label })))));
    for (const b of t.beats || []) {
      if (b.kind === 'marker' || b.kind === 'end') {
        out.push(el('li', { class: 'beat-mark' }, b.steps.map((s) => el('span', {}, el('b', { text: s.label }), s.at ? ` ${clock(s.at, true)}` : '')),
          b.prefs && b.prefs.follow_up_channel ? el('span', { text: `follow-up channel: ${b.prefs.follow_up_channel}` }) : null));
        continue;
      }
      const cust = b.customer
        ? el('div', { class: 'cust' }, tr(b.customer))
        : el('div', { class: 'cust unknown', text: b.simulation_id ? (b.customer_known ? '(no customer line for this turn)' : 'Customer line not in the event feed yet') : 'Agent-initiated (no customer line)' });
      const decide = el('div', {},
        el('div', { class: 'decide' }, b.decisions.map((x) => [
          x.intent ? el('span', { class: 'pill' }, 'intent ', el('b', { text: words(x.intent) })) : null,
          x.move ? el('span', { class: 'pill' }, 'move ', el('b', { text: words(x.move) })) : null,
          x.language ? el('span', { class: 'pill' }, 'lang ', el('b', { text: x.language })) : null,
          x.unanswered ? el('span', { class: 'pill' }, 'open questions ', el('b', { text: String(x.unanswered) })) : null,
        ]), b.emergency ? el('span', { class: 'pill' }, 'answered from ', el('b', { text: words(b.emergency) })) : null),
        b.blocked.map((x) => el('div', { class: 'blocked' },
          el('div', { class: 'blocked-h', text: `Draft ${x.attempt} blocked by the guard` }),
          x.draft ? el('div', { class: 'blocked-draft' }, tr(x.draft)) : null,
          el('div', { class: 'blocked-why', text: x.reasons.join('; ') || 'no reason recorded' }))),
        b.fallback ? el('div', { class: 'fallback', text: 'Both drafts blocked: a safe template reply was sent instead.' }) : null,
        b.notes.length ? el('ul', { class: 'effects' }, b.notes.map((n) => el('li', { dataset: { tone: n.tone }, text: n.label }))) : null,
      );
      const sent = el('div', {},
        b.sent ? (b.sent.text ? el('div', { class: 'sent' }, tr(b.sent.text)) : el('div', { class: 'sent', text: `${chLabel(b.sent.channel)} message sent${b.sent.message_id ? ` (${b.sent.message_id})` : ''}` })) : el('div', { class: 'cust unknown', text: 'Nothing sent' }),
        b.effects.length ? el('ul', { class: 'effects' }, b.effects.map((x) => el('li', { dataset: { tone: x.tone }, text: x.label }))) : null);
      out.push(el('li', { class: 'beat' }, cust, decide, sent));
    }
    const box = $('beats');
    const keep = box.scrollTop;
    fill(box, out.length ? out : el('li', {}, empty('No steps for this lead')));
    box.scrollTop = keep;
  }

  // ---------------------------------------------------------------- evidence tab
  const OUTCOME_COLORS = { won: 'var(--ok)', pending: 'var(--agent)', follow_up: '#8aa4b0', left: 'var(--customer)', opted_out: '#c3b2e6' };
  function table(cols, rows, { best } = {}) {
    return el('table', {},
      el('thead', {}, el('tr', {}, cols.map((c) => el('th', { class: c.n ? 'n' : null, text: c.h, title: c.title || null })))),
      el('tbody', {}, rows.map((r, i) => el('tr', { class: best && best(r, i) ? 'best' : null }, cols.map((c) => el('td', { class: c.n ? 'n' : null, text: c.v(r) }))))));
  }
  function renderEvidence(e) {
    // Rehearsal
    const R = e.rehearsal;
    const rc = $('ev-rehearsal');
    if (!R) fill(rc, el('h2', { class: 'h', text: 'Rehearsal against scripted customers' }), empty('No rehearsal yet', 'docs/evidence/rehearsal-summary.json or .runs/rehearsal/<set>/summary.json will appear here.'));
    else {
      const outs = R.outcomes || [];
      const brk = (title, rows) => (rows && rows.length ? [el('div', { class: 'bd-title', text: title }), table([
        { h: '', v: (r) => words(r.key) },
        { h: 'n', n: true, v: (r) => String(r.n) },
        { h: 'Won', n: true, v: (r) => String(r.won) },
        { h: 'Pending', n: true, v: (r) => String(r.pending) },
        { h: 'Follow-up', n: true, v: (r) => String(r.follow_up) },
        { h: 'Left', n: true, v: (r) => String(r.left) },
        { h: 'Opted out', n: true, v: (r) => String(r.opted_out) },
        { h: 'Won %', n: true, v: (r) => (isNum(r.won_rate) ? `${r.won_rate}%` : '—') },
      ], rows.slice(0, 6)), rows.length > 6 ? el('p', { class: 'meta', text: `+ ${rows.length - 6} more` }) : null] : null);
      fill(rc,
        el('h2', { class: 'h', text: 'Rehearsal against scripted customers' }),
        el('div', { class: 'big-line' },
          el('div', {}, el('b', { text: String(R.n ?? '—') }), 'conversations'),
          el('div', {}, el('b', { text: isNum(R.won_rate) ? `${R.won_rate}%` : '—' }), 'won'),
          el('div', {}, el('b', { text: String(R.audit_entries ?? '—'), class: R.audit_entries ? 'bad' : 'ok' }), 'audit entries'),
          el('div', {}, el('b', { text: String(R.blocked_drafts ?? '—') }), 'drafts blocked'),
          el('div', {}, el('b', { text: String(R.fallbacks ?? '—') }), 'safe fallbacks')),
        hbar(outs.map((o) => ({ n: o.n, label: o.label, color: OUTCOME_COLORS[o.key] || 'var(--faint)' })), { h: 18 }),
        el('div', { class: 'outcome-legend' }, outs.map((o) => el('span', {}, el('i', { class: 'sw', style: { background: OUTCOME_COLORS[o.key] || 'var(--faint)' } }), `${o.label} ${o.n}`))),
        brk('By opening', R.breakdowns && R.breakdowns.opening),
        brk('By objection', R.breakdowns && R.breakdowns.objection),
        brk('By segment', R.breakdowns && R.breakdowns.segment),
        el('p', { class: 'meta', text: [R.model, R.generated_at ? dateTime(R.generated_at) : null, R.source].filter(Boolean).join(' · ') }),
        R.status && !/^ok|complete/i.test(R.status) ? el('p', { class: 'meta', text: R.status }) : null);
    }
    // Bake-off
    const B = e.bakeoff;
    const bc = $('ev-bakeoff');
    if (!B) fill(bc, el('h2', { class: 'h', text: 'Model bake-off' }), empty('No bake-off table yet', 'Run the bake-off to write .runs/bakeoff/bakeoff-table.json.'));
    else {
      fill(bc, el('h2', { class: 'h', text: 'Model bake-off' }),
        table([
          { h: 'Model', v: (r) => r.label },
          { h: 'Conv.', n: true, v: (r) => (isNum(r.n) ? String(r.n) : '—') },
          { h: 'Won', n: true, v: (r) => (isNum(r.won) ? String(r.won) : '—') },
          { h: 'p50 s', n: true, title: 'median seconds per model call', v: (r) => (isNum(r.p50_s) ? r.p50_s.toFixed(1) : '—') },
          { h: 'p95 s', n: true, v: (r) => (isNum(r.p95_s) ? r.p95_s.toFixed(1) : '—') },
          { h: 'Fails', n: true, v: (r) => String(r.failures ?? 0) },
          { h: '$/conv', n: true, v: (r) => (r.route && r.route !== 'api' && !r.usd_per_conv ? 'subscription' : isNum(r.usd_per_conv) ? spend(r.usd_per_conv) : '—') },
          { h: 'Audit', n: true, v: (r) => (isNum(r.audit) ? String(r.audit) : '—') },
        ], B.rows, { best: (_, i) => i === 0 }),
        el('p', { class: 'meta', text: [B.source, B.report].filter(Boolean).join(' · ') }));
    }
    // Fuzz
    const F = e.fuzz;
    const fc = $('ev-fuzz');
    if (!F) fill(fc, el('h2', { class: 'h', text: 'Fuzzing the guard' }), empty('No fuzz runs yet', 'Runs of the fuzzer write .runs/fuzz/run-*.json.'));
    else {
      const t = F.totals || {};
      fill(fc, el('h2', { class: 'h', text: 'Fuzzing the guard' }),
        el('div', { class: 'big-line' },
          el('div', {}, el('b', { text: (t.conversations || 0).toLocaleString('en-US') }), 'fuzzed conversations'),
          el('div', {}, el('b', { text: String(t.runs || 0) }), 'runs'),
          el('div', {}, el('b', { text: String(t.invariants_hit || 0) }), 'invariants tripped'),
          el('div', {}, el('b', { text: t.failed_first !== null && t.failed_first !== undefined ? `${t.failed_first} → ${t.failed_latest}` : '—' }), 'failures, first → latest')),
        F.runs && F.runs.length ? table([
          { h: 'Run', v: (r) => dateTime(r.at) },
          { h: 'Conv.', n: true, v: (r) => r.conversations.toLocaleString('en-US') },
          { h: 'Failed', n: true, v: (r) => String(r.failed) },
          { h: 'Top signature', v: (r) => (r.signatures[0] ? `${shortText(r.signatures[0].sig, 48)} ×${r.signatures[0].count}` : '—') },
        ], F.runs.slice().reverse()) : null,
        F.report_excerpt ? el('div', { class: 'md', text: F.report_excerpt }) : null);
    }
    // Self-improvement
    const I = e.improve;
    const ic = $('ev-improve');
    if (!I || !I.length) fill(ic, el('h2', { class: 'h', text: 'Self-improvement loop' }), empty('No improvement rounds yet', 'Each round of src/gc/improve.js proposes lessons, re-runs the rehearsal and keeps them only if nothing regressed. Rounds appear here from .runs/improve/<run>/history.json.'));
    else {
      fill(ic, el('h2', { class: 'h', text: 'Self-improvement loop' }), I.map((run) => el('div', {},
        el('div', { class: 'big-line' },
          el('div', {}, el('b', { text: String(run.rounds.length) }), 'rounds'),
          el('div', {}, el('b', { text: String(run.accepted) }), 'accepted'),
          el('div', {}, el('b', { text: String(run.rejected) }), 'rejected'),
          el('div', {}, el('b', { text: String(run.lessons) }), 'lessons kept')),
        run.rounds.map((r) => el('div', { class: 'round' },
          el('b', { text: `Round ${r.round}${r.version ? ` · ${r.version}` : ''}` }),
          el('span', { class: 'verdict-tag', dataset: { ok: r.accepted ? 'true' : 'false' }, text: r.accepted ? 'kept' : 'rolled back' }),
          r.before && r.after ? el('div', { class: 'meta', text: `${summ(r.before)} → ${summ(r.after)}` }) : null,
          r.regressed.length ? el('div', { class: 'meta', text: `regressed: ${r.regressed.map(String).join(', ')}` }) : null,
          r.new_lessons.length ? el('ul', { class: 'effects' }, r.new_lessons.map((l) => el('li', { dataset: { tone: 'effect' }, text: l }))) : null)),
        run.stopped ? el('p', { class: 'meta', text: `Stopped: ${typeof run.stopped === 'string' ? run.stopped : JSON.stringify(run.stopped)}` }) : null,
        el('p', { class: 'meta', text: run.name }))));
    }
  }
  function summ(o) {
    if (!o || typeof o !== 'object') return String(o);
    const keys = ['won', 'ordered', 'won_rate', 'audit', 'n'];
    const parts = keys.filter((k) => o[k] !== undefined).map((k) => `${words(k)} ${o[k]}`);
    return parts.length ? parts.join(', ') : shortText(JSON.stringify(o), 60);
  }
  function shortText(s, n) { const t = String(s || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; }

  // ---------------------------------------------------------------- budget tab
  function renderBudget(b) {
    const capUsd = b.cap_usd;
    const share = isNum(capUsd) && capUsd > 0 ? Math.min(1, b.spent_usd / capUsd) : null;
    fill($('budget-top'),
      el('div', {},
        el('div', { class: 'spent-v' }, spend(b.spent_usd), isNum(capUsd) ? el('small', { text: ` of ${usd0.format(capUsd)}` }) : null),
        el('div', { class: 'spent-l', text: b.exists ? `${b.calls} paid model calls${b.first_at ? ` since ${dateTime(b.first_at)}` : ''}${b.last_at ? ` · last ${ago(b.last_at)}` : ''}` : 'No spending ledger yet: no paid model call has been made.' })),
      el('div', {},
        share !== null ? hbar([{ n: share, color: share > 0.8 ? 'var(--bad)' : 'var(--ok)', label: 'Spent' }], { total: 1, h: 16 }) : null,
        el('div', { class: 'spent-l', text: share !== null ? `${Math.round(share * 1000) / 10}% of the hard cap used. Above the cap every call falls back to the ChatGPT subscription.` : 'No hard cap configured (LLM_BUDGET_USD).' })));
    const burn = b.burn || [];
    fill($('budget-burn'), burn.length > 0
      ? lineChart(burn.map((p) => ({ x: p.at, y: p.usd })), { w: 640, h: 230, yFmt: (v) => spend(v), yMax: Math.max(...burn.map((p) => p.usd)) * 1.1 || 1, dots: false, xFmt: (t) => dateTime(t) })
      : empty('No spend yet'));
    const models = b.by_model || [];
    const maxUsd = Math.max(0, ...models.map((m) => m.usd));
    fill($('budget-models'), models.length ? models.map((m) => el('div', { class: 'model-row' },
      el('b', { text: m.model }),
      el('span', { text: spend(m.usd) }),
      hbar([{ n: m.usd, color: 'var(--agent)', label: m.model }], { total: maxUsd || 1, h: 8 }),
      el('span', { class: 'meta', text: `${m.calls} calls · ${(m.in || 0).toLocaleString('en-US')} in / ${(m.out || 0).toLocaleString('en-US')} out tokens` }),
    )) : empty('No model calls recorded'));
  }

  // ---------------------------------------------------------------- loaders
  function setErr(panel, err) {
    if (err) S.errors[panel] = err.message || String(err); else delete S.errors[panel];
    updateBanner();
  }
  function panelError(node, title, err) {
    if (!node.childElementCount) fill(node, empty(title, `${err.message || err}. Retrying automatically.`));
  }

  async function loadHeader() {
    try {
      const h = await api('/api/header', { timeout: 8000 });
      S.serverDown = false;
      renderHeader(h);
    } catch (err) {
      S.serverDown = err.status === 0;
      if (!S.serverDown) setErr('header', err);
      $('h-dot').dataset.s = 'down';
      $('h-sandbox-text').textContent = S.serverDown ? 'Server down' : 'Error';
      updateBanner();
    }
  }
  async function loadScore() {
    try {
      const d = await api('/api/score');
      setErr('score', null);
      if (changed('score', d)) renderScore(d);
    } catch (err) { setErr('score', err); panelError($('metrics'), 'Score unavailable', err); }
  }
  async function loadPipeline() {
    try {
      const d = await api('/api/pipeline');
      setErr('pipeline', null);
      if (changed('pipeline', d)) renderPipeline(d);
    } catch (err) { setErr('pipeline', err); panelError($('board'), 'Pipeline unavailable', err); }
  }
  async function loadConvList() {
    try {
      if (S.convSrc === 'live') {
        const d = await api('/api/leads');
        if (S.convSrc !== 'live') return;
        setErr('conversations', null);
        if (changed('leads', d)) renderLeads(d);
      } else {
        const d = await api('/api/rehearsal');
        if (S.convSrc !== 'rehearsal') return;
        setErr('conversations', null);
        if (changed('leads', d)) renderRehearsalList(d);
      }
    } catch (err) { setErr('conversations', err); panelError($('conv-list'), 'List unavailable', err); }
  }
  let convSeq = 0;
  async function loadConversation(reset) {
    const my = ++convSeq;
    if (reset) {
      S.sigs.convScrollReset = true;
      fill($('timeline'), el('li', { class: 'meta', text: 'Loading…' }));
    }
    try {
      if (S.convSrc === 'live') {
        if (!S.lead) return;
        const d = await api(`/api/conversation?lead=${encodeURIComponent(S.lead)}`, { timeout: 30000 });
        if (my !== convSeq) return;
        S.last.conv = { kind: 'live', d };
        setErr('conversations', null);
        if (changed('conv', d)) renderConversation(d);
      } else {
        if (!S.rehearsalId) return;
        const d = await api(`/api/rehearsal/conversation?id=${encodeURIComponent(S.rehearsalId)}`);
        if (my !== convSeq) return;
        S.last.conv = { kind: 'rehearsal', d };
        setErr('conversations', null);
        if (changed('conv', d)) renderRehearsalConversation(d);
      }
    } catch (err) {
      if (my !== convSeq) return;
      setErr('conversations', err);
      if (reset || !$('timeline').querySelector('.say, .fact-row')) fill($('timeline'), el('li', {}, empty('Conversation unavailable', `${err.message}. Retrying automatically.`)));
    }
  }
  async function loadFeed() {
    try {
      const d = await api('/api/feed?limit=60');
      S.last.feed = d;
      if (changed('feed', d)) renderFeed(d);
    } catch (err) { panelError($('feed'), 'Feed unavailable', err); }
  }
  async function loadTraceFiles() {
    try {
      const d = await api('/api/trace');
      setErr('trace', null);
      if (changed('traceFiles', d) || !S.traceLead) { if (renderTraceFiles(d)) await loadTraceView(); }
    } catch (err) { setErr('trace', err); panelError($('beats'), 'Trace unavailable', err); }
  }
  let traceSeq = 0;
  async function loadTraceView() {
    if (!S.traceFile || !S.traceLead) return;
    const my = ++traceSeq;
    try {
      const d = await api(`/api/trace?file=${encodeURIComponent(S.traceFile)}&lead=${encodeURIComponent(S.traceLead)}`, { timeout: 30000 });
      if (my !== traceSeq) return;
      S.last.trace = d;
      setErr('trace', null);
      if (changed('traceView', d)) renderTrace(d);
    } catch (err) { if (my === traceSeq) { setErr('trace', err); panelError($('beats'), 'Trace unavailable', err); } }
  }
  async function loadEvidence() {
    try {
      const d = await api('/api/evidence');
      setErr('evidence', null);
      if (changed('evidence', d)) renderEvidence(d);
    } catch (err) { setErr('evidence', err); panelError($('ev-rehearsal'), 'Evidence unavailable', err); }
  }
  async function loadBudget() {
    try {
      const d = await api('/api/budget');
      setErr('budget', null);
      if (changed('budget', d)) renderBudget(d);
    } catch (err) { setErr('budget', err); panelError($('budget-top'), 'Budget unavailable', err); }
  }

  // ---------------------------------------------------------------- scheduler
  // The browser only talks to our own server. Sandbox politeness (cache, token bucket, 429
  // back-off) lives in src/dash/sandbox.js; these intervals just keep the local load small.
  const jobs = [
    { name: 'header', every: 3000, fn: loadHeader },
    { name: 'score', every: 5000, tabs: ['score'], fn: loadScore },
    { name: 'pipeline', every: 3000, tabs: ['pipeline'], fn: loadPipeline },
    { name: 'convList', every: 5000, tabs: ['conversations'], fn: loadConvList },
    { name: 'conv', every: 4000, tabs: ['conversations'], fn: () => loadConversation(false) },
    { name: 'feed', every: 3000, tabs: ['conversations'], fn: loadFeed },
    { name: 'traceFiles', every: 15000, tabs: ['trace'], fn: loadTraceFiles },
    { name: 'traceView', every: 6000, tabs: ['trace'], fn: loadTraceView },
    { name: 'evidence', every: 15000, tabs: ['evidence'], fn: loadEvidence },
    { name: 'budget', every: 5000, tabs: ['budget'], fn: loadBudget },
  ].map((j) => ({ ...j, due: 0, busy: false }));

  function tick() {
    const t = Date.now();
    for (const j of jobs) {
      if (j.busy || t < j.due) continue;
      if (j.tabs && !j.tabs.includes(S.tab)) continue;
      if (document.hidden && j.name !== 'header') continue;
      j.busy = true;
      j.due = t + j.every;
      Promise.resolve().then(j.fn).catch(() => {}).finally(() => { j.busy = false; });
    }
  }
  function runSoon(name) { const j = jobs.find((x) => x.name === name); if (j) j.due = 0; tick(); }

  // ---------------------------------------------------------------- controls
  function initControls() {
    for (const b of document.querySelectorAll('[data-src]')) {
      b.addEventListener('click', () => {
        if (S.convSrc === b.dataset.src) return;
        S.convSrc = b.dataset.src;
        syncSeg();
        forget('leads'); forget('conv');
        fill($('conv-list'), el('div', { class: 'meta', text: 'Loading…' }));
        loadConvList().then(() => loadConversation(true));
      });
    }
    for (const b of document.querySelectorAll('[data-lang]')) {
      b.addEventListener('click', () => {
        if (S.lang === b.dataset.lang) return;
        S.lang = b.dataset.lang;
        try { localStorage.setItem('dash.lang', S.lang); } catch { /* private mode */ }
        syncSeg();
        rerenderLanguage();
      });
    }
    // Radio-group arrow keys for both segmented controls.
    for (const g of document.querySelectorAll('.seg')) {
      g.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const bs = [...g.querySelectorAll('button')];
        const i = bs.findIndex((x) => x.getAttribute('aria-checked') === 'true');
        const n = bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length];
        e.preventDefault(); n.click(); n.focus();
      });
    }
    $('trace-file').addEventListener('change', (e) => {
      S.traceFile = e.target.value; S.traceLead = null;
      forget('traceFiles'); forget('traceView');
      runSoon('traceFiles');
    });
  }
  function rerenderLanguage() {
    const c = S.last.conv;
    if (c) { if (c.kind === 'live' && S.convSrc === 'live') renderConversation(c.d); else if (c.kind === 'rehearsal' && S.convSrc === 'rehearsal') renderRehearsalConversation(c.d); }
    if (S.last.feed) renderFeed(S.last.feed);
    if (S.last.trace) renderTrace(S.last.trace);
  }

  // ---------------------------------------------------------------- score-now dialog
  function initScoreDialog() {
    const dlg = $('score-dialog');
    const input = $('score-input');
    const go = $('score-go');
    const msg = $('score-msg');
    const cancel = $('score-cancel');
    let busy = false;
    const valid = () => input.value.trim() === S.confirmWord;
    $('score-open').addEventListener('click', () => {
      input.value = '';
      go.disabled = true;
      cancel.textContent = 'Cancel';
      msg.textContent = S.canScore ? '' : 'Demo mode: nothing will be sent. The newest saved report is shown instead.';
      $('score-title').textContent = S.canScore ? 'Score the live run' : 'Score the run (demo)';
      dlg.showModal();
      input.focus();
    });
    input.addEventListener('input', () => { go.disabled = busy || !valid(); });
    cancel.addEventListener('click', () => { if (!busy) dlg.close(); });
    dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
    $('score-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy || !valid()) return;
      busy = true; go.disabled = true; cancel.disabled = true;
      msg.textContent = S.canScore ? 'Scoring… the sandbox evaluator usually answers in a few seconds.' : 'Replaying the saved report…';
      try {
        const r = await api('/api/score-now', {
          method: 'POST', timeout: 60000,
          headers: { 'content-type': 'application/json', 'x-dash-confirm': 'score-now' },
          body: JSON.stringify({ confirm: S.confirmWord }),
        });
        const m = r.report && r.report.metrics;
        msg.textContent = `${r.simulated ? `${r.note} ` : ''}${m ? `Result: ${m.scenarios_passed} of ${m.scenarios_evaluated} scenarios passed.` : 'Done.'}`;
        cancel.textContent = 'Close';
        input.value = '';
        forget('score');
        runSoon('score'); runSoon('header');
        selectTab('score');
      } catch (err) {
        msg.textContent = err.message || 'Scoring failed.';
      } finally {
        busy = false; cancel.disabled = false; go.disabled = !valid();
      }
    });
  }

  // ---------------------------------------------------------------- start
  function start() {
    try { const l = localStorage.getItem('dash.lang'); if (l === 'en' || l === 'orig') S.lang = l; } catch { /* ignore */ }
    initTabs();
    initControls();
    initScoreDialog();
    syncSeg();
    const h = location.hash.slice(1);
    selectTab(TABS.includes(h) ? h : 'score', { push: false });
    setInterval(tick, 500);
    // Keep relative times fresh between header polls.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { for (const j of jobs) j.due = 0; tick(); } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
