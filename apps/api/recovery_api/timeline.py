"""Explain a repair from saved rows only. Nothing here is inferred from what should have happened."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from recovery_api.models import Approval, AuditEvent, Proposal, RepairAttempt, RepairIntent, User, Verification, WorkerJob

ATTEMPT_KINDS = {
    "success": "accepted",
    "unavailable": "server_error",
    "timeout": "no_reply",
    "replayed_receipt": "receipt_found",
    "rate_limited": "rate_limited",
    "conflict": "conflict",
}
AUDIT_KINDS = {
    "repair_stopped": "stopped",
    "repair_retry_scheduled": "retry_scheduled",
    "repair_outcome_unknown": "outcome_unknown",
}


def recovery_story(db: Session, proposal: Proposal | None, repair: RepairIntent | None, verification: Verification | None) -> dict | None:
    if proposal is None:
        return None
    events = [{"at": proposal.created_at, "kind": "proposed"}]
    decisions = db.execute(
        select(Approval, User.username).join(User, User.id == Approval.approver_user_id).where(Approval.proposal_id == proposal.id)
    ).all()
    for approval, username in decisions:
        events.append({"at": approval.created_at, "kind": approval.decision, "by": username, "reason": approval.reason})
    attempts: list[RepairAttempt] = []
    if repair is not None:
        attempts = list(db.scalars(select(RepairAttempt).where(RepairAttempt.repair_intent_id == repair.id)))
        for item in attempts:
            events.append(
                {
                    "at": item.created_at,
                    "kind": ATTEMPT_KINDS.get(item.response_class, "refused"),
                    "http_status": (item.sanitized or {}).get("http_status"),
                }
            )
        notes = db.scalars(
            select(AuditEvent).where(
                AuditEvent.workspace_id == repair.workspace_id,
                AuditEvent.resource_type == "repair_intent",
                AuditEvent.resource_id == str(repair.id),
                AuditEvent.action.in_(AUDIT_KINDS),
            )
        )
        for note in notes:
            events.append({"at": note.created_at, "kind": AUDIT_KINDS[note.action], "reason": (note.metadata_json or {}).get("reason")})
    if verification is not None:
        events.append(
            {
                "at": verification.created_at,
                "kind": "verified" if verification.outcome == "verified" else "not_verified",
                "reason": verification.limits,
            }
        )
    events.sort(key=lambda event: event["at"])
    return {
        "events": [{**event, "at": event["at"].isoformat()} for event in events],
        "proof": _proof(db, proposal, repair, verification, attempts) if repair is not None and verification is not None else None,
    }


def _proof(db: Session, proposal: Proposal, repair: RepairIntent, verification: Verification, attempts: list[RepairAttempt]) -> dict:
    observed = verification.observations or {}
    source, destination = observed.get("source") or {}, observed.get("destination") or {}
    expected = proposal.source_preconditions or {}
    writes_before = (repair.reconciliation or {}).get("pre_write_count")
    writes_after = destination.get("write_count")
    writes = writes_after - writes_before if isinstance(writes_before, int) and isinstance(writes_after, int) else None
    revision_before = (proposal.destination_preconditions or {}).get("revision")
    revision_after = destination.get("revision")
    receipt = next((item.destination_receipt_id for item in attempts if item.destination_receipt_id), None)
    one_step = isinstance(revision_before, int) and revision_after == revision_before + 1
    return {
        "writes_before": writes_before,
        "writes_after": writes_after,
        "confirmed_writes": writes,
        "revision_before": revision_before,
        "revision_after": revision_after,
        "requests_sent": sum(1 for item in attempts if item.response_class != "replayed_receipt"),
        "receipt": f"{receipt.split('-', 1)[0]}-…{receipt[-6:]}" if receipt else None,
        "source_unchanged": source.get("status") == "ok"
        and all(source.get(key) == expected.get(key) for key in ("plan", "revision", "fingerprint")),
        # The plan being right is not proof that this repair made it right. That
        # needs the receipt, the write counter and the revision to agree.
        "attribution": "confirmed" if receipt and writes == 1 and one_step else "uncertain",
        "trace_id": _trace_id(db, repair),
    }


def _trace_id(db: Session, repair: RepairIntent) -> str | None:
    job = db.scalar(
        select(WorkerJob)
        .where(
            WorkerJob.workspace_id == repair.workspace_id,
            WorkerJob.kind == "execute_repair",
            WorkerJob.payload["intent_id"].astext == str(repair.id),
        )
        .order_by(WorkerJob.created_at)
        .limit(1)
    )
    parts = str((job.trace_context or {}).get("traceparent") or "").split("-") if job else []
    return parts[1] if len(parts) == 4 else None
