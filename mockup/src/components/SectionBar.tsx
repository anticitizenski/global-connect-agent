import { go, type Route } from '../lib/store';
import { Segmented } from './Segmented';

// Every state of every section is one click away here; the presenter is no longer the only way in.
const PROOF = [
  { value: 'guard', label: 'Rules' }, { value: 'authority', label: 'Edge of authority' }, { value: 'arena', label: 'Arena' }, { value: 'wall', label: '140 scenarios' },
] as const;
const SUB: Record<string, readonly { value: string; label: string }[]> = {
  authority: [{ value: 'map', label: 'Map' }, { value: 'live', label: 'Handoffs' }],
  arena: [{ value: 'round', label: 'Round' }, { value: 'accepted', label: 'Accepted' }, { value: 'rejected', label: 'Rejected' }],
  wall: [{ value: 'now', label: 'Now' }, { value: 'history', label: 'The evening' }],
};
const SUB_DEFAULT: Record<string, string> = { authority: 'map', arena: 'accepted', wall: 'now' };

// 29.11: Run and Customer have no state tabs any more (Launch → START → Live run; a customer opens from the board,
// the receipt from the conversation). Proof keeps its section tabs.
export function SectionBar({ route, extra }: { route: Route; extra?: React.ReactNode }) {
  if (route.screen !== 'proof' && !extra) return null;
  return (
    <div className="secbar" role="toolbar" aria-label="Views of this section">
      {route.screen === 'proof' && (
        <>
          <Segmented label="Part" options={PROOF} value={route.state as never} onChange={(v) => go('proof', v)} />
          {SUB[route.state] && (
            <>
              <span className="secbar-sep" aria-hidden />
              <Segmented label="State" options={SUB[route.state]} value={(route.arg ?? SUB_DEFAULT[route.state]) as never} onChange={(v) => go('proof', route.state, v)} />
            </>
          )}
        </>
      )}
      {extra && <span className="secbar-extra">{extra}</span>}
    </div>
  );
}
