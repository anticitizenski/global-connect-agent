/* Runs the arena off the page thread so the CRM stays responsive. */
importScripts('personas.js', 'engine.js', 'arena.js');
let arena = null, running = false;
function loop() {
  if (!running) return;
  try { const rec = arena.step(); postMessage({ type: 'round', rec }); }
  catch (e) { running = false; postMessage({ type: 'error', message: String(e && e.message || e) }); return; }
  setTimeout(loop, 40);
}
onmessage = e => {
  const m = e.data || {};
  if (m.type === 'start') { if (!arena) arena = RLA.createArena({ n: m.n, base: m.base, seedBase: m.seedBase }); if (!running) { running = true; postMessage({ type: 'started', seedBase: arena.state.seedBase, base: arena.state.baseName }); loop(); } }
  else if (m.type === 'pause') running = false;
  else if (m.type === 'reset') { running = false; arena = null; postMessage({ type: 'reset' }); }
  else if (m.type === 'champion') postMessage({ type: 'champion', cfg: arena ? arena.champion() : null });
};
