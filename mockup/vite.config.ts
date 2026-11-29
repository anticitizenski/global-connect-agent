import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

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

export default defineConfig({
  plugins: [react(), runsBridge()],
  server: { port: 4810, strictPort: true, host: '127.0.0.1' },
  preview: { port: 4810, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
});
