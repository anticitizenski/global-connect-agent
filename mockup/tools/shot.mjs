// Frame snapshots of any scene at any moment, via the deterministic window.__mock hook.
//   node tools/shot.mjs foresight/grow 0.3,0.6,1 [--w 1440 --h 900] [--out qa/shots] [--sheet]
// Times: numbers ≤ 1 are progress fractions, "3.2s" is seconds. "end" = finished.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const FLAGS = new Set(['--present', '--sheet', '--live']);
const [scene = 'foresight/grow', timesArg = 'end'] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !FLAGS.has(args[i - 1])));
const W = Number(opt('w', 1440)), H = Number(opt('h', 900));
const out = opt('out', 'qa/shots');
const base = opt('url', 'http://127.0.0.1:4810/');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(base, { waitUntil: 'networkidle' });
await page.waitForFunction(() => !!window.__mock, null, { timeout: 15000 });
await page.evaluate(() => document.fonts.ready);
await page.evaluate(() => window.__mock.freeze(true));
if (args.includes('--live')) { await page.waitForSelector('.data-toggle', { timeout: 20000, state: 'attached' }); await page.evaluate(() => window.__mock.data('live')); await page.waitForTimeout(200); }
if (args.includes('--present')) { await page.evaluate(() => window.__mock.present(true)); await page.waitForTimeout(300); }
const [screen, state, arg] = scene.split('/');
await page.evaluate(() => window.__mock.clear());
const info = await page.evaluate(([s, st, a]) => window.__mock.go(s, st, a), [screen, state, arg]);
await page.waitForFunction(() => window.__mock.scene() !== null, null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(200);
const dur = await page.evaluate(() => window.__mock.duration());
const files = [];
for (const t of timesArg.split(',')) {
  let sec;
  if (t === 'end') sec = dur;
  else if (t.endsWith('s')) sec = Number(t.slice(0, -1));
  else sec = Number(t) * dur;
  await page.evaluate((s) => window.__mock.seek(s), sec);
  await page.waitForTimeout(40);
  const f = path.join(out, `${scene.replace(/\//g, '_')}_${W}x${H}${args.includes('--present') ? '_present' : ''}${args.includes('--live') ? '_live' : ''}_${sec.toFixed(2)}s.png`);
  await page.screenshot({ path: f });
  files.push(f);
}
await browser.close();
if (opt('sheet') !== undefined || args.includes('--sheet')) {
  const sheet = path.join(out, `${scene.replace(/\//g, '_')}_${W}x${H}_sheet.png`);
  const cols = Math.min(3, files.length);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...files.flatMap((f) => ['-i', f]),
    '-filter_complex', `${files.map((_, i) => `[${i}]scale=720:-1[s${i}]`).join(';')};${files.map((_, i) => `[s${i}]`).join('')}xstack=inputs=${files.length}:layout=${files.map((_, i) => `${(i % cols) * 720}_${Math.floor(i / cols)}*h0`).join('|').replace(/\*h0/g, (m, o, s) => '')}`
      .replace(/layout=.*/, `layout=${files.map((_, i) => `${(i % cols) === 0 ? '0' : Array.from({ length: i % cols }, () => 'w0').join('+')}_${Math.floor(i / cols) === 0 ? '0' : Array.from({ length: Math.floor(i / cols) }, () => 'h0').join('+')}`).join('|')}`),
    sheet]);
  console.log(sheet);
}
console.log(JSON.stringify({ scene: info.id, duration: +dur.toFixed(2), files, errors }, null, 1));
