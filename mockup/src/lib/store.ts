import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

export type ScreenId = 'run' | 'customer' | 'proof';
/** the screens each section is built from (kept as components; the nav shows only the three sections) */
export type PartId = 'launch' | 'run' | 'lead' | 'foresight' | 'guard' | 'handoff' | 'arena' | 'wall' | 'receipt';

export interface Route {
  screen: ScreenId;
  /** run: phase · customer: story · proof: section */
  state: string;
  /** customer: view (chat, grow, converge, chosen, offer, silent, receipt) · proof: the section's own state */
  arg?: string;
}

export const SCREENS: { id: ScreenId; title: string; hint: string; states: string[] }[] = [
  // 'running' first: the Run button (and any bare Run address) opens the board with every customer; Launch is #/run/idle
  { id: 'run', title: 'Run', hint: 'Launch, then the live run', states: ['running', 'idle', 'importing', 'ready', 'done', 'ratelimit', 'apichange'] },
  { id: 'customer', title: 'Customer', hint: 'One conversation, every decision', states: ['sold', 'think', 'optout', 'human', 'mixed'] },
  { id: 'proof', title: 'Proof', hint: 'Rules, practice, 140 scenarios', states: ['guard', 'authority', 'arena', 'wall', 'test'] },
];
export const CUSTOMER_VIEWS = ['chat', 'panel', 'grow', 'converge', 'chosen', 'offer', 'silent', 'receipt'];

/** Old nine-screen addresses (and the screens' own go() calls) map onto the three sections. */
function translate(screen: string, state?: string, arg?: string): Route {
  switch (screen) {
    case 'launch': return { screen: 'run', state: state ?? 'idle' };
    case 'lead': return { screen: 'customer', state: state ?? 'sold', arg: 'chat' };
    case 'foresight': return state === 'silent' ? { screen: 'customer', state: 'optout', arg: 'silent' } : { screen: 'customer', state: 'sold', arg: state ?? 'grow' };
    case 'receipt': return { screen: 'customer', state: state === 'human' ? 'human' : state === 'untouched' ? 'optout' : 'sold', arg: 'receipt' };
    case 'guard': return { screen: 'proof', state: 'guard' };
    case 'handoff': return { screen: 'proof', state: 'authority', arg: state };
    case 'arena': return { screen: 'proof', state: 'arena', arg: state };
    case 'wall': return { screen: 'proof', state: 'wall', arg: state };
    default: return { screen: screen as ScreenId, state: state ?? '', arg };
  }
}

function normal(r: Route): Route {
  const def = SCREENS.find((s) => s.id === r.screen) ?? SCREENS[0];
  // a live customer opens by its lead id (#/customer/lead_715/chat)
  const state = def.states.includes(r.state) || (def.id === 'customer' && /^lead_[\w-]+$/.test(r.state)) ? r.state : def.states[0];
  let arg = r.arg || undefined;
  if (def.id === 'customer' && (!arg || !CUSTOMER_VIEWS.includes(arg))) arg = 'chat';
  return { screen: def.id, state, arg };
}

function parse(hash: string): Route {
  // the bare address (a judge opening the site) lands on the live run; #/run/idle still opens the Launch path
  if (!hash.replace(/^#\/?/, '')) return { screen: 'run', state: 'running' };
  const [, screen, state, arg] = hash.replace(/^#/, '').split('/');
  return normal(translate(screen || 'run', state, arg));
}

let route: Route = parse(typeof location !== 'undefined' ? location.hash : '');
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** `plain`: switch at once, no view transition of its own (the caller runs a transition around it). */
export function go(screen: ScreenId | PartId, state?: string, arg?: string, opts: { plain?: boolean } = {}) {
  const next = normal(translate(screen, state, arg));
  const apply = () => {
    route = next;
    const h = `#/${route.screen}/${route.state}${route.arg ? '/' + route.arg : ''}`;
    if (location.hash !== h) history.replaceState(null, '', h);
    emit();
  };
  // a soft cross-fade between screens (skipped in frame QA and Reduce Motion)
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const quiet = document.documentElement.dataset.qa === '1' || document.documentElement.dataset.reduced === '1' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const changes = next.screen !== route.screen || next.arg !== route.arg || (next.screen === 'run' && next.state !== route.state);
  if (!opts.plain && doc.startViewTransition && !quiet && changes && next.screen !== 'proof') doc.startViewTransition(() => flushSync(apply));
  else apply();
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => { route = parse(location.hash); emit(); });
}

export function useRoute(): Route {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => route);
}

// presenter mode flag
let presenting = false;
const psubs = new Set<() => void>();
export function setPresenting(v: boolean) { presenting = v; psubs.forEach((f) => f()); }
export function usePresenting() {
  return useSyncExternalStore((f) => { psubs.add(f); return () => psubs.delete(f); }, () => presenting);
}

// sample data vs the backend's live trace (mockup/CONTRACT.md)
import type { LiveTrace } from '../data/live';
// live by default: src/lib/live.ts falls back to the sample (and says so) while the live adapter does not answer
let dataMode: 'sample' | 'live' = 'live';
let live: LiveTrace | null = null;
const dsubs = new Set<() => void>();
const demit = () => dsubs.forEach((f) => f());
export function setDataMode(m: 'sample' | 'live') { dataMode = m; demit(); }
export function setLive(t: LiveTrace | null) { live = t; demit(); }
let snap: { mode: 'sample' | 'live'; live: LiveTrace | null } = { mode: dataMode, live };
export function useData() {
  return useSyncExternalStore((f) => { dsubs.add(f); return () => dsubs.delete(f); }, () => {
    if (snap.mode !== dataMode || snap.live !== live) snap = { mode: dataMode, live };
    return snap;
  });
}
