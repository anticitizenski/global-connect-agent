// Proof (test): the same three ideas as the Proof page, rebuilt to be read without help (29.11, Max).
// Each section says in one line how to read it, then shows it moving. The live Proof page is untouched;
// this page opens from the "New (test)" tab of Proof (#/proof/test).
import { RulesTest } from './RulesTest';
import { AuthorityTest } from './AuthorityTest';
import { ArenaTest } from './ArenaTest';
import './proof-test.css';

const SECTIONS = [
  { id: 'rules', n: 1, title: 'The model writes, the code checks, the server decides', how: 'Read left to right: what the model wanted to say, the rule that stopped it, what the customer got instead.', C: RulesTest },
  { id: 'authority', n: 2, title: 'What the agent decides alone, and what it hands to a person', how: 'Each customer request drops to one side of the line. Left: the agent acts. Right: a person decides, the agent files a CRM task.', C: AuthorityTest },
  { id: 'arena', n: 3, title: 'It practises on harder customers every round', how: 'One round goes around the loop. A lesson is kept only if a held-out set of customers does not get worse.', C: ArenaTest },
] as const;

export function ProofTest() {
  return (
    <div className="pt">
      {SECTIONS.map(({ id, n, title, how, C }) => (
        <section key={id} className="pt-sec" data-sec={id}>
          <header className="pt-head">
            <span className="pt-n">{n}</span>
            <div className="pt-titles">
              <h2 className="pt-title">{title}</h2>
              <p className="pt-how"><b>How to read</b>{how}</p>
            </div>
          </header>
          <div className="pt-body"><C /></div>
        </section>
      ))}
    </div>
  );
}
