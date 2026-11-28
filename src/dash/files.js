'use strict';
// Local evidence files, re-read only when their mtime or size changes. Every reader returns null
// (or an empty list) when the file does not exist yet, so each panel can show an empty state.

const fs = require('node:fs');
const path = require('node:path');

function createFileCache() {
  const cache = new Map(); // abs path → { mtimeMs, size, value }

  function stat(file) {
    try { const s = fs.statSync(file); return s.isFile() ? s : null; } catch { return null; }
  }

  function read(file, parse) {
    const s = stat(file);
    if (!s) { cache.delete(file); return null; }
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === s.mtimeMs && hit.size === s.size && hit.parse === parse) return hit.value;
    let value = null;
    try { value = parse(fs.readFileSync(file, 'utf8'), file); } catch { value = null; }
    cache.set(file, { mtimeMs: s.mtimeMs, size: s.size, value, parse });
    return value;
  }

  const json = (file) => read(file, parseJson);
  const jsonl = (file) => read(file, parseJsonl) || [];
  const text = (file) => read(file, identity);

  return { read, json, jsonl, text, stat };
}

function parseJson(t) { return JSON.parse(t); }
function parseJsonl(t) {
  const out = [];
  for (const line of t.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch { /* a half-written last line */ }
  }
  return out;
}
function identity(t) { return t; }

// Files in dir matching re, newest first: [{ file, name, mtimeMs }].
function listFiles(dir, re) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!re.test(name)) continue;
    const file = path.join(dir, name);
    try { const s = fs.statSync(file); if (s.isFile()) out.push({ file, name, mtimeMs: s.mtimeMs, size: s.size }); } catch { /* vanished */ }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// Sub-directories of dir that contain `inner`: [{ dir, name, file }].
function listSubdirsWith(dir, inner) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const file = path.join(dir, name, inner);
    try { const s = fs.statSync(file); if (s.isFile()) out.push({ dir: path.join(dir, name), name, file, mtimeMs: s.mtimeMs }); } catch { /* none */ }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function loadEnvFile(file) {
  const out = {};
  let t = '';
  try { t = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of t.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

module.exports = { createFileCache, listFiles, listSubdirsWith, parseJsonl, loadEnvFile };
