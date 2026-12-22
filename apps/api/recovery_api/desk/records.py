"""Read-only lookups over one fictional customer world.

Every result carries an evidence id. There is no write here, so nothing the model
says can change a record.
"""

from __future__ import annotations

import re

TOOLS = {
    "find_customer": "Find the customer by the sender's email address.",
    "get_crm_plan": "Read the plan the customer bought, from the CRM.",
    "get_support_access": "Read the plan the support system thinks they have.",
    "get_charges": "List the customer's recent card charges.",
    "get_service_status": "Check for current outages and incidents.",
    "search_policy": "Look up what each plan includes and how billing works.",
}
NEEDS_CUSTOMER = {"get_crm_plan", "get_support_access", "get_charges"}

POLICIES = [
    ("policy_basic", "Basic includes email support only. No phone support, priority queue, single sign-on or dedicated manager."),
    ("policy_premium", "Premium adds phone support and the priority queue. No single sign-on or dedicated manager."),
    ("policy_enterprise", "Enterprise adds single sign-on and a dedicated manager to everything in Premium."),
    ("policy_billing", "Plans are billed once a month. Extra seats are a separate $12 charge. A pending line is a card hold and disappears without being taken."),
]


class Records:
    """One case's records, plus what has been read so far."""

    def __init__(self, records: dict, sender: str, message: str) -> None:
        self._customers = records["customers"]
        self._incidents = records["incidents"]
        self._sender = sender
        self._message = message
        self.customer: dict | None = None
        self.read: dict[str, dict] = {}

    def lookup(self, tool: str) -> dict:
        """Run one allowed lookup. The customer always comes from the sender, never from the model."""
        if tool not in TOOLS:
            return {"tool": tool, "refused": "That lookup does not exist."}
        if tool in NEEDS_CUSTOMER and self.customer is None:
            return {"tool": tool, "refused": "Identify the customer first with find_customer."}
        result = {"tool": tool, **getattr(self, f"_{tool}")()}
        self.read[tool] = result
        return result

    def _find_customer(self) -> dict:
        rows = [row for row in self._customers if row["email"].casefold() == self._sender.casefold()]
        if not rows:
            named = [row for row in self._customers if re.search(rf"\b{re.escape(row['name'])}\b", self._message, re.I)]
            text = f"No account uses {self._sender}."
            if named:
                text += f" {len(named)} account(s) share the name in the message, and a name is not proof of identity."
            return {"status": "no_match", "evidence": [{"id": "customer_lookup", "text": text}]}
        self.customer = rows[0]
        return {"status": "ok", "evidence": [{"id": rows[0]["id"], "text": f"{rows[0]['name']}, {rows[0]['email']}"}]}

    def _get_crm_plan(self) -> dict:
        row = self.customer["crm"]
        if row["status"] != "ok":
            return {"status": "unavailable", "evidence": [{"id": "crm_record", "text": "The CRM did not answer."}]}
        return {"status": "ok", "plan": row["plan"], "revision": row["revision"],
                "evidence": [{"id": "crm_record", "text": f"CRM: plan bought is {row['plan'].title()} (update number {row['revision']})."}]}

    def _get_support_access(self) -> dict:
        row = self.customer["support"]
        if row["status"] != "ok":
            return {"status": "unavailable", "evidence": [{"id": "support_record", "text": "The support system did not answer."}]}
        return {"status": "ok", "plan": row["plan"], "applied": row["source_revision_applied"],
                "evidence": [{"id": "support_record", "text": f"Support system: treats them as {row['plan'].title()} (last update received: number {row['source_revision_applied']})."}]}

    def _get_charges(self) -> dict:
        rows = self.customer["charges"]
        return {"status": "ok", "charges": rows, "evidence": [
            {"id": row["id"], "text": f"{row['date']}: ${row['amount_usd']} {row['item']} ({row['status']})"} for row in rows
        ] or [{"id": "no_charges", "text": "No charges found."}]}

    def _get_service_status(self) -> dict:
        active = [row for row in self._incidents if row["state"] == "active"]
        return {"status": "ok", "incidents": active, "evidence": [
            {"id": row["id"], "text": f"{row['service']} ({row['state']}): {row['summary']}"} for row in self._incidents
        ] or [{"id": "status_clear", "text": "All services are working normally."}]}

    def _search_policy(self) -> dict:
        return {"status": "ok", "evidence": [{"id": key, "text": text} for key, text in POLICIES]}
