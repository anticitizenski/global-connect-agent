// Final frame of many states in one browser session (fast before/after sets).
//   node tools/shots.mjs [--out qa/after] [--w 1440 --h 900] [--present] [--live] run/done customer/sold/chat …   (no scenes = every state)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const W = Number(opt('w', 1440)), H = Number(opt('h', 900));
const out = opt('out', 'qa/shots');
const ALL = ['run/title', 'run/idle', 'run/importing', 'run/ready', 'run/running', 'run/done', 'run/ratelimit', 'run/apichange',
  'customer/sold/chat', 'customer/think/chat', 'customer/optout/chat', 'customer/human/chat', 'customer/mixed/chat', 'customer/sold/grow', 'customer/sold/converge',
  'customer/sold/chosen', 'customer/sold/offer', 'customer/optout/silent', 'customer/sold/receipt', 'customer/human/receipt', 'customer/optout/receipt',
  'proof/guard', 'proof/authority', 'proof/authority/live', 'proof/arena', 'proof/arena/round', 'proof/arena/rejected', 'proof/wall', 'proof/wall/history'];
const valued = new Set(['--out', '--w', '--h']);
const scenes = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(opt('url', 'http://127.0.0.1:4810/'), { waitUntil: 'networkidle' });
await page.waitForFunction(() => !!window.__mock);
await page.evaluate(() => document.fonts.ready);
await page.evaluate(() => window.__mock.freeze(true));
if (args.includes('--live')) { await page.waitForSelector('.data-toggle', { timeout: 20000, state: 'attached' }); await page.evaluate(() => window.__mock.data('live')); }
if (args.includes('--present')) { await page.evaluate(() => window.__mock.present(true)); await page.waitForTimeout(300); }
for (const sc of scenes.length ? scenes : ALL) {
  const [s, st, a] = sc.split('/');
  await page.evaluate(() => window.__mock.clear());
  await page.evaluate(([x, y, z]) => window.__mock.go(x, y, z), [s, st, a]);
  await page.waitForFunction(() => window.__mock.scene() !== null, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(150);
  await page.evaluate(() => window.__mock.finish());
  await page.waitForTimeout(60);
  await page.screenshot({ path: path.join(out, `${sc.replace(/\//g, '_')}_${W}x${H}${args.includes('--present') ? '_present' : ''}${args.includes('--live') ? '_live' : ''}.png`) });
}
await browser.close();
console.log(JSON.stringify({ out, count: (scenes.length ? scenes : ALL).length, errors }));
