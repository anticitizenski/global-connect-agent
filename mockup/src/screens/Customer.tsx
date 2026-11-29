import { go, usePresenting, type Route } from '../lib/store';
import { useMode, useLive, getLastLead } from '../lib/live';
import { Lead, type Open } from './Lead';
import { Receipt } from './Receipt';
import { LiveLead } from './LiveLead';

/**
 * One customer: the conversation (with the "Why" side panel) and the receipt.
 * The old Futures / Compare / Reply / Offer / Silence addresses open the conversation with the panel on that step.
 */
const OPEN: Record<string, Open> = {
  grow: { turn: 0, step: 0 }, converge: { turn: 0, step: 1 }, chosen: { turn: 0, step: 2 }, offer: { turn: 1, step: 2 }, silent: { silence: true },
};

export function Customer({ route }: { route: Route }) {
  const story = route.state;
  const view = route.arg ?? 'chat';
  const mode = useMode();
  const { feed } = useLive();
  const presenting = usePresenting();
  // a live customer (opened from the live board or the decision feed) is addressed by its lead id
  if (/^lead_/.test(story)) return <LiveLead id={story} />;
  // the Customer button on a live console opens a live customer (the last one opened, else the newest), not the sample
  if (mode === 'live' && !presenting) {
    const id = getLastLead() ?? feed[0]?.lead_id;
    if (id) return <LiveLead id={id} />;
  }
  const back = () => go('customer', story, 'chat');
  if (view === 'receipt') {
    const r = story === 'human' ? 'human' : story === 'optout' ? 'untouched' : 'sold';
    return <Receipt route={{ screen: 'customer', state: r }} onBack={back} />;
  }
  const open = OPEN[view];
  return <Lead key={view} route={{ screen: 'customer', state: view === 'silent' ? 'optout' : story }} open={open} />;
}
