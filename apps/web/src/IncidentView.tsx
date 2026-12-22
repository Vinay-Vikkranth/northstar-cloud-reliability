import { useEffect, useRef, useState } from "react";
import { ageLabel, api, can, type Session } from "./api";
import { Stages, type Stage } from "./brand";
import { STATES } from "./Repairs";
import { RecoveryStory, type Story } from "./RecoveryStory";

type ObservedRecord = {
  status: string | null;
  plan: string | null;
  raw_plan?: string | null;
  revision: number | null;
  observed_at: string;
};

type PastRun = {
  investigation_id: string;
  state: string;
  started_at: string;
  cause: string | null;
  next_action: string | null;
  before: string | null;
  after: string | null;
  decision_state: string | null;
  repair_state: string | null;
  verification_outcome: string | null;
};

type IncidentDetail = {
  id: string;
  state: string;
  severity: string;
  account: string;
  owner: string;
  age_seconds: number;
  description: string;
  problem: string;
  investigation: { id: string; state: string; mode: string; provider: string; model: string | null; started_at: string } | null;
  records: { source: ObservedRecord | null; destination: ObservedRecord | null };
  diagnosis: {
    cause: string;
    next_action: string;
    certainty: string;
    certainty_note: string;
    limitations: string;
    observations: string[];
    competing_explanations: { cause: string; reason: string }[];
  } | null;
  proposal: {
    id: string;
    account: string;
    field: string;
    before: string;
    after: string;
    proposal_hash: string;
    decision_state: string;
    expires_at: string;
    approvals: { decision: string; reason: string }[];
  } | null;
  repair_state: string | null;
  verification: { outcome: string; limits: string; mismatch: boolean } | null;
  recovery: Story | null;
  history: PastRun[];
  history_total: number;
};

const LABELS: Record<string, string> = {
  missing_update: "Support never received the latest CRM plan",
  duplicate_event: "A repeated sync event; the plans already match",
  out_of_order_event: "An old sync event arrived late; the plans already match",
  rate_limited: "A system limited our requests",
  access_missing: "The CRM refused access",
  dependency_outage: "A required system was unavailable",
  mapping_mismatch: "The CRM plan has no approved mapping",
  no_mismatch: "The plans already match",
  ambiguous_identity: "No single customer link for this report",
  insufficient_evidence: "Not enough evidence to decide",
  contradictory_evidence: "The records contradict each other",
};

const NEXT_STEPS: Record<string, string> = {
  retry_later: "Wait for the affected system to recover, then investigate again.",
  reconnect: "Ask someone with CRM access to reconnect it, then investigate again.",
  correct_mapping: "Agree which plan this CRM value means and add that mapping, then investigate again. Do not guess the plan.",
  request_mapping: "Link this report to one CRM customer and one support account, then investigate again.",
  escalate: "Hand this to an engineer with the evidence below. No automatic change is safe here.",
};

// Matches the server's minimum in DecisionIn.
const REASON_MIN = 3;

const READ_PROBLEMS: Record<string, string> = {
  unauthorized: "Access was refused, so no plan was read.",
  rate_limited: "The system limited our requests, so no plan was read.",
  unavailable: "The system was unavailable, so no plan was read.",
  timeout: "The system did not answer in time, so no plan was read.",
  missing_field: "The record has no plan field.",
  malformed: "The record could not be read.",
};

function label(code: string | null | undefined): string {
  if (!code) return "Not recorded";
  return LABELS[code] || code.replaceAll("_", " ").toLowerCase();
}

function headline(item: IncidentDetail): string {
  const { proposal } = item;
  if (item.state === "INVESTIGATING") return "Reading both systems now. Nothing has been concluded yet.";
  if (item.state === "EXECUTING") return "The approved change is being applied.";
  if (item.state === "VERIFYING") return "The change was accepted. Both systems are being read again to confirm it.";
  if (proposal && item.verification?.outcome === "verified") {
    const change = `The support plan was changed from ${proposal.before} to ${proposal.after}, and a fresh read confirmed it.`;
    return item.state === "RESOLVED" ? change : `This case was reopened. Last time: ${change}`;
  }
  if (item.investigation?.state === "CANCELLED") return "The last investigation was cancelled. No change was made by it.";
  return item.problem || item.description;
}

function nextStep(item: IncidentDetail, roles: string[], expired: boolean): string {
  switch (item.state) {
    case "OPEN":
      return can(roles, "operator") ? "Start an investigation to read both systems." : "Waiting for an operator to investigate.";
    case "INVESTIGATING":
      return "Wait for the investigation to finish. This page updates by itself.";
    case "AWAITING_APPROVAL":
      if (expired) return "This proposal has expired. An operator must investigate again to get current facts.";
      return can(roles, "approver") ? "Check the evidence, then approve or reject this exact change." : "Waiting for an approver to review the proposed change.";
    case "EXECUTING":
    case "VERIFYING":
      return "Do not retry. The worker recovers by itself, using the destination's receipt.";
    case "RESOLVED":
      return can(roles, "operator") ? "Nothing further. Reopen the case if the customer still sees a problem." : "Nothing further. An operator can reopen the case if the customer still sees a problem.";
    default:
      if (item.proposal?.decision_state === "rejected") return "The change was rejected. Resolve the approver's concern, then investigate again.";
      if (item.repair_state === "FAILED") return "The repair stopped before it was verified. Investigate again to get current facts.";
      if (item.repair_state === "ESCALATED") return "The repair could not be confirmed. Compare both systems by hand before trying another change.";
      return NEXT_STEPS[item.diagnosis?.next_action ?? ""] || "Investigate again to collect current evidence.";
  }
}

function stages(item: IncidentDetail): Stage[] {
  const verified = item.verification?.outcome === "verified";
  const decision = item.proposal?.decision_state;
  const stopped = ["FAILED", "ESCALATED"].includes(item.repair_state ?? "");
  const running = item.state === "INVESTIGATING";
  return [
    { label: "Check", state: running ? "now" : item.diagnosis ? "done" : "todo", detail: running ? "Reading both" : item.diagnosis ? "Both read" : "Not started" },
    { label: "Approve", state: decision === "approved" ? "done" : decision === "rejected" ? "bad" : item.state === "AWAITING_APPROVAL" ? "now" : "todo", detail: decision === "approved" ? "Approved" : decision === "rejected" ? "Rejected" : item.state === "AWAITING_APPROVAL" ? "Needs a person" : undefined },
    { label: "Repair", state: verified || item.state === "VERIFYING" ? "done" : stopped ? "bad" : item.state === "EXECUTING" ? "now" : "todo", detail: verified ? "Applied" : stopped ? "Stopped" : undefined },
    { label: "Confirm", state: verified ? "done" : item.state === "VERIFYING" ? "now" : "todo", detail: verified ? "Read again" : undefined },
  ];
}

function RecordCard({ title, record, running }: { title: string; record: ObservedRecord | null; running: boolean }) {
  let body = <p className="muted">{running ? "Not read yet." : "Not read by this investigation."}</p>;
  if (record) {
    const plan = record.plan ? (
      <p className="plan">{record.plan}</p>
    ) : record.status === "unmapped" ? (
      <p><span className="plan">{record.raw_plan ?? "Empty"}</span> has no approved mapping.</p>
    ) : (
      <p>{READ_PROBLEMS[record.status ?? ""] || "No plan was read."}</p>
    );
    body = (
      <>
        {plan}
        <p className="muted">
          {record.revision != null && `Revision ${record.revision}. `}Read {new Date(record.observed_at).toLocaleString()}.
        </p>
      </>
    );
  }
  return <div><strong>{title}</strong>{body}</div>;
}

function History({ item }: { item: IncidentDetail }) {
  if (item.history_total === 0) return null;
  return (
    <section className="card" aria-labelledby="history-heading">
      <h2 id="history-heading">Earlier investigations</h2>
      <p className="muted">
        Read only. These describe the past and do not apply to the current investigation.
        {item.history_total > item.history.length && ` Showing the latest ${item.history.length} of ${item.history_total}.`}
      </p>
      <div className="ops-table">
        <table>
          <thead><tr><th>Started</th><th>Finding</th><th>Proposed change</th><th>Outcome</th></tr></thead>
          <tbody>
            {item.history.map((run) => (
              <tr key={run.investigation_id}>
                <td>{new Date(run.started_at).toLocaleString()}</td>
                <td>{run.cause ? label(run.cause) : run.state === "CANCELLED" ? "Cancelled before a finding" : "No finding"}</td>
                <td>{run.before ? `${run.before} → ${run.after}` : "None"}</td>
                <td>
                  {run.verification_outcome
                    ? run.verification_outcome.replaceAll("_", " ")
                    : run.repair_state
                      ? `repair ${run.repair_state.replaceAll("_", " ").toLowerCase()}`
                      : run.decision_state ?? "No change"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function IncidentView({ session, id, roles, onError, onBack }: {
  session: Session;
  id: string;
  roles: string[];
  onError: (value: string) => void;
  onBack: () => void;
}) {
  const [item, setItem] = useState<IncidentDetail | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // Kept apart from load errors: the poll clears those every two seconds.
  const [actionError, setActionError] = useState("");
  const latest = useRef(0);

  async function load() {
    const request = ++latest.current;
    try {
      const value = await api<IncidentDetail>(`/api/v1/incidents/${id}`, session);
      if (request !== latest.current) return;
      setItem(value);
      onError("");
    } catch (err) {
      if (request === latest.current) onError(err instanceof Error ? err.message : "Incident not available");
    }
  }
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 2000);
    return () => {
      window.clearInterval(timer);
      latest.current++;
    };
  }, [id, session.workspaceId]);

  async function act(path: string, body: unknown = {}) {
    setBusy(true);
    setActionError("");
    try {
      await api(path, session, { method: "POST", body: JSON.stringify(body) });
      setReason("");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed");
    } finally {
      await load();
      setBusy(false);
    }
  }

  if (!item) return <p>Loading repair…</p>;
  const { proposal, diagnosis, investigation, verification } = item;
  const verified = verification?.outcome === "verified";
  const running = item.state === "INVESTIGATING";
  const repairing = item.state === "EXECUTING" || item.state === "VERIFYING";
  const expired = proposal?.decision_state === "open" && new Date(proposal.expires_at).getTime() < Date.now();
  // The server checks all of this again. Hiding the buttons only avoids a certain refusal.
  const decidable = proposal?.decision_state === "open" && item.state === "AWAITING_APPROVAL" && !expired;
  const operator = can(roles, "operator");
  const incidentPath = `/api/v1/incidents/${id}`;

  return (
    <article className="stack">
      <div>
        <button className="link" onClick={onBack}>All repairs</button>
        <h1 className="incident-title">{item.account}</h1>
        <p className="lead">{headline(item)}</p>
        <p className="muted">{STATES[item.state] ?? item.state}. Severity {item.severity}. Owner {item.owner}. Opened {ageLabel(item.age_seconds)} ago.</p>
      </div>

      <Stages label="Progress" items={stages(item)} />

      <section className="card next-step" aria-labelledby="next-heading">
        <h2 id="next-heading">What to do next</h2>
        <p>{nextStep(item, roles, expired)}</p>
        {actionError && <p className="error" role="alert">{actionError}</p>}
        {operator && (
          <div className="row">
            {!repairing && item.state !== "RESOLVED" && (
              <button className={investigation ? "secondary" : "primary"} disabled={busy} onClick={() => act(`${incidentPath}/investigate`)}>
                {running ? "Restart investigation" : investigation ? "Investigate again" : "Investigate"}
              </button>
            )}
            {(running || item.state === "AWAITING_APPROVAL") && (
              <button className="secondary" disabled={busy} onClick={() => act(`${incidentPath}/cancel`)}>Cancel</button>
            )}
            {item.state === "RESOLVED" && (
              <button className="secondary" disabled={busy} onClick={() => act(`${incidentPath}/reopen`)}>Reopen</button>
            )}
          </div>
        )}
      </section>

      {item.recovery && item.recovery.events.length > 1 && <RecoveryStory story={item.recovery} />}

      {investigation && (
        <section className="card" aria-labelledby="snapshot-heading">
          <h2 id="snapshot-heading">Investigation snapshot</h2>
          <p className="muted">
            {verified ? "Read before the repair. " : ""}Started {new Date(investigation.started_at).toLocaleString()} using{" "}
            {investigation.mode === "live" ? `the AI model ${investigation.model ?? investigation.provider}` : "fixed rules"}.
          </p>
          <div className="diff">
            <RecordCard title="CRM (source of truth)" record={item.records.source} running={running} />
            <RecordCard title="Support" record={item.records.destination} running={running} />
          </div>
          {diagnosis && (
            <>
              <h3>{label(diagnosis.cause)}</h3>
              <ul>{diagnosis.observations.map((line) => <li key={line}>{line}</li>)}</ul>
              {diagnosis.limitations && <p>Unknown or limited: {diagnosis.limitations}</p>}
              {diagnosis.competing_explanations.length > 0 && (
                <>
                  <p>Other explanations considered:</p>
                  <ul>{diagnosis.competing_explanations.map((other, index) => <li key={index}>{label(other.cause)}. {other.reason}</li>)}</ul>
                </>
              )}
              <p className="muted">
                Codes: <code>{diagnosis.cause}</code>, <code>{diagnosis.next_action}</code>. Evidence: {diagnosis.certainty}. {diagnosis.certainty_note}
              </p>
            </>
          )}
        </section>
      )}

      {investigation && !running && (
        <section className="card" aria-labelledby="proposal-heading">
          <h2 id="proposal-heading">Proposed change</h2>
          {proposal ? (
            <>
              <div className="diff">
                <div><strong>{proposal.account}, {proposal.field} {verified ? "before" : "when investigated"}</strong><p className="plan">{proposal.before}</p></div>
                <div><strong>{verified ? "Changed to" : "Would change to"}</strong><p className="plan">{proposal.after}</p></div>
              </div>
              {proposal.decision_state === "open" && (
                <p>{expired ? "Expired" : "Expires"} {new Date(proposal.expires_at).toLocaleString()}. Approval covers only this account, field and value.</p>
              )}
              {["cancelled", "superseded"].includes(proposal.decision_state) && <p>This proposal was {proposal.decision_state} and cannot be approved.</p>}
              {proposal.approvals.map((approval, index) => <p key={index}><strong>{approval.decision}</strong>: {approval.reason}</p>)}
              {decidable && (can(roles, "approver") ? (
                <form onSubmit={(event) => { event.preventDefault(); act(`/api/v1/proposals/${proposal.id}/approve`, { proposal_hash: proposal.proposal_hash, reason }); }}>
                  <label className="field">Reason for your decision
                    <textarea aria-label="Approval reason" minLength={REASON_MIN} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="What did you check?" required />
                  </label>
                  <div className="row">
                    <button className="primary" type="submit" disabled={busy}>Approve repair</button>
                    <button
                      className="danger"
                      type="button"
                      disabled={busy}
                      onClick={(event) => {
                        if (!event.currentTarget.form?.reportValidity()) return;
                        act(`/api/v1/proposals/${proposal.id}/reject`, { proposal_hash: proposal.proposal_hash, reason });
                      }}
                    >Reject</button>
                  </div>
                </form>
              ) : <p className="muted">Your role can inspect this change. An approver decides.</p>)}
            </>
          ) : <p>No change is proposed by this investigation.</p>}
        </section>
      )}

      {item.repair_state && (
        <section className="card" aria-labelledby="result-heading">
          <h2 id="result-heading">{verified ? "Verified result" : "Repair result"}</h2>
          <p>Repair verified: {verified ? "yes, a fresh read matched the approved plan" : verification ? `no (${verification.outcome.replaceAll("_", " ")})` : "not yet"}.</p>
          <p>Incident resolved: {item.state === "RESOLVED" ? "yes" : "no"}.</p>
          {verification && <p>{verification.limits}</p>}
          <p className="muted">Repair state {item.repair_state}.</p>
        </section>
      )}

      <History item={item} />
    </article>
  );
}
