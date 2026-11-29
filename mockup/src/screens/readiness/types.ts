// Contract between the Conversation screen (src/screens/Lead.tsx) and a readiness variant.
//
// Lead.tsx owns the layout: the customer strip on top, the chat below it filling the column (scrollable),
// the "Known at decision time" panel on the right. A variant adds readiness in up to three places:
//
//   Head   — inside the customer strip, after the CRM stage (right side of the strip).
//   Gutter — a fixed-width column at the LEFT of every chat row (only if the variant defines it;
//            then every row of the chat becomes [gutter | content]). Width: `gutterWidth` px.
//            kind 'line'  = the row holding line i;
//            kind 'pass'  = a divider/ghost row just before line i (draw the lane passing through at before[i]).
//   Addon  — rendered inside the message, right under the bubble of line i (all lines; return null to skip).
//
// Animation hooks (Lead's scene timeline plays the conversation line by line and drives these; a variant
// never builds its own timeline for them):
//   data-rv-at="<line id>"  — the element stays hidden until that line arrives, then rises in.
//   data-rv-now             — its textContent is set to the current readiness ("0.46") as lines arrive.
//   data-rv-state           — its textContent is set to rv.statusAt[i] as lines arrive.
// Render the FINAL state in JSX (the timeline hides/reveals); QA and Reduce Motion show the final state.
import type { RV } from './model';

export interface Variant {
  key: 'a' | 'b' | 'c';
  /** two or three words for the switch */
  label: string;
  Head?: (p: { rv: RV }) => React.ReactNode;
  Gutter?: (p: { rv: RV; i: number; kind: 'line' | 'pass' }) => React.ReactNode;
  gutterWidth?: number;
  Addon?: (p: { rv: RV; i: number }) => React.ReactNode;
}
