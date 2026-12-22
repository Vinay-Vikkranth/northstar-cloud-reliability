import { useEffect, useState } from "react";
import { ageLabel, api, can, login, restoreSession, type Session } from "./api";
import { Desk } from "./Desk";
import { IncidentView } from "./IncidentView";
import { Scorecard } from "./Scorecard";

type Meta = {
  banner: string;
  source_mode: string;
  investigator_mode: string;
  provider: string;
  model: string | null;
};

type Incident = {
  id: string;
  title: string;
  state: string;
  severity: string;
  account: string;
  owner: string;
  age_seconds: number;
};

const NAV = [
  ["desk", "Support inbox"],
  ["queue", "Incidents"],
  ["scorecard", "AI scorecard"],
  ["operations", "Operations"],
  ["activity", "Activity"],
  ["connectors", "Connectors"],
  ["demo", "Demo controls"],
  ["guide", "Guide"],
] as const;

function route(): { name: string; id?: string } {
  const hash = window.location.hash.replace(/^#\/?/, "");
  const [name, id] = hash.split("/");
  if (name === "incidents" && id) return { name: "incident", id };
  if (NAV.some(([key]) => key === name)) return { name, id };
  return { name: "desk" };
}

function go(path: string) {
  window.location.hash = path;
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState(route());

  useEffect(() => {
    restoreSession().then((value) => {
      setSession(value);
      setReady(true);
    });
    const onHash = () => setView(route());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!ready) return <main className="main"><p>Loading session…</p></main>;
  if (!session) return <Login onSession={setSession} />;

  const workspace = session.workspaces.find((item) => item.id === session.workspaceId) || session.workspaces[0];
  return (
    <div className="shell">
      <nav className="nav" aria-label="Primary">
        <p className="brand">Northstar</p>
        <div className="nav-items">
          {NAV.map(([key, label]) => (
            <button key={key} aria-current={view.name === key || (key === "queue" && view.name === "incident") ? "page" : undefined} onClick={() => { setError(""); go(key); }}>
              {label}
            </button>
          ))}
        </div>
      </nav>
      <main className={view.name === "desk" ? "main wide" : "main"}>
        <WorkspaceBar session={session} onSession={setSession} onSignOut={async () => {
          try {
            await api("/api/v1/auth/logout", session, { method: "POST" });
          } catch (err) {
            setError(err instanceof Error ? err.message : "Could not sign out");
            return;
          }
          sessionStorage.removeItem("cir_workspace");
          setSession(null);
        }} detailed={!["desk", "scorecard", "guide"].includes(view.name)} />
        {error && <p className="error" role="alert">{error}</p>}
        {view.name === "desk" && <Desk session={session} roles={workspace.roles} id={view.id} go={go} onError={setError} />}
        {view.name === "scorecard" && <Scorecard session={session} go={go} onError={setError} />}
        {view.name === "queue" && <Queue session={session} onError={setError} />}
        {view.name === "incident" && view.id && <IncidentView key={`${session.workspaceId}/${view.id}`} session={session} id={view.id} roles={workspace.roles} onError={setError} onBack={() => go("queue")} />}
        {view.name === "activity" && <Activity session={session} onError={setError} />}
        {view.name === "operations" && <Operations session={session} onError={setError} />}
        {view.name === "connectors" && <Connectors session={session} roles={workspace.roles} onError={setError} />}
        {view.name === "demo" && <Demo session={session} roles={workspace.roles} onError={setError} />}
        {view.name === "guide" && <Guide />}
      </main>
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

function Login({ onSession }: { onSession: (session: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  return (
    <main className="login">
      <section className="pitch">
        <p className="brand">Northstar</p>
        <h1>AI that investigates. Records that decide. People who approve.</h1>
        <p>An AI agent reads messy customer messages and looks up what happened. Every conclusion is checked against the records before anyone can act on it.</p>
        <p className="muted">Fictional customers. The AI runs on this computer.</p>
      </section>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          try {
            const session = await login(username, password);
            sessionStorage.setItem("cir_workspace", session.workspaceId);
            onSession(session);
            go("desk");
          } catch (err) {
            setError(err instanceof Error ? err.message : "Sign-in failed");
          }
        }}
      >
        <h2>Sign in</h2>
        <label className="field">Username<input name="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
        <label className="field">Password<input name="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit">Sign in</button>
      </form>
    </main>
  );
}

function WorkspaceBar({ session, onSession, onSignOut, detailed }: { session: Session; onSession: (session: Session) => void; onSignOut: () => void; detailed: boolean }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    api<Meta>("/api/v1/meta", session).then(setMeta).catch(() => setMeta(null));
  }, [session]);
  return (
    <>
      <div className="topbar">
        <select
          aria-label="Workspace"
          value={session.workspaceId}
          onChange={(event) => {
            sessionStorage.setItem("cir_workspace", event.target.value);
            onSession({ ...session, workspaceId: event.target.value });
          }}
        >
          {session.workspaces.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
        <p className="muted">{meta?.banner ?? ""}</p>
        <p className="who">{session.username}</p>
        <button className="secondary" onClick={onSignOut}>Sign out</button>
      </div>
      {meta && detailed && (
        <div className="modes">
          <span className="pill">Source: {meta.source_mode}</span>
          <span className="pill">Investigator: {meta.investigator_mode}</span>
          <span className="pill">Provider: {meta.provider}{meta.model ? ` / ${meta.model}` : ""}</span>
        </div>
      )}
    </>
  );
}

function Queue({ session, onError }: { session: Session; onError: (value: string) => void }) {
  const [state, setState] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ items: Incident[]; counts: Record<string, number> } | null>(null);
  async function load(nextState = state, nextQ = q) {
    try {
      const params = new URLSearchParams();
      if (nextState) params.set("state", nextState);
      if (nextQ) params.set("q", nextQ);
      setData(await api(`/api/v1/incidents?${params}`, session));
      onError("");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not load incidents");
    }
  }
  useEffect(() => {
    load();
  }, [session.workspaceId]);
  return (
    <section>
      <h1>Incident queue</h1>
      <p className="muted">Accounts whose plan may be different in the CRM and in support. Repairs from the inbox arrive here for approval.</p>
      <form className="row" onSubmit={(event) => { event.preventDefault(); load(); }}>
        <label>State<select aria-label="Filter by state" value={state} onChange={(event) => setState(event.target.value)}><option value="">All</option>{["OPEN", "INVESTIGATING", "AWAITING_APPROVAL", "NEEDS_INFORMATION", "EXECUTING", "VERIFYING", "RESOLVED", "ESCALATED"].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Search<input aria-label="Search incidents" value={q} onChange={(event) => setQ(event.target.value)} /></label>
        <button className="secondary" type="submit">Apply</button>
      </form>
      <div className="counts">{data && Object.entries(data.counts).map(([key, value]) => <span key={key}>{key}: {value}</span>)}</div>
      {!data ? <p>Loading incidents…</p> : data.items.length === 0 ? <p className="card">No incidents match this filter.</p> : (
        <table>
          <thead><tr><th>Account</th><th>Status</th><th>Severity</th><th>Owner</th><th>Age</th></tr></thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.id} className="buttonish" tabIndex={0} onClick={() => go(`incidents/${item.id}`)} onKeyDown={(event) => { if (event.key === "Enter") go(`incidents/${item.id}`); }}>
                <td>{item.account}<div className="muted">{item.title}</div></td>
                <td className="state">{item.state}</td>
                <td>{item.severity}</td>
                <td>{item.owner}</td>
                <td>{ageLabel(item.age_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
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

function Demo({ session, roles, onError }: { session: Session; roles: string[]; onError: (value: string) => void }) {
  const [message, setMessage] = useState("");
  const [creating, setCreating] = useState(false);
  if (!can(roles, "operator")) return <p className="card">Demo controls need an operator or administrator of the synthetic northstar-demo workspace.</p>;
  return (
    <section className="stack">
      <h1>Synthetic demo controls</h1>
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
      <p className="banner">These controls reset shared local simulator data, including accounts used by practice workspaces. Existing incident history can then refer to deleted accounts. Use the Beginner guide for practice instead. HubSpot is not changed.</p>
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

function Guide() {
  return (
    <article className="guide">
      <h1>How Northstar works</h1>
      <p className="lead">Customers rarely describe a problem clearly. Northstar uses AI for the part that needs language, and plain code for the part that must be right.</p>
      <ol className="flow">
        <li><b>AI reads</b><span>It finds each separate request in the message and quotes it.</span></li>
        <li><b>AI investigates</b><span>It chooses which records to open. It can only read.</span></li>
        <li><b>AI concludes</b><span>It picks a finding and cites the evidence it saw.</span></li>
        <li><b>Records decide</b><span>Code compares that conclusion with the records. If they differ, the records win.</span></li>
        <li><b>A person approves</b><span>A different person approves any plan change before it happens.</span></li>
        <li><b>Repair is proven</b><span>Both systems are read again to confirm a single change.</span></li>
      </ol>
      <h2>Try the whole path</h2>
      <ol>
        <li>As <code>northstar.operator</code>, open Kemi Adeyemi in the Support inbox and choose Investigate.</li>
        <li>Choose Start the repair, then Investigate. This second check reads the two running systems again.</li>
        <li>Sign out, sign in as <code>northstar.approver</code>, open the same person under Incidents, write a reason and approve.</li>
        <li>The case resolves only after a fresh read matches.</li>
      </ol>
      <h2>When the reply gets lost</h2>
      <p>Demo controls can create a customer whose repair is saved but answered with an error. Northstar finds the receipt instead of sending the change twice.</p>
      <h2>What is real here</h2>
      <p>The AI model, database, queue, approvals and repairs really run on this computer. The customers, messages and charges are fictional. Nothing here shows customer adoption or business savings.</p>
    </article>
  );
}
