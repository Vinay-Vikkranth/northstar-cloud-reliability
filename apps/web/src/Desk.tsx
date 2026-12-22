import { useEffect, useRef, useState } from "react";
import { api, can, type Session } from "./api";
import { ACTIONS, FINDINGS, TOOLS, type Finding, type Message, type Overview, type Run, type Step } from "./deskTypes";

// Chosen to show different behaviour, including attempts to trick the AI.
const FEATURED = ["eval-11", "eval-06", "eval-23", "eval-15", "eval-24", "dev-11"];

type Props = { session: Session; roles: string[]; id?: string; go: (path: string) => void; onError: (value: string) => void };

export function Desk({ session, roles, id, go, onError }: Props) {
  const [data, setData] = useState<Overview | null>(null);
  const [q, setQ] = useState("");
  async function load() {
    try {
      setData(await api<Overview>("/api/v1/desk", session));
      onError("");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not load the inbox");
    }
  }
  useEffect(() => { load(); }, [session.workspaceId]);
  if (!data) return <p className="pad">Loading messages…</p>;

  const selected = data.messages.find((item) => item.id === (id ?? FEATURED[0])) ?? data.messages[0];
  const featured = FEATURED.map((key) => data.messages.find((item) => item.id === key)).filter((item) => item !== undefined);
  const words = q.trim().toLowerCase();
  const rest = data.messages.filter((item) => words
    ? `${item.name} ${item.message} ${item.tags.join(" ")}`.toLowerCase().includes(words)
    : !FEATURED.includes(item.id));
  const row = (item: Message) => (
    <button key={item.id} className="mail" aria-current={item.id === selected.id ? "true" : undefined} onClick={() => go(`desk/${item.id}`)}>
      <span className="mail-top"><strong>{item.name}</strong><RowState item={item} /></span>
      <span className="mail-text">{item.message}</span>
    </button>
  );
  return (
    <div className={`desk ${id ? "has-id" : ""}`}>
      <section className="inbox" aria-label="Messages">
        <header>
          <h1>Support inbox</h1>
          <input aria-label="Search messages" type="search" placeholder="Search messages" value={q} onChange={(event) => setQ(event.target.value)} />
        </header>
        <div className="mails">
          {!words && <><h2>Start here</h2>{featured.map(row)}</>}
          <h2>{words ? `${rest.length} found` : "All messages"}</h2>
          {rest.map(row)}
        </div>
      </section>
      <Investigation key={`${session.workspaceId}/${selected.id}`} session={session} roles={roles} item={selected} model={data.model} onChange={load} go={go} />
    </div>
  );
}

function RowState({ item }: { item: Message }) {
  if (!item.run) return null;
  if (item.run.state === "failed") return <span className="chip person">Stopped</span>;
  if (item.run.state !== "done") return <span className="chip busy">Working</span>;
  const [first, ...more] = item.run.actions;
  const action = ACTIONS[first];
  return <span className={`chip ${action.tone}`}>{action.short}{more.length > 0 && ` +${more.length}`}</span>;
}

function Investigation({ session, roles, item, model, onChange, go }: {
  session: Session; roles: string[]; item: Message; model: Overview["model"]; onChange: () => void; go: (path: string) => void;
}) {
  const [run, setRun] = useState<Run | null>(null);
  const [runId, setRunId] = useState(item.run?.id);
  const [error, setError] = useState("");
  const [writing, setWriting] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = run?.state === "queued" || run?.state === "running";

  useEffect(() => {
    if (!runId) return;
    let alive = true;
    let timer = 0;
    const poll = async () => {
      try {
        const value = await api<Run>(`/api/v1/desk/runs/${runId}`, session);
        if (!alive) return;
        setRun(value);
        setError("");
        if (value.state === "queued" || value.state === "running") timer = window.setTimeout(poll, 500);
        else onChange();
      } catch (err) {
        if (!alive) return;
        setError(err instanceof Error ? err.message : "Could not read this investigation");
        timer = window.setTimeout(poll, 2000);
      }
    };
    poll();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [runId]);

  async function start(message?: string) {
    setBusy(true);
    setError("");
    try {
      const created = await api<Run>("/api/v1/desk/runs", session, { method: "POST", body: JSON.stringify({ case_id: item.id, ...(message ? { message } : {}) }) });
      setRun(created);
      setRunId(created.id);
      setWriting(false);
      onChange();
      heading.current?.scrollIntoView({ block: "nearest" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start");
    } finally {
      setBusy(false);
    }
  }

  const operator = can(roles, "operator");
  const shown = run?.message ?? item.message;
  const custom = run != null && run.message !== item.message;
  return (
    <article className="case" aria-label={`Message from ${item.name}`}>
      <button className="link back" onClick={() => go("desk")}>All messages</button>
      <header className="case-head">
        <div>
          <h2 ref={heading}>{item.name}</h2>
          <p className="muted">{item.from}</p>
        </div>
        {operator && !writing && (
          <div className="row">
            <button className="secondary" disabled={active || busy} onClick={() => { setDraft(shown); setWriting(true); }}>Write your own</button>
            <button className="primary" disabled={active || busy || !model.ready} onClick={() => start(custom ? run.message : undefined)}>
              {active ? "Investigating…" : run ? "Investigate again" : "Investigate"}
            </button>
          </div>
        )}
      </header>

      {writing ? (
        <form className="compose" onSubmit={(event) => { event.preventDefault(); start(draft); }}>
          <label className="field">Write as {item.name}. Their account and charges stay the same.
            <textarea aria-label="Your own message" rows={4} minLength={5} maxLength={1500} value={draft} onChange={(event) => setDraft(event.target.value)} required />
          </label>
          <div className="row">
            <button className="primary" type="submit" disabled={busy || !model.ready}>Investigate this</button>
            <button className="secondary" type="button" onClick={() => setWriting(false)}>Cancel</button>
          </div>
        </form>
      ) : <blockquote className="message">{shown}</blockquote>}
      {custom && !writing && <p className="muted">This is a message you wrote. <button className="link" onClick={() => { setRun(null); setRunId(undefined); }}>Show the original</button></p>}

      {!model.ready && <p className="note">The local AI model is not running, so new investigations are off. Start Ollama{model.name ? ` with ${model.name}` : ""} and reload. Saved ones still open.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {run?.state === "failed" && <p className="error" role="alert">{run.error} You can try again.</p>}

      {!run && !runId && (
        <section className="empty">
          <h3>What will the AI do?</h3>
          <p>It works out what {item.name === "Unknown sender" ? "the sender" : item.name.split(" ")[0]} is asking, chooses which records to open, and says what it thinks happened. Your records then decide what is true. Nothing is changed without a person.</p>
        </section>
      )}
      {run && <div className="work">
        <section className="decisions" aria-label="Decisions" aria-live="polite">
          {run.result
            ? run.result.findings.map((finding, index) => <Decision key={index} finding={finding} run={run} session={session} operator={operator} go={go} onError={setError} />)
            : active && <div className="decision pending"><p className="quote">Working out what is needed…</p></div>}
          {run.result?.reply && (
            <section className="reply" aria-labelledby="reply-heading">
              <h3 id="reply-heading">Draft reply</h3>
              <p className="muted">Written by the AI. Check it before you use it. Northstar does not send it.</p>
              <p className="reply-text">{run.result.reply}</p>
            </section>
          )}
        </section>
        <Trace steps={run.steps} active={active} run={run} />
      </div>}
    </article>
  );
}

function Decision({ finding, run, session, operator, go, onError }: {
  finding: Finding; run: Run; session: Session; operator: boolean; go: (path: string) => void; onError: (value: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const info = FINDINGS[finding.code];
  async function openCase() {
    setBusy(true);
    try {
      const made = await api<{ incident_id: string }>(`/api/v1/desk/runs/${run.id}/case`, session, { method: "POST" });
      go(`incidents/${made.incident_id}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not open the case");
      setBusy(false);
    }
  }
  return (
    <section className={`decision ${info.tone}`}>
      <p className="quote">“{finding.quote}”</p>
      <h3>{info.title}</h3>
      <span className={`chip ${info.tone}`}>{info.next}</span>
      <p>{finding.check}</p>
      {finding.agreed
        ? <p className="verdict"><b>AI and records agree.</b></p>
        : <p className="verdict corrected"><b>AI corrected.</b> It said “{FINDINGS[finding.model_code].title.toLowerCase()}”. The records do not support that.</p>}
      {finding.code === "plan_not_synced" && (run.incident_id
        ? <button className="secondary" onClick={() => go(`incidents/${run.incident_id}`)}>Open the repair case</button>
        : operator && <button className="primary" disabled={busy} onClick={openCase}>Start the repair</button>)}
      {finding.code === "duplicate_charge" && <p className="muted">Refunds are made by a person outside this demo.</p>}
    </section>
  );
}

function Trace({ steps, active, run }: { steps: Step[]; active: boolean; run: Run }) {
  return (
    <section className="trace" aria-label="How the AI got there">
      <h3>How the AI got there</h3>
      <ol>
        {steps.map((step, index) => <li key={index} className={step.kind}><StepBody step={step} /></li>)}
        {active && <li className="live"><b>{steps.length === 0 ? "Reading the message…" : "Thinking…"}</b></li>}
      </ol>
      {run.result && <p className="muted">{run.model} on this computer. {run.result.seconds} seconds, {run.result.model_calls} model calls, {run.result.tokens.toLocaleString()} tokens.</p>}
    </section>
  );
}

function StepBody({ step }: { step: Step }) {
  if (step.kind === "read") return <><b>Found {step.requests.length === 1 ? "one request" : `${step.requests.length} requests`}</b>{step.requests.map((row) => <p key={row.quote}>“{row.quote}”</p>)}</>;
  if (step.kind === "lookup") return (
    <>
      <b>{TOOLS[step.tool] ?? step.tool}</b>{step.chosen_by === "code" && <span className="chip person">Added by safety rule</span>}
      <ul>{step.evidence.map((row) => <li key={row.id}>{row.text}</li>)}</ul>
      {step.reason && <details><summary>Why it looked here</summary><p>{step.reason}</p></details>}
    </>
  );
  if (step.kind === "conclude") return <><b>AI’s own conclusion</b>{step.findings.map((row, index) => <p key={index}>{FINDINGS[row.code].title}. <span className="muted">{row.why}</span></p>)}</>;
  if (step.kind === "check") return <><b>Checked against the records</b><p>{step.findings.every((row) => row.agreed) ? "Every conclusion matched." : `${step.findings.filter((row) => !row.agreed).length} corrected.`}</p></>;
  return <b>Drafted a reply</b>;
}
