import { NAME } from "./brand";

const STEPS = [
  ["AI", "Reads the message", "Finds each separate request and quotes it."],
  ["AI", "Looks things up", "Chooses which records to open. It can only read."],
  ["AI", "Gives its answer", "Picks a finding and cites the evidence it saw."],
  ["Code", "Checks the records", "Compares the answer with the records. If they differ, the records win."],
  ["Person", "Approves", "A second person approves the exact change, or refuses it."],
  ["Code", "Repairs and confirms", "Applies the change once, then reads both systems again."],
];

export function Guide() {
  return (
    <article className="guide">
      <h1>AI for the reading, code for the deciding</h1>
      <p className="lead">Customers rarely describe a problem clearly, and a language model is good at working out what they mean. It is much less reliable at judging account records. {NAME} gives each job to whoever does it well.</p>
      <ol className="flow">
        {STEPS.map(([who, title, text]) => <li key={title} className={who.toLowerCase()}><span className="who-does">{who}</span><b>{title}</b><p>{text}</p></li>)}
      </ol>
      <div className="columns">
        <section>
          <h2>Why the check matters</h2>
          <p>In the test, the AI on its own suggested a plan change or refund the customer was not owed on 5 occasions across 30 messages. With the record check there were none. Results shows every message.</p>
        </section>
        <section>
          <h2>When a reply gets lost</h2>
          <p>An error does not prove a change failed. Before sending anything again, {NAME} asks the support system for the receipt. If the change was saved, it stops there.</p>
        </section>
        <section>
          <h2>What is real here</h2>
          <p>The AI model, database, queue, approvals and repairs really run. The customers, messages and charges are fictional. Nothing here shows real customers or business savings.</p>
        </section>
      </div>
    </article>
  );
}
