// Publishes the live console's data to the public copy (muztahtasi.muzdolabi.com) so visitors never wait on the
// venue network: every few seconds it reads the local adapter (server/live.js, read-only) and writes the JSON as
// files on the VPS, where Caddy serves them. One persistent SSH connection (ControlMaster, compressed); each file
// is replaced atomically. If a push fails, the site keeps serving the last snapshot; nothing flickers.
//
//   node server/publish.js [--from http://127.0.0.1:4812] [--host claude@159.195.249.12]
//                          [--dir /srv/muztahtasi/api/live] [--key ~/.ssh/muzdolabi_vps_ed25519]
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = arg('--from', 'http://127.0.0.1:4812');
const HOST = arg('--host', 'claude@159.195.249.12');
const DIR = arg('--dir', '/srv/muztahtasi/api/live');
const KEY = arg('--key', path.join(os.homedir(), '.ssh', 'muzdolabi_vps_ed25519'));
const TICK = 4000;

/** name → [local path, every ms]; the names become /api/live/<name> on the public site */
const SOURCES = { status: ['/api/live/status', 4000], feed: ['/api/live/feed?limit=25', 4000], board: ['/api/live/board', 20000], handoffs: ['/api/live/handoffs?limit=200', 30000], campaign: ['/api/live/campaign', 60000] };
const last = {}, sentAt = {};

const SSH = ['-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-i', KEY, '-o', 'ControlMaster=auto', '-o', `ControlPath=${path.join(os.tmpdir(), 'muztahtasi-%r@%h:%p')}`,
  '-o', 'ControlPersist=300', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=10', '-o', 'Compression=yes'];
// the remote side: read {name: text} from stdin, write <dir>/<name>.json atomically (python3 is on the VPS)
const REMOTE_PY = `import sys,json,os\nd=sys.argv[1]\nos.makedirs(d,exist_ok=True)\nfor n,t in json.load(sys.stdin).items():\n  f=os.path.join(d,n+'.json')\n  open(f+'.tmp','w').write(t)\n  os.chmod(f+'.tmp',0o644)\n  os.replace(f+'.tmp',f)\n`;
const REMOTE = `python3 -c "exec(__import__('base64').b64decode('${Buffer.from(REMOTE_PY).toString('base64')}'))" ${DIR}`;

const log = (m) => console.log(`[publish ${new Date().toISOString().slice(11, 19)}] ${m}`);

function push(files) {
  return new Promise((resolve) => {
    const p = spawn('ssh', [...SSH, HOST, REMOTE], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); }, 20000);
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? null : (err.trim() || `ssh exit ${code}`)); });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify(files));
  });
}

let busy = false, fails = 0;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const now = Date.now(), files = {};
    for (const [name, [p, every]] of Object.entries(SOURCES)) {
      if (sentAt[name] && now - sentAt[name] < every - 500) continue;
      try {
        const r = await fetch(FROM + p, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) continue;
        const text = await r.text();
        // right after the adapter restarts its status has no server numbers yet: keep the last full one on the site
        if (name === 'status' && last.status && !/"fetched_at":"/.test(text) && /"fetched_at":"/.test(last.status)) continue;
        if (text !== last[name] || name === 'status') files[name] = text; // status always: its "now" is the freshness mark
      } catch { /* the local adapter is restarting: try next tick */ }
    }
    if (!Object.keys(files).length) return;
    const e = await push(files);
    if (e) { fails++; if (fails === 1 || fails % 10 === 0) log(`push failed (${fails}×): ${e.slice(0, 200)}`); return; }
    if (fails) log(`push ok again after ${fails} failures`);
    fails = 0;
    for (const [n, t] of Object.entries(files)) { last[n] = t; sentAt[n] = now; }
  } finally { busy = false; }
}

process.on('uncaughtException', (e) => log(String(e?.stack ?? e)));
process.on('unhandledRejection', (e) => log(String(e?.stack ?? e)));
log(`from ${FROM} to ${HOST}:${DIR} every ${TICK / 1000} s`);
tick();
setInterval(tick, TICK);
