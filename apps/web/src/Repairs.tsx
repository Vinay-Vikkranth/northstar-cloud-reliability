import { useEffect, useState } from "react";
import { ageLabel, api, type Session } from "./api";

type Incident = { id: string; title: string; state: string; severity: string; account: string; owner: string; age_seconds: number };

export const STATES: Record<string, string> = {
  AWAITING_APPROVAL: "Waiting for approval",
  OPEN: "Not checked yet",
  INVESTIGATING: "Checking",
  EXECUTING: "Repairing",
  VERIFYING: "Confirming",
  NEEDS_INFORMATION: "Needs information",
  ESCALATED: "Needs an engineer",
  RESOLVED: "Resolved",
};
const ORDER = Object.keys(STATES);

export function Repairs({ session, go, onError }: { session: Session; go: (path: string) => void; onError: (value: string) => void }) {
  const [state, setState] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ items: Incident[]; counts: Record<string, number> } | null>(null);
  async function load(nextState = state) {
    try {
      const params = new URLSearchParams();
      if (nextState) params.set("state", nextState);
      if (q) params.set("q", q);
      setData(await api(`/api/v1/incidents?${params}`, session));
      onError("");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not load repairs");
    }
  }
  useEffect(() => { load(); }, [session.workspaceId]);
  const rows = [...(data?.items ?? [])].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  return (
    <section className="stack">
      <div className="page-head">
        <div>
          <h1>Repairs</h1>
          <p className="lead">Customers whose plan differs between the CRM and support. An operator checks the facts and a different person approves the change.</p>
        </div>
        <form className="row" onSubmit={(event) => { event.preventDefault(); load(); }}>
          <select aria-label="Filter by state" value={state} onChange={(event) => { setState(event.target.value); load(event.target.value); }}>
            <option value="">Every state</option>
            {ORDER.map((key) => <option key={key} value={key}>{STATES[key]}</option>)}
          </select>
          <input aria-label="Search repairs" type="search" placeholder="Search customers" value={q} onChange={(event) => setQ(event.target.value)} />
          <button className="secondary" type="submit">Search</button>
        </form>
      </div>
      {!data ? <p>Loading repairs…</p> : rows.length === 0 ? <p className="card">No repairs match. Start one from a message in the inbox.</p> : (
        <div className="panel"><table className="stackable">
          <thead><tr><th>Customer</th><th>Status</th><th>Severity</th><th>Owner</th><th>Age</th></tr></thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.id} className="buttonish" tabIndex={0} onClick={() => go(`incidents/${item.id}`)} onKeyDown={(event) => { if (event.key === "Enter") go(`incidents/${item.id}`); }}>
                <td><strong>{item.account}</strong><div className="muted">{item.title}</div></td>
                <td data-label="Status"><span className={`chip ${item.state === "AWAITING_APPROVAL" ? "approve" : item.state === "RESOLVED" ? "explain" : ""}`}>{STATES[item.state] ?? item.state}</span></td>
                <td data-label="Severity">{item.severity}</td>
                <td data-label="Owner">{item.owner}</td>
                <td data-label="Age">{ageLabel(item.age_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </section>
  );
}
