export const NAME = "Deskcheck";

// Accounts created under the earlier product name keep it as a prefix. Nobody needs to read it.
export const person = (username?: string) => (username ?? "").replace(/^northstar\./, "");

export function Wordmark() {
  return (
    <span className="wordmark">
      {NAME}
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13.5 9.2 20 21.5 3.5" /></svg>
    </span>
  );
}

export type Stage = { label: string; detail?: string; state: "done" | "now" | "todo" | "bad" };

export function Stages({ label, items }: { label: string; items: Stage[] }) {
  return (
    <ol className="stages" aria-label={label}>
      {items.map((item) => (
        <li key={item.label} className={item.state} aria-current={item.state === "now" ? "step" : undefined}>
          <b>{item.label}</b>
          <span>{item.detail ?? ""}</span>
        </li>
      ))}
    </ol>
  );
}

/** The product in one picture: what the AI said, struck out by what the records show. */
export function Example() {
  return (
    <figure className="example" aria-label="Example of the records correcting the AI">
      <blockquote>You charged me twice on the 10th!! I want my money back</blockquote>
      <p className="said">AI said <s>Charged twice for the same thing</s></p>
      <p className="shows">Records show <strong>Already refunded</strong></p>
      <figcaption>$49 was returned on 11 December. No second refund goes out.</figcaption>
    </figure>
  );
}
