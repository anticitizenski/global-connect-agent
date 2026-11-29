'use strict';
// Streaming readers for large corpus files (the exploration corpus is ~850 MB: it does not fit in memory as parsed
// objects). Line by line, one callback per row; the caller keeps only what each computation needs.
//
//   await eachRow(file, row => …)                 every parsed row (torn lines are skipped and counted)
//   await eachConversation(file, (rows) => …)      consecutive rows of one conv_id, in file order (explore.js writes a
//                                                  conversation's rows together, in decision order)
//   baseFamily(split_key) → 'fam_7'                the persona family BEFORE any '+<deviation>' suffix: the train /
//                                                  hold-out unit (grouping by the full key leaks one family across sides)

const fs = require('node:fs');
const readline = require('node:readline');

function baseFamily(key) { return String(key ?? 'unknown').split('+')[0]; }

async function eachLine(file, fn) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { highWaterMark: 1 << 22 }), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) { if (line) { n++; await fn(line); } }
  return n;
}

async function eachRow(file, fn) {
  let torn = 0, rows = 0;
  await eachLine(file, line => {
    let r;
    try { r = JSON.parse(line); } catch { torn++; return; }
    rows++;
    return fn(r);
  });
  return { rows, torn };
}

async function eachConversation(file, fn) {
  let cur = null, list = [];
  let convs = 0;
  const flush = () => { if (list.length) { convs++; fn(list); } list = []; };
  const st = await eachRow(file, r => {
    if (r.conv_id !== cur) { flush(); cur = r.conv_id; }
    list.push(r);
  });
  flush();
  return { ...st, conversations: convs };
}

module.exports = { baseFamily, eachLine, eachRow, eachConversation };
