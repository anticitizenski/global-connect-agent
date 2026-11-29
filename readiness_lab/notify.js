#!/usr/bin/env node
/* Telegram notifier for strategy improvement proposals (@Crmupdateloopbot).
 *   node notify.js            send proposals that were not sent yet (reads sweep.json; runs the sweep if it is missing)
 *   node notify.js --sweep    re-run the experiments first (about 8 minutes)
 *   node notify.js --all      resend everything      node notify.js --dry   print, send nothing
 * The bot token and chat id live in ~/.config/crm-update-loop/telegram.env (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID) or in
 * the environment. They are never read from or written to this folder, the site or the repo.
 * The chat id is found automatically after you press Start in the bot. Writes suggestions.json for the CRM tab. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), https = require('https');
const RLI = require('./improve.js'), RLR = require('./redteam.js');
const CFG_DIR = path.join(os.homedir(), '.config', 'crm-update-loop'), ENV = path.join(CFG_DIR, 'telegram.env'), SENT = path.join(CFG_DIR, 'sent.json');
const SITE = 'https://readiness-lab.dotsaround1.workers.dev/#improve';
const args = process.argv.slice(2), has = f => args.includes(f);
function loadEnv() { const e = {}; try { for (const line of fs.readFileSync(ENV, 'utf8').split('\n')) { const m = line.match(/^([A-Z_]+)=(.*)$/); if (m) e[m[1]] = m[2].trim(); } } catch (err) { /* no file yet */ } return Object.assign(e, process.env.TELEGRAM_BOT_TOKEN ? { TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN } : {}, process.env.TELEGRAM_CHAT_ID ? { TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID } : {}); }
function api(token, method, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body || {});
    const req = https.request({ hostname: 'api.telegram.org', path: `/bot${token}/${method}`, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let s = ''; res.on('data', c => { s += c; }); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(new Error('Telegram answered with non-JSON')); } });
    });
    req.on('error', reject); req.write(data); req.end();
  });
}
async function main() {
  const here = __dirname, sweepFile = path.join(here, 'sweep.json');
  let sweep = null;
  if (!has('--sweep') && fs.existsSync(sweepFile)) sweep = JSON.parse(fs.readFileSync(sweepFile, 'utf8'));
  else { console.log('Running the certainty-threshold sweep (≈ 8 min)…'); sweep = RLI.thresholdSweep({}); fs.writeFileSync(sweepFile, JSON.stringify(sweep)); }
  // extra proposals from the red team: phrases the agent still does not understand (held-out set)
  const t = RLR.runSet(RLR.TEST), fails = t.rows.filter(r => !r.ok);
  const items = [{ id: `nlu-heldout-${t.pass}-of-${t.n}`, kind: 'language', status: 'кандидат', title: `Понимание текста: ${t.pass} из ${t.n} новых фраз`,
    what: `На отложенном наборе агент не понимает ${fails.length} формулировок. Предлагаю LLM-извлечение сигналов по закрытой схеме с цитатой из сообщения (код проверяет цитату), правила оставить запасным путём, этот набор держать регрессионным тестом.`,
    evidence: fails.slice(0, 6).map(r => `«${r.text}» → не понял: ${r.miss.join(', ') || '—'}${r.wrong.length ? '; понял неверно: ' + r.wrong.join(', ') : ''}`), change: null }];
  const ptFile = path.join(here, 'personal-threshold.json');
  if (fs.existsSync(ptFile)) {
    const pt = JSON.parse(fs.readFileSync(ptFile, 'utf8')), m = pt.modes, f = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
    const line = (name, x) => `${name}: на обучающих популяциях ${f(x.train.mean)}, на отложенных ${f(x.hold.mean)} (интервал ${f(x.hold.lo)}…${f(x.hold.hi)}).`;
    const proven = Object.values(m).some(x => x.hold.lo > 0);
    items.push({ id: 'personal-threshold-v1', kind: 'threshold', status: proven ? 'доказано' : 'проверено: не помогает', title: 'Личный порог уверенности по темпераменту',
      what: proven ? 'Личный сдвиг порога даёт доказанную прибавку на отложенных популяциях.' : 'Проверил личный сдвиг порога для каждого клиента: прибавка на обучающих популяциях не повторилась на новых людях, даже если подсмотреть настоящий темперамент. Порог уже фактически личный: он сравнивается с личной P(покупка), где учтены тайминг, возражения и сигналы. Следующая гипотеза: персонализировать не порог, а цену ожидания (риск остыть или отписаться по типу клиента).',
      evidence: [line('Оракул (настоящий темперамент)', m.oracle), line('По поведению', m.behavior), line('По сегменту CRM', m.segment), 'По поведению темперамент угадывается плохо: из сангвиников «болтливыми» выглядят около 10%.'], change: null });
  }
  const phFile = path.join(here, 'personal-hazard.json');
  if (fs.existsSync(phFile)) {
    const ph = JSON.parse(fs.readFileSync(phFile, 'utf8')), m = ph.modes, f = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%', c = ph.confirm;
    const proven = c ? c.lo > 0 : false;
    items.push({ id: 'personal-hazard-v1', kind: 'threshold', status: proven ? 'доказано' : 'проверено: не помогает', title: 'Личная цена ожидания (риск остыть или отписаться)',
      what: proven ? 'Личный риск ожидания по поведению даёт доказанную прибавку.' : 'Персонализировал не порог, а риск потерять человека за день ожидания. На первых 6 новых популяциях по поведению получилось +1.0% (нижняя граница ровно 0), но на 8 дополнительных, без повторного подбора, вышло ' + (c ? f(c.mean) : '—') + '. Это была удача. Персонализация по темпераменту, поведению или сегменту в этом мире прибавки не даёт: агент уже учитывает различия людей через личную P(покупка).',
      evidence: [`Оракул: обучение ${f(m.oracle.train.mean)}, новые ${f(m.oracle.hold.mean)} (${f(m.oracle.hold.lo)}…${f(m.oracle.hold.hi)}).`, `По поведению: обучение ${f(m.behavior.train.mean)}, новые ${f(m.behavior.hold.mean)} (${f(m.behavior.hold.lo)}…${f(m.behavior.hold.hi)}); перепроверка на 8 популяциях ${c ? f(c.mean) + ' (' + f(c.lo) + '…' + f(c.hi) + ')' : '—'}.`, `По сегменту: обучение ${f(m.segment.train.mean)}, новые ${f(m.segment.hold.mean)}.`], change: null });
  }
  const list = RLI.suggestions(sweep, { items });
  fs.writeFileSync(path.join(here, 'suggestions.json'), JSON.stringify({ t: Date.now(), base: sweep.base, items: list }, null, 1));
  console.log(`Proposals: ${list.length} (written to suggestions.json)`);
  if (has('--dry')) { for (const s of list) console.log('\n' + RLI.toTelegram(s, SITE).replace(/<[^>]+>/g, '')); return; }
  const env = loadEnv();
  if (!env.TELEGRAM_BOT_TOKEN) { console.log(`No bot token: put TELEGRAM_BOT_TOKEN=… into ${ENV}`); return; }
  if (!env.TELEGRAM_CHAT_ID) {
    const u = await api(env.TELEGRAM_BOT_TOKEN, 'getUpdates', {});
    const chats = (u.result || []).map(x => (x.message || x.edited_message || {}).chat).filter(c => c && c.type === 'private');
    if (!chats.length) { console.log('The bot has no chat yet: open t.me/Crmupdateloopbot, press Start, then run node notify.js again.'); return; }
    env.TELEGRAM_CHAT_ID = String(chats[chats.length - 1].id);
    fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 }); fs.appendFileSync(ENV, `TELEGRAM_CHAT_ID=${env.TELEGRAM_CHAT_ID}\n`, { mode: 0o600 });
    console.log('Chat found and saved.');
  }
  let sent = []; try { sent = JSON.parse(fs.readFileSync(SENT, 'utf8')); } catch (e) { /* first run */ }
  const fresh = has('--all') ? list : list.filter(s => !sent.includes(s.id));
  if (!fresh.length) { console.log('Nothing new to send.'); return; }
  if (!sent.length) await api(env.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: env.TELEGRAM_CHAT_ID, parse_mode: 'HTML', disable_web_page_preview: true,
    text: '👋 <b>CRM update loop</b>\nСюда приходят предложения, как улучшить стратегию продаж Global Connect: что поменять, почему (цифры на тех же симулированных людях, 95% интервал) и статус. 🟢 доказано · 🟡 кандидат · 💡 вывод.' });
  let ok = 0;
  for (const s of fresh) {
    const r = await api(env.TELEGRAM_BOT_TOKEN, 'sendMessage', { chat_id: env.TELEGRAM_CHAT_ID, parse_mode: 'HTML', disable_web_page_preview: true, text: RLI.toTelegram(s, SITE).slice(0, 4000) });
    if (r.ok) { ok++; if (!sent.includes(s.id)) sent.push(s.id); } else console.log('Telegram refused one message:', r.description);
  }
  fs.mkdirSync(CFG_DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(SENT, JSON.stringify(sent), { mode: 0o600 });
  console.log(`Sent ${ok} of ${fresh.length}.`);
}
main().catch(e => { console.error('notify failed:', e.message); process.exit(1); });
