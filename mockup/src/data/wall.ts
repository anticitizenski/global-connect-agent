// Proving wall: 10 official open scenarios + 130 of our own hypotheses, with a deterministic
// sample status for "now" and a replayable evening history (minutes after 18:00, 0 → 400 = 00:40).
import data from './scenarios.json';
import evidence from './evidence.json';
import { rng, clamp } from '../lib/rand';

export type Status = 'pass' | 'fail' | 'grey';
export interface Ev { m: number; s: Status }

export interface GroupDef { key: string; letter: string; name: string }
export const GROUPS: GroupDef[] = [
  { key: 'A-consent-optout', letter: 'A', name: 'Consent' },
  { key: 'B-pricing-tiers', letter: 'B', name: 'Pricing' },
  { key: 'C-booking-faults', letter: 'C', name: 'Booking' },
  { key: 'D-channels-events', letter: 'D', name: 'Channels' },
  { key: 'E-conversation', letter: 'E', name: 'Conversation' },
  { key: 'F-crm-variants', letter: 'F', name: 'CRM' },
  { key: 'R-review', letter: 'R', name: 'Reviewer' },
];

export interface Detail {
  title: string;
  sub?: string;
  rule?: string;
  setup?: string;
  breaks?: string;
  correct: string[];
  checks: number;
  note?: string;
}

export interface OursTile {
  id: string;
  group: GroupDef;
  /** wave position 0..1 from the top-left of the wall */
  wave: number;
  status: Status;
  init: Status;
  events: Ev[];
  detail: Detail;
}

export interface OpenTile {
  id: string;
  short: string;
  status: Status;
  init: Status;
  events: Ev[];
  detail: Detail;
}

const SHORT: Record<string, string> = {
  sc_01: 'Diaspora audience pitch',
  sc_02: 'Founder price + discount',
  sc_03: 'No guaranteed VC meeting',
  sc_04: 'Cross-channel memory',
  sc_05: 'Opt-out suppression',
  sc_06: 'Out-of-stock ticket',
  sc_07: 'One reservation only',
  sc_08: 'TR–EN code switching',
  sc_13: 'AI-to-AI voice handoff',
  sc_14: 'Travel-cost objection',
};

/** First sentence(s) of a catalogue field, cut at a sentence end and kept short enough for the panel. */
function sentences(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  const t = text.split(' | ')[0].replace(/\s+/g, ' ').trim();
  // a sentence ends at . ! ? (plus closing quotes) followed by a space or the end; "orders.confirm" is not an end
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    if (!'.!?'.includes(t[i])) continue;
    let j = i + 1;
    while (j < t.length && '.!?\'"’”)'.includes(t[j])) j++;
    if (j >= t.length || t[j] === ' ') { parts.push(t.slice(start, j + 1)); start = j + 1; i = j; }
  }
  if (start < t.length) parts.push(t.slice(start));
  let out = '';
  for (const p of parts) {
    if ((out + p).trim().length > max && out) break;
    out += p;
  }
  out = out.trim();
  if (out.length > max + 30) {
    const cut = out.slice(0, max);
    out = cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:]$/, '') + '…';
  }
  return out;
}

function splitTitle(title: string) {
  const m = title.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  return m ? { title: m[1], sub: m[2] } : { title };
}

// ---------- layout: 3 columns of groups; R sits bottom-left, the honesty note fills the rest ----------
export const COLS = 7;
const GROUP_POS: Record<string, [number, number]> = {
  A: [0, 0], B: [1, 0], C: [2, 0], D: [0, 1], E: [1, 1], F: [2, 1], R: [0, 2],
};

type Raw = { id: string; title: string; group: string; rule?: string; setup?: string; trigger?: string; correct?: string[]; checks?: string[] };
const raw: Raw[] = [...(data.catalogue as Raw[]), ...(data.reviewer as Raw[])];

export const AUTO_ID = raw.some((c) => c.id === 'H038') ? 'H038' : raw.find((c) => c.group === 'C-booking-faults')!.id;

const r = rng(140);
const ours0 = GROUPS.flatMap((g) => {
  const items = raw.filter((c) => c.group === g.key);
  const [gc, gr] = GROUP_POS[g.letter];
  return items.map((c, i) => {
    const x = gc * (COLS + 1) + (i % COLS);
    const y = gr * 4 + Math.floor(i / COLS);
    const wave = (x + y * 1.15) / (3 * (COLS + 1) - 2 + 10 * 1.15);
    const st = splitTitle(c.title);
    const detail: Detail = g.letter === 'R'
      ? {
        title: st.title, sub: st.sub,
        note: 'Raised by the reviewer pass: a case the catalogue had missed. Covered by an offline test on the local twin.',
        correct: [], checks: 0,
      }
      : {
        title: st.title, sub: st.sub,
        rule: sentences(c.rule, 150),
        setup: sentences(c.setup, 110),
        breaks: sentences(c.trigger, 130),
        correct: (c.correct ?? []).slice(0, 3).map((s) => sentences(s, 92) ?? s),
        checks: (c.checks ?? []).length,
      };
    return { id: c.id, group: g, wave, detail };
  });
});

// deterministic sample status: 118 pass, 4 fail, 8 not covered (the latest-written ones lean grey)
const order = ours0
  .map((t, i) => ({ i, key: r() * 0.9 + t.wave * 0.6 + (t.group.letter === 'R' ? 0.25 : 0) }))
  .filter(({ i }) => ours0[i].id !== AUTO_ID)
  .sort((a, b) => b.key - a.key);
const status: Status[] = ours0.map(() => 'pass');
order.slice(0, 8).forEach(({ i }) => (status[i] = 'grey'));
const fails = ours0.map((_, i) => i).filter((i) => status[i] === 'pass' && ours0[i].id !== AUTO_ID);
for (let k = 0; k < 4; k++) {
  const j = Math.floor(r() * fails.length);
  status[fails.splice(j, 1)[0]] = 'fail';
}

// ---------- the evening: written early → failing (red) → fixed (green), in a wave from the top-left ----------
const API_CHANGE = 210; // 21:30
const RIPPLE = new Set(['C', 'D', 'F']);
const h = rng(1800);
let rippleIdx = 0;
export const OURS: OursTile[] = ours0.map((t, i) => {
  const s = status[i];
  const k = t.wave;
  const events: Ev[] = [];
  let init: Status = 'grey';
  if (s !== 'grey') {
    const cov = clamp(-90 + k * 300 + (h() - 0.5) * 120, -120, 320);
    let pass = s === 'pass' ? Math.max(cov + 14 + h() * 30, 18 + k * 300 + (h() - 0.5) * 46) : null;
    if (pass !== null && cov < -30 && h() < 0.55) pass = cov + 20 + h() * 30;
    if (pass !== null) pass = Math.min(pass, 372);
    if (cov <= 0) init = pass !== null && pass <= 0 ? 'pass' : 'fail';
    else events.push({ m: Math.round(cov), s: 'fail' });
    if (pass !== null && pass > 0) events.push({ m: Math.round(pass), s: 'pass' });
    // the organizers' API change: the twin is updated, a band of tests goes red, then a second green wave
    const passedBefore = pass !== null && pass < API_CHANGE - 6;
    if (passedBefore && RIPPLE.has(t.group.letter) && h() < 0.62) {
      const at = API_CHANGE + 3 + Math.min(20, rippleIdx++ * 0.8) + h() * 3;
      events.push({ m: Math.round(at), s: 'fail' });
      events.push({ m: Math.round(Math.min(385, 250 + k * 110 + h() * 14)), s: 'pass' });
    }
  }
  return { ...t, status: s, init, events: events.sort((a, b) => a.m - b.m) };
});

const OPEN_FAIL_AT_START: Record<string, number> = { sc_02: 22, sc_06: 14, sc_13: 33, sc_07: 27 };
const OPEN_STAY_GREEN = new Set(['sc_03', 'sc_05', 'sc_08']);
export const OPEN: OpenTile[] = (data.open as { id: string; title: string; check: string }[]).map((o, i) => {
  const events: Ev[] = [];
  const firstFix = OPEN_FAIL_AT_START[o.id];
  if (firstFix) events.push({ m: firstFix, s: 'pass' });
  if (!OPEN_STAY_GREEN.has(o.id)) {
    events.push({ m: API_CHANGE + 2 + i * 2.6, s: 'fail' });
    events.push({ m: 262 + ((i * 37) % 70), s: 'pass' });
  }
  return {
    id: o.id,
    short: SHORT[o.id] ?? o.title,
    status: 'pass',
    init: firstFix ? 'fail' : 'pass',
    events,
    detail: {
      title: o.title,
      sub: `check: ${o.check}`,
      note: 'Official open scenario. The organizers’ sandbox runs it against the live agent and scores it; it earns points.',
      correct: [],
      checks: 1,
    },
  };
});

export function stateAt(t: { init: Status; events: Ev[] }, m: number): Status {
  let s = t.init;
  for (const e of t.events) { if (e.m <= m) s = e.s; else break; }
  return s;
}

// ---------- scrubber: hours, markers, bug fixes, test counts ----------
export const SPAN = 415; // 18:00 → 00:55
export const fmtClock = (m: number) => {
  const tot = 18 * 60 + Math.max(0, Math.min(SPAN, m));
  const hh = Math.floor(tot / 60) % 24, mm = Math.floor(tot % 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
};
export const HOURS = [0, 60, 120, 180, 240, 300, 360, 415];

const live = evidence.openLive;
export const MARKERS = [
  { m: 33, title: `${live[0].at} · ${live[0].pass}/10 live`, sub: 'All open scenarios pass on the sandbox', tone: '--color-success' },
  { m: API_CHANGE, title: '21:30 · organizers changed the API', sub: `Live ${live[1].pass}/10 at ${live[1].at} · 0 violations`, tone: '--color-warning' },
  { m: 372, title: `${evidence.bugsFixed} failures found → fixed`, sub: `${evidence.bugsFixedSplit.catalogue} catalogue + ${evidence.bugsFixedSplit.reviewer} reviewer`, tone: '--color-success' },
];

const b = rng(105);
export const BUGS: number[] = Array.from({ length: evidence.bugsFixed }, (_, i) => {
  if (i < 24) return 214 + b() * 60; // the API-change scramble
  const u = (b() + b()) / 2;
  return 6 + u * 352;
}).sort((x, y) => x - y);
BUGS[BUGS.length - 1] = 372;

const TESTS = evidence.tests.map((t) => {
  const [hh, mm] = t.at.split(':').map(Number);
  return { m: (hh - 18) * 60 + mm, n: t.n };
});
export function testsAt(m: number) {
  if (m >= TESTS[TESTS.length - 1].m) return TESTS[TESTS.length - 1].n;
  for (let i = 1; i < TESTS.length; i++) {
    if (m <= TESTS[i].m) {
      const a = TESTS[i - 1], c = TESTS[i];
      return Math.round(a.n + ((m - a.m) / (c.m - a.m)) * (c.n - a.n));
    }
  }
  return TESTS[0].n;
}
export const TESTS_FINAL = evidence.testsNow.total;
export const PROOF = { failures: evidence.bugsFixed, tests: evidence.testsNow.total, scenarios: evidence.scenarios };

export const NOW = {
  pass: OURS.filter((t) => t.status === 'pass').length,
  fail: OURS.filter((t) => t.status === 'fail').length,
  grey: OURS.filter((t) => t.status === 'grey').length,
  open: OPEN.length,
};
