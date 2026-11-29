import type { ScreenId } from '../lib/store';

export interface Step { screen: ScreenId; state: string; arg?: string; title: string; say: string }

// The 3.5-minute demo, one step per key press. "say" is the line the presenter speaks (shown as the caption).
export const SCRIPT: Step[] = [
  { screen: 'run', state: 'title', title: 'Foresight', say: 'Not the most talkative sales agent. The one that thinks before it speaks, and can prove every sale.' },
  { screen: 'run', state: 'importing', title: 'Two inputs', say: 'A campaign and a lead base, both read from the organizers’ API. Prices are never typed by hand.' },
  { screen: 'run', state: 'ready', title: 'Three channels, one button', say: 'Call, WhatsApp and e-mail pass a smoke test. Then one button starts the run.' },
  { screen: 'run', state: 'running', title: 'The run', say: 'One agent works 25 synthetic customers. “Sold” means the organizer’s server confirmed an order, nothing less.' },
  { screen: 'customer', state: 'sold', arg: 'chat', title: 'One customer', say: 'Cem worries about flights and speakers. One context across call and WhatsApp, from objection to confirmed order.' },
  { screen: 'customer', state: 'sold', arg: 'grow', title: 'Before it speaks', say: 'Before each reply it plays 312 short futures against a local copy of the sandbox customer. In real time that takes 6 milliseconds; here it is slowed down.' },
  { screen: 'customer', state: 'sold', arg: 'converge', title: 'Same customers, two moves', say: 'Offering now wins 18 percent of futures, answering first wins 41. Readiness is 0.46, below the line: the offer waits.' },
  { screen: 'customer', state: 'sold', arg: 'chosen', title: 'It answers honestly', say: 'It sends the honest answer about speakers, and predicts what Cem will say next.' },
  { screen: 'customer', state: 'sold', arg: 'offer', title: 'The moment', say: 'The prediction comes true: he asks for the price. Readiness crosses the line, so the one offer is spent now.' },
  { screen: 'customer', state: 'sold', arg: 'receipt', title: 'Proof', say: 'Every step leaves an ID on the organizer’s server. The order response is the proof of purchase.' },
  { screen: 'proof', state: 'guard', title: 'What the code refused', say: 'The model proposes words. Code checks every sentence: no invented price, no guarantee, no travel claims.' },
  { screen: 'proof', state: 'authority', title: 'Edge of authority', say: 'It is autonomous inside these lines. Eligibility, invoices, a request for a person: those become tasks in the organizers’ CRM.' },
  { screen: 'customer', state: 'optout', arg: 'silent', title: 'Silence is a move', say: 'When every future breaks consent, it sends nothing at all.' },
  { screen: 'proof', state: 'arena', title: 'It practises on itself', say: 'A second model invents hard customers. A lesson is kept only if the held-out score does not drop.' },
  { screen: 'proof', state: 'wall', title: 'Ready for the hidden six', say: '130 guesses at the hidden scenarios, each a test the agent passes before the jury runs theirs.' },
];
