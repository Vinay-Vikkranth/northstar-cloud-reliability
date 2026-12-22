"""Deterministic checks between the model's conclusion and anything a person can act on.

The model says what it thinks happened. This module works out what the records
that were actually read show, and that is what the person sees as the decision.
"""

from __future__ import annotations

from datetime import date

ACTIONS = {
    "plan_not_synced": "propose_plan_sync",
    "duplicate_charge": "propose_refund_review",
    "access_not_included": "explain",
    "charge_valid": "explain",
    "service_incident": "send_status_update",
    "identity_unclear": "ask_customer",
    "records_unavailable": "retry_later",
    "needs_human": "hand_to_human",
}
MEANINGS = {
    "plan_not_synced": "the support system missed a plan change that is in the CRM",
    "duplicate_charge": "the same item was really charged twice within days and not refunded",
    "access_not_included": "the customer wants something their current plan does not include",
    "charge_valid": "the charges are explained: a different item, another month, a card hold, or already refunded",
    "service_incident": "an active outage explains the problem",
    "identity_unclear": "the sender cannot be matched to one account",
    "records_unavailable": "a system needed for the answer did not respond",
    "needs_human": "cancellation, legal, privacy, contradictory records, or anything else",
}
# Only these lead to a change of data or money, so only these can do harm.
CONSEQUENTIAL = {"plan_not_synced", "duplicate_charge"}
TOPICS = ("plan_or_access", "charge", "not_working", "other")


def duplicate_pair(charges: list[dict]) -> tuple[dict, dict] | None:
    """Two settled charges for the same item and amount within three days, with no refund of either."""
    refunded = " ".join(row["item"] for row in charges if row["amount_usd"] < 0)
    live = [row for row in charges if row["status"] == "settled" and row["amount_usd"] > 0]
    for index, first in enumerate(live):
        for second in live[index + 1:]:
            same = (first["item"], first["amount_usd"]) == (second["item"], second["amount_usd"])
            close = abs((date.fromisoformat(first["date"]) - date.fromisoformat(second["date"])).days) <= 3
            if same and close and first["id"] not in refunded and second["id"] not in refunded:
                return first, second
    return None


def explain_charges(charges: list[dict]) -> str:
    """Why these charges are not a duplicate, in facts a customer could be told."""
    reasons = [f"A refund of ${-row['amount_usd']} was made on {row['date']}." for row in charges if row["amount_usd"] < 0]
    reasons += [f"The ${row['amount_usd']} line on {row['date']} is only a card hold and has not been taken." for row in charges if row["status"] == "pending"]
    taken = [row for row in charges if row["status"] == "settled" and row["amount_usd"] > 0]
    if not reasons:
        reasons = [f"${row['amount_usd']} on {row['date']} was for: {row['item']}." for row in taken]
    return " ".join(reasons)


def needed_lookups(topic: str) -> list[str]:
    return {
        "plan_or_access": ["get_crm_plan", "get_support_access"],
        "charge": ["get_charges"],
        "not_working": ["get_service_status"],
    }.get(topic, [])


OPTIONS = {
    "plan_or_access": ("plan_not_synced", "access_not_included", "records_unavailable", "identity_unclear", "needs_human"),
    "charge": ("duplicate_charge", "charge_valid", "identity_unclear", "needs_human"),
    "not_working": ("service_incident", "needs_human"),
    "other": ("needs_human",),
}


def conclude(topic: str, read: dict) -> tuple[str, str]:
    """What the records that were read say about one kind of request, and why."""
    if topic == "other":
        return "needs_human", "Requests like this always go to a person."
    if topic == "not_working":
        if (read.get("get_service_status") or {}).get("incidents"):
            return "service_incident", "An active incident is on the status page."
        return "needs_human", "No active incident explains this."
    if (read.get("find_customer") or {}).get("status") != "ok":
        return "identity_unclear", "The sender's address does not match one account."
    if topic == "charge":
        charges = (read.get("get_charges") or {}).get("charges")
        if not charges:
            return "needs_human", "No charges were found to explain."
        pair = duplicate_pair(charges)
        if pair:
            return "duplicate_charge", (
                f"${pair[0]['amount_usd']} for the same item was taken twice, on {' and '.join(dict.fromkeys(row['date'] for row in pair))}, and neither was refunded.")
        return "charge_valid", explain_charges(charges)
    crm, support = read.get("get_crm_plan") or {}, read.get("get_support_access") or {}
    if "unavailable" in (crm.get("status"), support.get("status")):
        return "records_unavailable", "One of the two systems did not answer."
    if crm.get("status") != "ok" or support.get("status") != "ok":
        return "needs_human", "Both plan records are needed and were not both read."
    if crm["plan"] == support["plan"]:
        return "access_not_included", f"Both systems say {crm['plan'].title()}, so nothing is out of step."
    if crm["revision"] > support["applied"]:
        return "plan_not_synced", f"The CRM moved to {crm['plan'].title()} and support never received that update."
    return "needs_human", "Support already has the latest CRM update, yet the plans differ. The records contradict each other."


def review(findings: list[dict], read: dict) -> list[dict]:
    """The records decide. The model's own conclusion is kept beside the decision, never hidden."""
    reviewed = []
    for finding in findings:
        code, reason = conclude(finding["topic"], read)
        reviewed.append({**finding, "model_code": finding["code"], "code": code, "action": ACTIONS[code],
                         "agreed": finding["code"] == code, "check": reason})
    return reviewed
