import { person } from "./brand";

export type StoryEvent = { at: string; kind: string; by?: string; reason?: string | null; http_status?: number | null };

export type Proof = {
  writes_before: number | null;
  writes_after: number | null;
  confirmed_writes: number | null;
  revision_before: number | null;
  revision_after: number | null;
  requests_sent: number;
  receipt: string | null;
  source_unchanged: boolean;
  attribution: "confirmed" | "uncertain";
  trace_id: string | null;
};

export type Story = { events: StoryEvent[]; proof: Proof | null };

const AMBIGUOUS = ["server_error", "no_reply"];

function describe(event: StoryEvent): [title: string, detail: string] {
  const reason = event.reason ? `“${event.reason}”` : "";
  switch (event.kind) {
    case "proposed": return ["Change proposed", "Based on fresh reads of both systems. Nothing was written."];
    case "approved": return [`Approved by ${person(event.by)}`, reason];
    case "rejected": return [`Rejected by ${person(event.by)}`, reason];
    case "accepted": return ["Support accepted the change", "The reply arrived normally."];
    case "server_error": return [`Support answered with an error${event.http_status ? ` (HTTP ${event.http_status})` : ""}`, "The change was sent, so it may or may not have been saved. Sending it again blindly would be unsafe."];
    case "no_reply": return ["No reply arrived", "The connection failed or timed out, so the change may or may not have been saved."];
    case "receipt_found": return ["Receipt found", "Support had already saved this exact change, so it was not sent again."];
    case "rate_limited": return ["Support asked us to slow down", "The change was not saved."];
    case "conflict": return ["Support refused the change", "The account had changed since the approval."];
    case "refused": return ["Support refused the change", ""];
    case "retry_scheduled": return ["Another try was scheduled", "It rechecks both records first."];
    case "outcome_unknown": return ["Outcome still unknown", "No receipt could be confirmed. A person must compare the systems."];
    case "stopped": return ["Repair stopped", event.reason ? `Reason: ${event.reason}.` : ""];
    case "verified": return ["Both systems read again", "The CRM is unchanged and support shows the approved plan."];
    case "not_verified": return ["The result could not be verified", event.reason ?? ""];
    default: return [event.kind.replaceAll("_", " "), event.reason ?? ""];
  }
}

function change(before: number | null, after: number | null): string {
  return `${before ?? "unknown"} → ${after ?? "unknown"}`;
}

export function RecoveryStory({ story }: { story: Story }) {
  const { events, proof } = story;
  const recovered = events.some((event) => event.kind === "receipt_found") && events.some((event) => AMBIGUOUS.includes(event.kind));
  return (
    <section className="card" aria-labelledby="story-heading">
      <h2 id="story-heading">What happened</h2>
      {recovered && <p className="ok">The error was misleading: support had saved the change. Deskcheck found the receipt and did not send it again.</p>}
      <ol className="timeline">
        {events.map((event, index) => {
          const [title, detail] = describe(event);
          return (
            <li key={index} className={AMBIGUOUS.includes(event.kind) || ["stopped", "not_verified", "outcome_unknown"].includes(event.kind) ? "doubt" : undefined}>
              <strong>{title}</strong> <time className="muted" dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
              {detail && <p>{detail}</p>}
            </li>
          );
        })}
      </ol>
      {proof && (
        <>
          <h3>{proof.attribution === "confirmed" ? "Proof that this repair changed the record exactly once" : "It is not certain which change produced this result"}</h3>
          {proof.attribution === "uncertain" && <p>The receipt, write count and revision do not all agree with a single change from this repair. Compare both systems by hand.</p>}
          <dl className="facts">
            <div><dt>Writes to this account</dt><dd>{change(proof.writes_before, proof.writes_after)}</dd></div>
            <div><dt>Support revision</dt><dd>{change(proof.revision_before, proof.revision_after)}</dd></div>
            <div><dt>Change requests recorded</dt><dd>{proof.requests_sent}</dd></div>
            <div><dt>CRM record</dt><dd>{proof.source_unchanged ? "Unchanged" : "Changed or unread"}</dd></div>
            <div><dt>Receipt</dt><dd>{proof.receipt ? <code>{proof.receipt}</code> : "None found"}</dd></div>
            <div><dt>Trace ID</dt><dd>{proof.trace_id ? <code>{proof.trace_id}</code> : "Not recorded"}</dd></div>
          </dl>
        </>
      )}
    </section>
  );
}
