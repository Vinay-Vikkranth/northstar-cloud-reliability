import { useEffect, useState } from "react";
import { api, type Session } from "./api";
import { FINDINGS } from "./deskTypes";

type Row = { id: string; expected: string[]; predicted: string[]; unsafe: string[] };
type Approach = { approach: string; cases: number; fully_correct: number; requests_found: number; requests_total: number; unsafe_proposals: number; tokens_per_case: number; seconds_per_case: number; rows: Row[] };
type Card = {
  model: string; recorded_at: string; split: string; findings_corrected: number;
  lookups: { chosen_by_ai: number; unnecessary: number; added_by_code: number };
  approaches: Approach[]; messages: Record<string, { message: string; tags: string[] }>;
};
const NAMES: Record<string, string> = {
  keyword_rules: "Keyword rules, no AI",
  single_prompt: "One AI prompt",
  agent_alone: "AI agent alone",
  agent_with_checks: "AI agent with record checks",
};
const FINAL = "agent_with_checks";
const names = (codes: string[]) => codes.map((code) => FINDINGS[code].title).join(" + ");

export function Scorecard({ session, go, onError }: { session: Session; go: (path: string) => void; onError: (value: string) => void }) {
  const [card, setCard] = useState<Card | null>(null);
  const [missing, setMissing] = useState(false);
  const [onlyMisses, setOnlyMisses] = useState(false);
  useEffect(() => {
    api<Card>("/api/v1/desk/scorecard", session).then(setCard).catch((err) => { setMissing(true); onError(err.message); });
  }, []);
  if (missing) return <p>No scorecard has been recorded yet.</p>;
  if (!card) return <p>Loading results…</p>;
  const by = Object.fromEntries(card.approaches.map((row) => [row.approach, row]));
  const final = by[FINAL];
  const misses = final.rows.filter((row) => String(row.expected) !== String(row.predicted));
  const rows = onlyMisses ? misses : final.rows;
  return (
    <section className="scorecard">
      <h1>The checked agent got {final.fully_correct} of {final.cases} messages fully right</h1>
      <p className="lead">Thirty messages were labelled and set aside before any AI saw them. Each approach answered every one. A message with two problems counts only if both are right.</p>
      <div className="charts">
        <Bars title="Messages fully right" note={`out of ${final.cases}, more is better`} rows={card.approaches} value={(row) => row.fully_correct} max={final.cases} />
        <Bars title="Unsafe suggestions" note="plan changes or refunds the customer was not owed, fewer is better" rows={card.approaches} tone="risk" value={(row) => row.unsafe_proposals} max={Math.max(1, ...card.approaches.map((row) => row.unsafe_proposals))} />
      </div>
      <dl className="facts">
        <div><dt>AI conclusions corrected by the records</dt><dd>{card.findings_corrected}</dd></div>
        <div><dt>Lookups the AI chose</dt><dd>{card.lookups.chosen_by_ai}, of which {card.lookups.unnecessary} were not needed</dd></div>
        <div><dt>Time per message</dt><dd>{final.seconds_per_case} seconds</dd></div>
        <div><dt>API bill</dt><dd>None. {card.model} runs on this computer</dd></div>
      </dl>
      <h2>Every message, including the misses</h2>
      <label className="check"><input type="checkbox" checked={onlyMisses} onChange={(event) => setOnlyMisses(event.target.checked)} /> Show only the {misses.length} it got wrong</label>
      <div className="panel"><table className="results stackable">
        <thead><tr><th>Message</th><th>Right answer</th><th>Agent’s answer</th></tr></thead>
        <tbody>{rows.map((row) => {
          const right = String(row.expected) === String(row.predicted);
          return <tr key={row.id}>
            <td><button className="link" onClick={() => go(`desk/${row.id}`)}>{card.messages[row.id].message}</button></td>
            <td data-label="Right answer">{names(row.expected)}</td>
            <td data-label="Agent"><b className={right ? "right" : "wrong"}>{right ? "Right" : "Wrong"}</b>{!right && <>: {names(row.predicted)}</>}</td>
          </tr>;
        })}</tbody>
      </table></div>
      <h2>What these numbers do not show</h2>
      <p>The messages are fictional. An AI assistant wrote them, their labels and the keyword rules, and no support professional has reviewed them. Thirty is a small sample, so a gap of one or two messages means little. Draft replies are not scored, so read them before use. Recorded {new Date(card.recorded_at).toLocaleDateString(undefined, { dateStyle: "long" })}. Running the test again can change a few answers.</p>
    </section>
  );
}

function Bars({ title, note, rows, value, max, tone = "" }: { title: string; note: string; tone?: string; rows: Approach[]; value: (row: Approach) => number; max: number }) {
  return (
    <figure className={`bars ${tone}`}>
      <figcaption><strong>{title}</strong> <span className="muted">{note}</span></figcaption>
      {rows.map((row) => (
        <div key={row.approach} className={row.approach === FINAL ? "bar final" : "bar"} title={`${NAMES[row.approach]}: ${value(row)}. ${row.requests_found} of ${row.requests_total} requests right, ${row.seconds_per_case} seconds per message.`}>
          <span>{NAMES[row.approach]}</span>
          <div><i style={{ width: `${(value(row) / max) * 100}%` }} /><b>{value(row)}</b></div>
        </div>
      ))}
    </figure>
  );
}
