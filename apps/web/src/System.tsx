import { useEffect, useState } from "react";
import { api, can, type Session } from "./api";

export const TABS = [["operations", "Operations"], ["activity", "Activity"], ["connectors", "Connectors"], ["demo", "Demo controls"]] as const;

type Props = { name: string; session: Session; roles: string[]; go: (path: string) => void; onError: (value: string) => void };

/** The plumbing: useful to an engineer, not needed to handle a customer. */
export function System({ name, session, roles, go, onError }: Props) {
  return (
    <div className="stack">
      <nav className="tabs" aria-label="System">
        {TABS.map(([key, label]) => <button key={key} aria-current={name === key ? "page" : undefined} onClick={() => go(key)}>{label}</button>)}
      </nav>
      {name === "operations" && <Operations session={session} onError={onError} />}
      {name === "activity" && <Activity session={session} onError={onError} />}
      {name === "connectors" && <Connectors session={session} roles={roles} onError={onError} />}
      {name === "demo" && <Demo session={session} roles={roles} go={go} onError={onError} />}
    </div>
  );
}

type OpsJob = {id:string;kind:string;state:string;attempts:number;max_attempts:number;duration_ms:number|null;traceparent:string|null;lease_expires:string|null};
type OpsData = {counts:Record<string,number>;repair_states:Record<string,number>;completion_rate:number|null;p50_ms:number|null;p95_ms:number|null;terminal_jobs:number;duration_samples:number;expired_leases:number;limits:string;slo:{status:string;success_target:number;p95_target_ms:number};alerts:{code:string;severity:string;message:string}[];jobs:OpsJob[]};
function Operations({session,onError}:{session:Session;onError:(error:string)=>void}){
  const [data,setData]=useState<OpsData|null>(null);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{let alive=true;const load=()=>api<OpsData>("/api/v1/operations",session).then(value=>{if(alive)setData(value)}).catch(err=>{if(alive)onError(err instanceof Error?err.message:"Operations unavailable")});load();const timer=setInterval(load,5000);return()=>{alive=false;clearInterval(timer)}},[session.workspaceId,refresh]);
  if(!data)return <p>Loading operational observations…</p>;
  const metric=(label:string,value:string,detail:string)=><article className="card"><p className="muted">{label}</p><h2>{value}</h2><p>{detail}</p></article>;
  return <section><div className="row"><h1>Operations</h1><span className="pill">{data.slo.status.replaceAll("_"," ")}</span><button className="secondary" onClick={()=>setRefresh(refresh+1)}>Refresh</button></div>
    <p className="muted">Durable queue, lease recovery and release observations for this workspace.</p>
    <div className="grid">{metric("Terminal job success",data.completion_rate===null?"No samples":`${(data.completion_rate*100).toFixed(1)}%`,`${data.terminal_jobs} terminal jobs · objective 99%`)}{metric("Execution p95",data.p95_ms===null?"No samples":`${data.p95_ms.toFixed(1)} ms`,`p50 ${data.p50_ms?.toFixed(1)??"—"} ms · ${data.duration_samples} observations`)}{metric("Queue backlog",String((data.counts.pending??0)+(data.counts.leased??0)),`${data.counts.pending??0} pending · ${data.counts.leased??0} leased`)}{metric("Expired leases",String(data.expired_leases),`${data.counts.dead??0} dead letter jobs`)}</div>
    <h2>Alerts</h2>{data.alerts.length===0?<p>No queue alerts in the current observation. This is not a production availability guarantee.</p>:data.alerts.map(alert=><p className={alert.severity==="critical"?"error":"banner"} key={alert.code}>{alert.message}</p>)}
    <h2>Recent jobs</h2><div className="ops-table"><table><thead><tr><th>Job / kind</th><th>State / attempts</th><th>Duration</th><th>Trace context</th></tr></thead><tbody>{data.jobs.map(job=><tr key={job.id}><td><code>{job.id.slice(0,8)}</code><br/>{job.kind}</td><td>{job.state}<br/>{job.attempts}/{job.max_attempts}</td><td>{job.duration_ms===null?"—":`${job.duration_ms.toFixed(1)} ms`}</td><td><code title={job.traceparent??""}>{job.traceparent?job.traceparent.slice(3,35):"No incoming trace"}</code></td></tr>)}</tbody></table></div>
    <p className="muted">{data.limits}</p><p className="muted">A dead letter replay is an administrator API action with a required reason. Original approval and repair dispatch budgets are preserved. See the recovery runbook.</p></section>
}

function Activity({ session, onError }: { session: Session; onError: (value: string) => void }) {
  const [items, setItems] = useState<{ action: string; resource_type: string; at: string }[]>([]);
  useEffect(() => {
    api<{ items: { action: string; resource_type: string; at: string }[] }>("/api/v1/activity", session).then((body) => setItems(body.items)).catch((err) => onError(err.message));
  }, [session.workspaceId]);
  return (
    <section>
      <h1>Activity</h1>
      {items.length === 0 ? <p className="card">No audit events in this workspace yet.</p> : (
        <table><thead><tr><th>When</th><th>Action</th><th>Resource</th></tr></thead><tbody>
          {items.map((item, index) => <tr key={`${item.at}-${index}`}><td>{new Date(item.at).toLocaleString()}</td><td>{item.action}</td><td>{item.resource_type}</td></tr>)}
        </tbody></table>
      )}
    </section>
  );
}

function Connectors({ session, roles, onError }: { session: Session; roles: string[]; onError: (value: string) => void }) {
  const [items, setItems] = useState<Record<string, string>[]>([]);
  const [name, setName] = useState("HubSpot contacts");
  async function load() {
    try { setItems(await api("/api/v1/connectors", session)); } catch (err) { onError(err instanceof Error ? err.message : "Could not load connectors"); }
  }
  useEffect(() => { load(); }, [session.workspaceId]);
  return (
    <section className="stack">
      <h1>Connectors</h1>
      <p className="muted">Secrets stay in the server environment. This page shows whether a secret is configured, not the secret.</p>
      <div className="grid">
        {items.map((item) => (
          <article className="card" key={item.id}>
            <h2>{item.name}</h2>
            <p>{item.provider} · {item.origin_host}</p>
            <p>Secret configured: {String(item.secret_configured)}. Health: {item.last_health_status || "not checked"}.</p>
            <p>{item.setup_note}</p>
            <button className="secondary" onClick={async () => { await api(`/api/v1/connectors/${item.id}/health`, session, { method: "POST" }); await load(); }}>Check health</button>
          </article>
        ))}
        {items.length === 0 && <p className="card">No connectors in this workspace.</p>}
      </div>
      {can(roles, "administrator") && (
        <form className="card" onSubmit={async (event) => {
          event.preventDefault();
          try {
            await api("/api/v1/connectors", session, { method: "POST", body: JSON.stringify({ name, provider: "hubspot", mapping_version: "v1" }) });
            await load();
          } catch (err) { onError(err instanceof Error ? err.message : "Could not add connector"); }
        }}>
          <h2>Add an allowlisted connector</h2>
          <label className="field">Name<input value={name} onChange={(event) => setName(event.target.value)} /></label>
          <p className="muted">Only crm_simulator, support_service, and hubspot are accepted. A pasted URL is rejected.</p>
          <button className="primary" type="submit">Add HubSpot connector</button>
        </form>
      )}
    </section>
  );
}

const SCENARIOS = ["missing_update", "healthy", "mapping_mismatch", "credentials_expired", "destination_outage", "contradictory", "injection", "rate_limited"];

function Demo({ session, roles, go, onError }: { session: Session; roles: string[]; go: (path: string) => void; onError: (value: string) => void }) {
  const [message, setMessage] = useState("");
  const [creating, setCreating] = useState(false);
  if (!can(roles, "operator")) return <p className="card">Demo controls need an operator or administrator of the synthetic northstar-demo workspace.</p>;
  return (
    <section className="stack">
      <h1>Demo controls</h1>
      <article className="card">
        <h2>Lost reply</h2>
        <p>Support saves a change, but its reply is an error. Would you send the change again? This adds one new fictional customer. It resets nothing and affects no other account.</p>
        <button className="primary" disabled={creating} onClick={async () => {
          setCreating(true);
          try {
            const created = await api<{ incident_id: string }>("/api/v1/demo/lost-response", session, { method: "POST" });
            onError("");
            go(`incidents/${created.incident_id}`);
          } catch (err) {
            onError(err instanceof Error ? err.message : "Could not create the case");
            setCreating(false);
          }
        }}>Create a lost-reply case</button>
      </article>
      {can(roles, "administrator") && <>
      <h2>Shared scenarios</h2>
      <p className="banner">These controls reset shared local simulator data, including accounts used by practice workspaces. Existing incident history can then refer to deleted accounts. HubSpot is not changed.</p>
      <div className="row">
        {SCENARIOS.map((scenario) => (
          <button key={scenario} className="secondary" onClick={async () => {
            if (!window.confirm("This replaces shared simulator records, including practice accounts. Continue?")) return;
            try {
              const result = await api<Record<string, unknown>>("/api/v1/demo/scenarios", session, { method: "POST", body: JSON.stringify({ scenario }) });
              setMessage(`${scenario}: opened ${String(result.incidents_opened ?? "n/a")} incident check(s).`);
              onError("");
            } catch (err) { onError(err instanceof Error ? err.message : "Scenario failed"); }
          }}>{scenario}</button>
        ))}
        <button className="danger" onClick={async () => {
          if (!window.confirm("This resets shared simulator records, including practice accounts. Continue?")) return;
          try {
            await api("/api/v1/demo/reset", session, { method: "POST" });
            setMessage("Reset the synthetic workspace to the missing-update scenario.");
          } catch (err) { onError(err instanceof Error ? err.message : "Reset failed"); }
        }}>Reset demo workspace</button>
      </div>
      {message && <p className="ok">{message}</p>}
      </>}
    </section>
  );
}
