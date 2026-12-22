import { useEffect, useState } from "react";
import { api, can, login, restoreSession, type Session } from "./api";
import { Example, NAME, person, Wordmark } from "./brand";
import { Desk } from "./Desk";
import { Guide } from "./Guide";
import { IncidentView } from "./IncidentView";
import { Repairs } from "./Repairs";
import { Scorecard } from "./Scorecard";
import { System, TABS } from "./System";
import { Try } from "./Try";

type Meta = { banner: string; source_mode: string; investigator_mode: string; provider: string; model: string | null };

const NAV = [
  ["try", "Try it"],
  ["desk", "Inbox"],
  ["queue", "Repairs"],
  ["scorecard", "Results"],
  ["guide", "How it works"],
] as const;
const SYSTEM: string[] = TABS.map(([key]) => key);

function route(): { name: string; id?: string } {
  const [name, id] = window.location.hash.replace(/^#\/?/, "").split("/");
  if (name === "incidents" && id) return { name: "incident", id };
  if (NAV.some(([key]) => key === name) || SYSTEM.includes(name)) return { name, id };
  return { name: "try" };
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
    const onHash = () => {
      setError("");
      setView(route());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!ready) return <main className="main"><p>Loading…</p></main>;
  if (!session) return <Login onSession={setSession} />;

  const workspace = session.workspaces.find((item) => item.id === session.workspaceId) || session.workspaces[0];
  const system = SYSTEM.includes(view.name);
  async function signOut() {
    try {
      await api("/api/v1/auth/logout", session, { method: "POST" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out");
      return;
    }
    sessionStorage.removeItem("cir_workspace");
    setSession(null);
  }
  return (
    <div className={view.name === "desk" ? "shell fixed" : "shell"}>
      <header className="top">
        <Wordmark />
        <nav aria-label="Primary">
          {NAV.map(([key, label]) => (
            <button key={key} aria-current={view.name === key || (key === "queue" && view.name === "incident") ? "page" : undefined} onClick={() => go(key)}>{label}</button>
          ))}
          <button className="quiet" aria-current={system ? "page" : undefined} onClick={() => go("operations")}>System</button>
        </nav>
        <div className="account">
          {session.workspaces.length > 1 && (
            <select
              aria-label="Workspace"
              value={session.workspaceId}
              onChange={(event) => {
                sessionStorage.setItem("cir_workspace", event.target.value);
                setSession({ ...session, workspaceId: event.target.value });
              }}
            >
              {session.workspaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          )}
          <span className="who">{person(session.username)}</span>
          <button className="secondary" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <main className={view.name === "desk" ? "main wide" : "main"}>
        {error && <p className="error" role="alert">{error}</p>}
        {view.name === "try" && <Try session={session} roles={workspace.roles} go={go} onError={setError} />}
        {view.name === "desk" && <Desk session={session} roles={workspace.roles} id={view.id} go={go} onError={setError} />}
        {view.name === "scorecard" && <Scorecard session={session} go={go} onError={setError} />}
        {view.name === "queue" && <Repairs session={session} go={go} onError={setError} />}
        {view.name === "incident" && view.id && <IncidentView key={`${session.workspaceId}/${view.id}`} session={session} id={view.id} roles={workspace.roles} onError={setError} onBack={() => go("queue")} />}
        {view.name === "guide" && <Guide />}
        {system && <System name={view.name} session={session} roles={workspace.roles} go={go} onError={setError} />}
        {(system || view.name === "incident") && <Modes session={session} />}
      </main>
    </div>
  );
}

function Modes({ session }: { session: Session }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    api<Meta>("/api/v1/meta", session).then(setMeta).catch(() => setMeta(null));
  }, [session]);
  if (!meta) return null;
  return (
    <footer className="modes">
      <span>{meta.banner}</span>
      <span>Source: {meta.source_mode}</span>
      <span>Investigator: {meta.investigator_mode}</span>
      <span>Provider: {meta.provider}{meta.model ? ` / ${meta.model}` : ""}</span>
    </footer>
  );
}

const PEOPLE = [["operator", "Investigates messages"], ["approver", "Approves repairs"], ["viewer", "Reads only"]];

function Login({ onSession }: { onSession: (session: Session) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  return (
    <main className="login">
      <section className="pitch">
        <Wordmark />
        <h1>The AI answers. The records check it.</h1>
        <p className="lead">{NAME} reads customer messages, looks up what happened and drafts a reply. Nothing it says is trusted until the company’s own records agree.</p>
        <Example />
      </section>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          try {
            const session = await login(username.trim(), password);
            const workspace = session.workspaces.find((item) => item.id === session.workspaceId);
            sessionStorage.setItem("cir_workspace", session.workspaceId);
            onSession(session);
            go(workspace && can(workspace.roles, "approver") && !can(workspace.roles, "operator") ? "queue" : "try");
          } catch (err) {
            setError(err instanceof Error ? err.message : "Sign-in failed");
          }
        }}
      >
        <h2>Sign in</h2>
        <div className="people">
          {PEOPLE.map(([name, does]) => (
            <button key={name} type="button" aria-pressed={username === name} onClick={() => setUsername(name)}><b>{name}</b><span>{does}</span></button>
          ))}
        </div>
        <label className="field">Username<input name="username" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
        <label className="field">Password<input name="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" type="submit">Sign in</button>
        <p className="muted">For the local demo, passwords are in <code>var/local-credentials.txt</code>. All customers are fictional.</p>
      </form>
    </main>
  );
}
