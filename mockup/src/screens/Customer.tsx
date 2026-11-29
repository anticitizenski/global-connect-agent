import { go, type Route } from '../lib/store';
import { Lead } from './Lead';
import { Foresight } from './Foresight';
import { Receipt } from './Receipt';

/** One customer: the conversation, and from it the decision behind a reply ("Why?") or the receipt. */
export function Customer({ route }: { route: Route }) {
  const story = route.state;
  const view = route.arg ?? 'chat';
  const back = () => go('customer', story, 'chat');
  if (view === 'chat') return <Lead route={{ screen: 'customer', state: story }} />;
  // TEST: the same conversation, with "Why this reply?" opening a side panel
  if (view === 'panel') return <Lead route={{ screen: 'customer', state: story }} panel />;
  if (view === 'receipt') {
    const r = story === 'human' ? 'human' : story === 'optout' ? 'untouched' : 'sold';
    return <Receipt route={{ screen: 'customer', state: r }} onBack={back} />;
  }
  return <Foresight route={{ screen: 'customer', state: view }} onBack={back} />;
}
