// Automated design QA over every screen × state × viewport.
//   node tools/qa.mjs [--only lead,foresight] [--sizes 1440x900,1280x800] [--frames 0.5,1] [--fps] [--axe]
// Checks at each frame: overlapping text, text outside its screen, grids with implicit columns or crushed cards, unintended ellipsis,
// console / page errors. --fps plays each state in real time and counts long frames. --axe runs colour contrast.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const SCREENS = {
  run: ['title', 'idle', 'importing', 'ready', 'running', 'done', 'ratelimit', 'apichange'],
  customer: ['sold/chat', 'think/chat', 'optout/chat', 'human/chat', 'mixed/chat', 'sold/grow', 'sold/converge', 'sold/chosen', 'sold/offer', 'optout/silent', 'sold/receipt', 'human/receipt', 'optout/receipt'],
  proof: ['guard', 'authority', 'authority/live', 'arena', 'arena/round', 'arena/rejected', 'wall', 'wall/history'],
};
const only = opt('only', '') ? opt('only').split(',') : Object.keys(SCREENS);
const sizes = opt('sizes', '600x800,820x900,1280x800,1440x900,1920x1080').split(',').map((s) => s.split('x').map(Number));
const frames = opt('frames', '1').split(',').map(Number);
const present = args.includes('--present');
const liveData = args.includes('--live');
const base = opt('url', 'http://127.0.0.1:4810/');
fs.mkdirSync('qa', { recursive: true });

const browser = await chromium.launch();
const findings = [];
const add = (f) => { findings.push(f); };

for (const [W, H] of sizes) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__mock, null, { timeout: 15000 });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate((p) => { window.__mock.freeze(true); if (p) window.__mock.present(true); }, present);
  if (liveData) { await page.waitForSelector('.data-toggle', { timeout: 20000, state: 'attached' }); await page.evaluate(() => window.__mock.data('live')); }
  for (const screen of only) {
    for (const state of SCREENS[screen]) {
      errs.length = 0;
      const [st, ar] = state.split('/');
      await page.evaluate(() => window.__mock.clear());
      await page.evaluate(([s, a, b]) => window.__mock.go(s, a, b), [screen, st, ar]);
      await page.waitForFunction(() => window.__mock.scene() !== null, null, { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(120);
      const dur = await page.evaluate(() => window.__mock.duration());
      for (const p of frames) {
        await page.evaluate((t) => window.__mock.seek(t), dur * p);
        await page.waitForTimeout(30);
        const res = await page.evaluate(inspect, { rest: p === 1 });
        const where = `${screen}/${state} @${W}x${H} ${Math.round(p * 100)}%`;
        res.overlaps.forEach((o) => add({ kind: 'overlap', where, ...o }));
        res.outside.forEach((o) => add({ kind: 'outside', where, ...o }));
        res.ellipsis.forEach((o) => add({ kind: 'ellipsis', where, ...o }));
        res.clipped.forEach((o) => add({ kind: 'clipped', where, ...o }));
        res.grids.forEach((o) => add({ kind: 'grid', where, ...o }));
      }
      errs.forEach((e) => add({ kind: 'error', where: `${screen}/${state} @${W}x${H}`, text: e }));
    }
  }
  await page.close();
}

function inspect({ rest }) {
  const stage = document.querySelector('.stage')?.getBoundingClientRect();
  const shell = document.querySelector('.shell');
  const opacityOf = (el) => { let o = 1; for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); o *= Number(cs.opacity); if (cs.visibility === 'hidden' || cs.display === 'none') return 0; } return o; };
  // visible box = intersection of the element and every clipping ancestor (ellipsis and line-clamp included)
  const clipRect = (el, scrollOk = false) => {
    let box = null;
    for (let e = el; e && e !== shell; e = e.parentElement) {
      const cs = getComputedStyle(e);
      // for the "cut line" test a scroll container cuts text only until you scroll: not a layout defect
      if (scrollOk && (/(auto|scroll)/.test(cs.overflowY) || e.classList.contains('stage'))) continue;
      if (/(hidden|clip|auto|scroll)/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
        const r = e.getBoundingClientRect();
        box = box ? { l: Math.max(box.l, r.left), t: Math.max(box.t, r.top), r: Math.min(box.r, r.right), b: Math.min(box.b, r.bottom) } : { l: r.left, t: r.top, r: r.right, b: r.bottom };
      }
    }
    return box;
  };
  const allow = (el) => !!el.closest('[data-allow-overlap], .pr-badge');
  const texts = [];
  const walker = document.createTreeWalker(shell, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement;
    if (!el || el.closest('svg, .sr, [aria-hidden="true"] .sr')) continue;
    const op = opacityOf(el);
    if (op < 0.12) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    const rects = [...r.getClientRects()].filter((x) => x.width > 1 && x.height > 1);
    if (!rects.length) continue;
    // visible part only (clipped by an overflow ancestor)
    const cr = clipRect(el);
    for (const x of rects) {
      const box = cr ? { l: Math.max(x.left, cr.l), t: Math.max(x.top, cr.t), r: Math.min(x.right, cr.r), b: Math.min(x.bottom, cr.b) } : { l: x.left, t: x.top, r: x.right, b: x.bottom };
      if (box.r - box.l < 2 || box.b - box.t < 2) continue;
      const cr2 = clipRect(el, true);
      const box2 = cr2 ? { l: Math.max(x.left, cr2.l), t: Math.max(x.top, cr2.t), r: Math.min(x.right, cr2.r), b: Math.min(x.bottom, cr2.b) } : { l: x.left, t: x.top, r: x.right, b: x.bottom };
      const full = (x.right - x.left) * (x.bottom - x.top), vis = Math.max(0, box2.r - box2.l) * Math.max(0, box2.b - box2.t);
      // a line cut through by a clipping panel (not ellipsis: that clips horizontally inside its own box)
      const cutV = (x.bottom - x.top) - (box2.b - box2.t) > 3;
      texts.push({ el, box, text: n.textContent.trim().slice(0, 50), op, cut: cutV && vis / full > 0.05 && vis / full < 0.95 && !el.closest('[data-clip-ok]') });
    }
  }
  const overlaps = [];
  if (rest) {
    for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i], b = texts[j];
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (allow(a.el) || allow(b.el)) continue;
      // lines of the same paragraph or heading touch when line-height is tight: not a layout overlap
      const ba = a.el.closest('h1,h2,h3,p,li'), bb = b.el.closest('h1,h2,h3,p,li');
      if (ba && ba === bb) continue;
      const w = Math.min(a.box.r, b.box.r) - Math.max(a.box.l, b.box.l);
      const h = Math.min(a.box.b, b.box.b) - Math.max(a.box.t, b.box.t);
      if (w > 3 && h > 3) overlaps.push({ a: a.text, b: b.text, px: `${Math.round(w)}×${Math.round(h)}` });
    }
  }
  const outside = [];
  if (stage) for (const t of texts) {
    if (!t.el.closest('.stage')) continue;
    if (t.box.r > stage.right + 1 || t.box.b > stage.bottom + 1 || t.box.l < stage.left - 1 || t.box.t < stage.top - 1) outside.push({ text: t.text });
  }
  const ellipsis = [];
  if (rest) document.querySelectorAll('.stage *').forEach((el) => {
    const cs = getComputedStyle(el);
    if ((cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none') && opacityOf(el) > 0.12) {
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2) ellipsis.push({ text: (el.textContent || '').trim().slice(0, 60), cls: String(el.className).slice(0, 40) });
    }
  });
  const clipped = rest ? texts.filter((t) => t.cut).map((t) => ({ text: t.text })) : [];
  // grid defects: an item names an area the template lacks (the browser adds implicit columns), or a card is crushed narrow
  const grids = [];
  if (rest) {
    document.querySelectorAll('.stage *').forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.display !== 'grid' || el.getBoundingClientRect().width < 10 || cs.gridTemplateAreas === 'none') return;
      const cols = cs.gridTemplateColumns.split(' ').filter(Boolean).length;
      const areas = cs.gridTemplateAreas.match(/"[^"]*"/)[0].replace(/"/g, '').trim().split(/\s+/).length;
      if (cols !== areas) grids.push({ text: `${cols} columns for ${areas} areas`, cls: String(el.className).slice(0, 40) });
    });
    document.querySelectorAll('.stage .panel, .stage section').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 1 && r.width < 160 && el.textContent.trim().length > 20 && opacityOf(el) > 0.12) grids.push({ text: `card only ${Math.round(r.width)} px wide`, cls: String(el.className).slice(0, 40) });
    });
  }
  return { grids: grids.slice(0, 10), overlaps: overlaps.slice(0, 20), outside: outside.slice(0, 20), ellipsis: ellipsis.slice(0, 30), clipped: clipped.slice(0, 20) };
}

// long frames during real-time playback
if (args.includes('--fps')) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__mock);
  for (const screen of only) for (const state of SCREENS[screen]) {
    { const [st, ar] = state.split('/'); await page.evaluate(() => window.__mock.clear()); await page.evaluate(([s, a, b]) => window.__mock.go(s, a, b), [screen, st, ar]); }
    await page.waitForFunction(() => window.__mock.scene() !== null, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(150);
    const r = await page.evaluate(async () => {
      const d = window.__mock.duration();
      await window.__mock.seek(0); window.__mock.play();
      const gaps = []; let last = performance.now(); const end = last + Math.min(12, d) * 1000;
      await new Promise((res) => { const f = (t) => { gaps.push(t - last); last = t; if (t < end) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      gaps.shift();
      return { frames: gaps.length, long: gaps.filter((g) => g > 50).length, worst: Math.round(Math.max(...gaps)) };
    });
    if (r.long) add({ kind: 'long-frames', where: `${screen}/${state}`, text: `${r.long} frames > 50 ms of ${r.frames}, worst ${r.worst} ms` });
  }
  await page.close();
}

if (args.includes('--axe')) {
  const axe = fs.readFileSync(path.resolve('node_modules/axe-core/axe.min.js'), 'utf8');
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => !!window.__mock);
  await page.evaluate(() => window.__mock.freeze(true));
  await page.addScriptTag({ content: axe });
  for (const screen of only) for (const state of SCREENS[screen]) {
    { const [st, ar] = state.split('/'); await page.evaluate(() => window.__mock.clear()); await page.evaluate(([s, a, b]) => window.__mock.go(s, a, b), [screen, st, ar]); }
    await page.waitForFunction(() => window.__mock.scene() !== null, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(150);
    await page.evaluate(() => window.__mock.finish());
    const v = await page.evaluate(async () => (await window.axe.run(document.querySelector('.shell'), { runOnly: ['color-contrast'] })).violations);
    for (const x of v) for (const n of x.nodes.slice(0, 6)) add({ kind: 'contrast', where: `${screen}/${state}`, text: `${n.target.join(' ')} · ${n.any[0]?.message?.slice(0, 120)}` });
  }
  await page.close();
}

await browser.close();
const by = (k) => findings.filter((f) => f.kind === k);
const lines = ['# QA report', '', `Generated ${new Date().toISOString()} · screens: ${only.join(', ')} · sizes: ${sizes.map((s) => s.join('×')).join(', ')} · frames: ${frames.join(', ')}${present ? ' · presenter' : ''}`, ''];
for (const k of ['error', 'overlap', 'outside', 'clipped', 'grid', 'long-frames', 'contrast', 'ellipsis']) {
  const list = by(k);
  lines.push(`## ${k} (${list.length})`, '');
  for (const f of list.slice(0, 80)) lines.push(`- ${f.where} · ${f.text ?? `“${f.a}” × “${f.b}” ${f.px}`}${f.cls ? ` · .${f.cls}` : ''}`);
  lines.push('');
}
fs.writeFileSync(`qa/report${present ? '-present' : ''}${liveData ? '-live' : ''}.md`, lines.join('\n'));
console.log(['error', 'overlap', 'outside', 'clipped', 'grid', 'long-frames', 'contrast', 'ellipsis'].map((k) => `${k}: ${by(k).length}`).join(' · '));
