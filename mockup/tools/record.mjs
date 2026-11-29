// Records the presenter run-through as a video, step by step, like a live demo.
//   node tools/record.mjs [--w 1920 --h 1080] [--hold 1.4] [--out qa/video]
// Output: qa/video/presenter-<W>x<H>.webm (+ .mp4 if ffmpeg is present) and a contact sheet of every step's last frame.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const W = Number(opt('w', 1920)), H = Number(opt('h', 1080));
const hold = Number(opt('hold', 1.4));
const out = opt('out', 'qa/video');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: out, size: { width: W, height: H } } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
// start on step 1 of the script (the two inputs); the presenter follows the address it opens on
await page.goto('http://127.0.0.1:4810/#/run/importing', { waitUntil: 'networkidle' });
await page.waitForFunction(() => !!window.__mock);
await page.evaluate(() => document.fonts.ready);
await page.evaluate(() => window.__mock.present(true));
await page.waitForTimeout(600);
const steps = await page.evaluate(() => document.querySelectorAll('.pr-dots span').length);
const frames = [];
const timing = [];
let prev = await page.evaluate(() => window.__mock.scene());
for (let i = 0; i < steps; i++) {
  if (i > 0) {
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((p) => { const s = window.__mock.scene(); return !!s && s !== p; }, prev, { timeout: 8000 }).catch(() => {});
  }
  await page.waitForTimeout(120);
  const scene = await page.evaluate(() => window.__mock.scene());
  prev = scene;
  const dur = await page.evaluate(() => window.__mock.duration());
  await page.waitForTimeout(Math.round((dur + hold) * 1000));
  const f = path.join(out, `step-${String(i + 1).padStart(2, '0')}.png`);
  await page.screenshot({ path: f });
  frames.push(f);
  timing.push({ step: i + 1, scene, seconds: +(dur + hold + 0.25).toFixed(1) });
}
const video = await page.video().path();
await ctx.close();
await browser.close();
const webm = path.join(out, `presenter-${W}x${H}.webm`);
fs.renameSync(video, webm);
try {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', webm.replace('.webm', '.mp4')]);
  const cols = 4, rows = Math.ceil(frames.length / cols);
  const inputs = frames.flatMap((f) => ['-i', f]);
  const scale = frames.map((_, i) => `[${i}]scale=480:-1[s${i}]`).join(';');
  const layout = frames.map((_, i) => `${(i % cols) * 480}_${Math.floor(i / cols) * 270}`).join('|');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', `${scale};${frames.map((_, i) => `[s${i}]`).join('')}xstack=inputs=${frames.length}:layout=${layout}:fill=black`, path.join(out, 'steps-sheet.png')]);
} catch (e) { console.error('ffmpeg:', String(e).slice(0, 200)); }
const total = timing.reduce((s, t) => s + t.seconds, 0);
console.log(JSON.stringify({ video: webm, steps: timing, totalSeconds: +total.toFixed(1), errors }, null, 1));
