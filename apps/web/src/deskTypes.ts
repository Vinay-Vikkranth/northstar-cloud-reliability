export type Evidence = { id: string; text: string };
export type Finding = {
  quote: string; topic: string; code: string; model_code: string; action: string;
  agreed: boolean; why: string; check: string; evidence: string[];
};
export type Step =
  | { kind: "read"; at: number; requests: { quote: string; topic: string }[] }
  | { kind: "lookup"; at: number; tool: string; reason: string; chosen_by: "model" | "code"; evidence: Evidence[] }
  | { kind: "conclude" | "check"; at: number; findings: Finding[] }
  | { kind: "reply"; at: number; text: string };
export type RunState = "queued" | "running" | "done" | "failed";
export type RunBrief = { id: string; case_id: string; state: RunState; created_at: string; custom: boolean; actions: string[] };
export type Run = RunBrief & {
  message: string; model: string; steps: Step[]; error: string | null; incident_id: string | null;
  result: { findings: Finding[]; evidence: Evidence[]; reply: string; customer: { name: string; email: string } | null; tokens: number; model_calls: number; seconds: number } | null;
};
export type Message = { id: string; split: string; from: string; name: string; message: string; tags: string[]; run: RunBrief | null };
export type Overview = { model: { name: string | null; ready: boolean }; messages: Message[] };

type Tone = "approve" | "explain" | "wait" | "person";
export const FINDINGS: Record<string, { title: string; short: string; tone: Tone; next: string }> = {
  plan_not_synced: { title: "Support missed a plan change", short: "Fix plan", tone: "approve", next: "Needs approval" },
  duplicate_charge: { title: "Charged twice for the same thing", short: "Review refund", tone: "approve", next: "Needs refund review" },
  access_not_included: { title: "Not part of their plan", short: "Explain", tone: "explain", next: "Explain to customer" },
  charge_valid: { title: "Nothing more is owed", short: "Explain", tone: "explain", next: "Explain to customer" },
  service_incident: { title: "Caused by a current outage", short: "Outage", tone: "wait", next: "Send status update" },
  records_unavailable: { title: "A system did not answer", short: "Try later", tone: "wait", next: "Try again later" },
  identity_unclear: { title: "Cannot tell who this is", short: "Verify sender", tone: "person", next: "Ask customer to verify" },
  needs_human: { title: "A person should handle this", short: "To a person", tone: "person", next: "Hand to a person" },
};
export const ACTIONS: Record<string, { short: string; tone: Tone }> = {
  propose_plan_sync: { short: "Fix plan", tone: "approve" },
  propose_refund_review: { short: "Review refund", tone: "approve" },
  explain: { short: "Explain", tone: "explain" },
  send_status_update: { short: "Outage", tone: "wait" },
  retry_later: { short: "Try later", tone: "wait" },
  ask_customer: { short: "Verify sender", tone: "person" },
  hand_to_human: { short: "To a person", tone: "person" },
};
export const TOOLS: Record<string, string> = {
  find_customer: "Found the customer",
  get_crm_plan: "Read the plan they bought",
  get_support_access: "Read what support sees",
  get_charges: "Read their charges",
  get_service_status: "Checked for outages",
  search_policy: "Read the plan rules",
};
