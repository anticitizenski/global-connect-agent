import { go, type Route } from '../lib/store';
import { Segmented } from './Segmented';

// Every state of every section is one click away here; the presenter is no longer the only way in.
const RUN = [
  { value: 'idle', label: 'Launch' }, { value: 'importing', label: 'Import' },
  { value: 'ready', label: 'Ready' }, { value: 'running', label: 'Live run' }, { value: 'done', label: 'Done' },
  { value: 'ratelimit', label: 'Rate limit' }, { value: 'apichange', label: 'API change' },
] as const;
const STORIES = [
  { value: 'sold', label: 'Sold' }, { value: 'think', label: 'Thinking' }, { value: 'optout', label: 'Opt-out' },
  { value: 'human', label: 'Human gate' }, { value: 'mixed', label: 'TR ↔ EN' },
] as const;
const VIEWS = [
  { value: 'chat', label: 'Conversation' }, { value: 'panel', label: 'Panel (test)' }, { value: 'grow', label: 'Futures' }, { value: 'converge', label: 'Compare' },
  { value: 'chosen', label: 'Reply' }, { value: 'offer', label: 'Offer' }, { value: 'silent', label: 'Silence' }, { value: 'receipt', label: 'Receipt' },
] as const;
const PROOF = [
  { value: 'guard', label: 'Rules' }, { value: 'authority', label: 'Edge of authority' }, { value: 'arena', label: 'Arena' }, { value: 'wall', label: '140 scenarios' },
] as const;
const SUB: Record<string, readonly { value: string; label: string }[]> = {
  authority: [{ value: 'map', label: 'Map' }, { value: 'live', label: 'Handoffs' }],
  arena: [{ value: 'round', label: 'Round' }, { value: 'accepted', label: 'Accepted' }, { value: 'rejected', label: 'Rejected' }],
  wall: [{ value: 'now', label: 'Now' }, { value: 'history', label: 'The evening' }],
};
const SUB_DEFAULT: Record<string, string> = { authority: 'map', arena: 'accepted', wall: 'now' };

export function SectionBar({ route }: { route: Route }) {
  return (
    <div className="secbar" role="toolbar" aria-label="Views of this section">
      {route.screen === 'run' && (
        <Segmented label="Run phase" options={RUN} value={route.state as never} onChange={(v) => go('run', v)} />
      )}
      {route.screen === 'customer' && (
        <>
          <Segmented label="Customer" options={STORIES} value={route.state as never} onChange={(v) => go('customer', v, route.arg)} />
          <span className="secbar-sep" aria-hidden />
          <Segmented label="View" options={VIEWS} value={(route.arg ?? 'chat') as never} onChange={(v) => go('customer', v === 'silent' ? 'optout' : v === 'receipt' && route.state === 'think' ? 'sold' : route.state, v)} />
        </>
      )}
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
    </div>
  );
}
