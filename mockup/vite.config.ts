import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain JS module, no types
import { createLive } from './server/live.js';

// Read-only bridge to the backend's trace files: GET /__runs/<folder> lists, GET /__runs/<folder>/<file> returns one.
// Only .runs/foresight and .runs/arena, only .json/.jsonl names, nothing is ever written.
const RUNS = path.resolve(__dirname, '..', '.runs');
const FOLDERS = new Set(['foresight', 'arena']);
function runsBridge(): Plugin {
  const handler = (req: { url?: string }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (b?: string) => void }, next: () => void) => {
    const m = /^\/__runs\/([a-z]+)(?:\/([\w.-]+\.jsonl?))?$/.exec((req.url ?? '').split('?')[0]);
    if (!m || !FOLDERS.has(m[1])) return next();
    const dir = path.join(RUNS, m[1]);
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    try {
      if (!m[2]) {
        const list = fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((f) => /\.jsonl?$/.test(f)).map((f) => ({ name: f, mtime: fs.statSync(path.join(dir, f)).mtimeMs, size: fs.statSync(path.join(dir, f)).size }))
          : [];
        return res.end(JSON.stringify(list.sort((a, b) => b.mtime - a.mtime)));
      }
      const file = path.join(dir, m[2]);
      if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('[]'); }
      return res.end(JSON.stringify({ name: m[2], text: fs.readFileSync(file, 'utf8') }));
    } catch (e) {
      res.statusCode = 500; return res.end(JSON.stringify({ error: String(e) }));
    }
  };
  return {
    name: 'runs-bridge',
    configureServer(s) { s.middlewares.use(handler as never); },
    configurePreviewServer(s) { s.middlewares.use(handler as never); },
  };
}

// The live run, read-only (server/live.js): /api/live/status · feed · board · lead/<id> · handoffs · campaign.
// One adapter for everything: if the public site server (npm run site, 127.0.0.1:4812) is running, its adapter
// answers here too, so the organizers' API is polled once (≤ 18 GET a minute); otherwise this process runs its own.
function liveBridge(): Plugin {
  const upstream = process.env.LIVE_UPSTREAM ?? 'http://127.0.0.1:4812';
  let own: { start: () => void; stop: () => void; handle: (req: unknown, res: unknown, next: () => void) => void } | null = null;
  const mine = () => { if (!own) { own = createLive({ log: (m: string) => console.log(`[live] ${m}`) }); own!.start(); } return own!; };
  type Res = { statusCode: number; setHeader: (k: string, v: string) => void; end: (b?: Buffer | string) => void };
  const handler = async (req: { url?: string }, res: Res, next: () => void) => {
    if (!(req.url ?? '').startsWith('/api/live/')) return next();
    if (!own && upstream !== 'off') {
      try {
        const r = await fetch(upstream + req.url, { signal: AbortSignal.timeout(30000) });
        res.statusCode = r.status;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        return res.end(Buffer.from(await r.arrayBuffer()));
      } catch (e) {
        const code = (e as { cause?: { code?: string } })?.cause?.code;
        if (code !== 'ECONNREFUSED') { res.statusCode = 502; return res.end(JSON.stringify({ error: String(e) })); }
      }
    }
    mine().handle(req, res, next);
  };
  // a config change restarts Vite in the same process: stop this adapter's polling with the old server
  const use = (s: { middlewares: { use: (h: never) => void }; httpServer?: { on: (e: string, f: () => void) => void } | null }) => {
    s.httpServer?.on('close', () => { own?.stop(); own = null; });
    s.middlewares.use(handler as never);
  };
  return { name: 'live-bridge', configureServer: use, configurePreviewServer: use };
}

export default defineConfig({
  plugins: [react(), runsBridge(), liveBridge()],
  server: { port: 4810, strictPort: true, host: '127.0.0.1' },
  preview: { port: 4810, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
});
