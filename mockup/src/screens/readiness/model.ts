// Readiness on the Conversation screen: what each variant gets to draw with.
// Readiness is tied to MESSAGES, not to time: a customer line moves it, an agent line carries the previous value.
// The values in the stories are SAMPLE numbers in the backend's trace shape (src/data/stories.ts).
import type { Story } from '../../data/stories';
import type { Line } from '../../data/story';

export const START_P = 0.05;

export interface RV {
  story: Story;
  lines: Line[];
  /** readiness after line i (agent lines carry the previous value) */
  series: number[];
  /** readiness before line i (START_P before the first line) */
  before: number[];
  /** the offer line at line i: starts high and falls as the conversation goes on (the stopping rule) */
  thr: number[];
  /** index of the agent line that made the one offer, or -1 */
  offerIdx: number;
  /** "Offer made at 0.83" / "Above the offer line" / "Below the offer line", as it stood after line i */
  statusAt: string[];
  /** true for lines that changed readiness (customer lines with a value) */
  moved: boolean[];
}

export function readinessModel(story: Story): RV {
  const lines = story.lines;
  let p = story.startP ?? START_P;
  const series = lines.map((l) => { if (typeof l.p === 'number') p = l.p; return p; });
  const before = series.map((_, i) => (i > 0 ? series[i - 1] : story.startP ?? START_P));
  const n = Math.max(1, lines.length - 1);
  // live stories carry the real offer line from the trace on their lines; the samples draw a falling line
  // a live story (it carries its own decision turns) never gets the drawn sample line: its offer line comes from the trace
  const live = !!story.turns || lines.some((l) => typeof l.thr === 'number');
  let t = story.threshold;
  const thr = lines.map((l, i) => { if (typeof l.thr === 'number') t = l.thr; return live ? t : story.threshold + 0.08 - 0.16 * (i / n); });
  const offerIdx = story.offerAt ? lines.findIndex((l) => l.id === story.offerAt) : -1;
  const statusAt = series.map((v, i) => (offerIdx >= 0 && i >= offerIdx ? `Offer made at ${series[offerIdx].toFixed(2)}` : v >= thr[i] ? 'Above the offer line' : 'Below the offer line'));
  const moved = lines.map((l) => l.by === 'customer' && typeof l.p === 'number');
  return { story, lines, series, before, thr, offerIdx, statusAt, moved };
}

/** signed change with a real minus sign: "+0.34", "−0.12", "±0.00" */
export function fmtDelta(d: number) {
  if (d > 0.005) return `+${d.toFixed(2)}`;
  if (d < -0.005) return `−${Math.abs(d).toFixed(2)}`;
  return '±0.00';
}
