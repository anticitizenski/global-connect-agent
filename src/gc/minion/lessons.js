'use strict';
// The versioned lessons file the arena writes (src/gc/minion/lessons.json):
//   { version, updated_at, lessons: [{ id, kind: 'do'|'dont', text, tags, segment, objection, scenario, fixes, at, source, round, test_ref }] }
// The agent reads lessons through `options.lessons` / `setLessons` (src/gc/agent.js); it uses `text` and the optional
// segment / objection / scenario filters, the same shape src/gc/improve.js writes. A missing file means no lessons.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_FILE = path.join(__dirname, 'lessons.json');

function readLessonsFile(file = DEFAULT_FILE) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return { version: 0, updated_at: null, lessons: [] }; throw err; }
  const doc = JSON.parse(raw);
  // A bare array (improve.js writes one) is accepted as version 0.
  if (Array.isArray(doc)) return { version: 0, updated_at: null, lessons: doc };
  if (!doc || !Array.isArray(doc.lessons)) throw new Error(`${file}: expected { version, updated_at, lessons: [...] }`);
  return { version: Number(doc.version) || 0, updated_at: doc.updated_at || null, lessons: doc.lessons };
}

// The list to hand to createAgent({ options: { lessons } }). Missing file → [].
function loadLessons(file = DEFAULT_FILE) { return readLessonsFile(file).lessons; }

function writeLessonsFile(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

module.exports = { DEFAULT_FILE, readLessonsFile, loadLessons, writeLessonsFile };
