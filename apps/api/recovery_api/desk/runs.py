"""Start, run and read support desk investigations."""

from __future__ import annotations

import logging
from datetime import timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from recovery_api.db import get_session, session_factory
from recovery_api.demo import assert_demo_workspace, create_case
from recovery_api.desk import cases
from recovery_api.desk.agent import LocalModel, ModelUnavailable, investigate
from recovery_api.jobs import enqueue
from recovery_api.models import DeskRun, Membership, User, Workspace
from recovery_api.records import audit, utcnow
from recovery_api.routes import require
from recovery_api.settings import get_settings

router = APIRouter(prefix="/api/v1/desk")
log = logging.getLogger("recovery.desk")
STUCK_AFTER = timedelta(minutes=5)


class RunIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    case_id: str = Field(min_length=3, max_length=40)
    # The visitor's own words, sent as if they came from this case's customer.
    message: str | None = Field(default=None, min_length=5, max_length=1500)


def local_model() -> LocalModel:
    settings = get_settings()
    if not settings.cir_desk_model:
        raise ModelUnavailable("No local model is configured.")
    return LocalModel(settings.cir_desk_base_url, settings.cir_desk_model, settings.cir_desk_timeout_seconds)


def _error(status: int, code: str, message: str) -> None:
    raise HTTPException(status_code=status, detail={"code": code, "message": message})


def _brief(run: DeskRun) -> dict:
    return {"id": str(run.id), "case_id": run.case_id, "state": run.state, "created_at": run.created_at.isoformat(),
            "custom": run.message != cases.find(run.case_id)["message"],
            "actions": [row["action"] for row in (run.result or {}).get("findings", [])]}


def _view(run: DeskRun) -> dict:
    return {**_brief(run), "message": run.message, "model": run.model, "steps": run.steps, "result": run.result,
            "error": run.error, "incident_id": str(run.incident_id) if run.incident_id else None}


def _release_stuck(db: Session, workspace_id: UUID) -> None:
    """A run whose worker disappeared for good must not block the inbox."""
    db.execute(update(DeskRun).where(
        DeskRun.workspace_id == workspace_id, DeskRun.state.in_(["queued", "running"]), DeskRun.created_at < utcnow() - STUCK_AFTER,
    ).values(state="failed", error="The investigation did not finish in time. Nothing was changed."))
    db.commit()


def _run(db: Session, member: Membership, run_id: UUID, *, lock: bool = False) -> DeskRun:
    query = select(DeskRun).where(DeskRun.id == run_id, DeskRun.workspace_id == member.workspace_id)
    run = db.scalar(query.with_for_update() if lock else query)
    if run is None:
        _error(404, "not_found", "That investigation was not found")
    return run


@router.get("")
def overview(member: Membership = Depends(require("viewer")), db: Session = Depends(get_session)) -> dict:
    """The inbox, the newest run for each message, and whether the local model can answer."""
    _release_stuck(db, member.workspace_id)
    newest: dict[str, DeskRun] = {}
    for run in db.scalars(select(DeskRun).where(DeskRun.workspace_id == member.workspace_id).order_by(DeskRun.created_at.desc()).limit(200)):
        newest.setdefault(run.case_id, run)
    try:
        model = local_model()
        ready, name = model.ready(), model.model
    except ModelUnavailable:
        ready, name = False, None
    return {
        "model": {"name": name, "ready": ready},
        "messages": [
            {"id": case["id"], "split": split, "from": case["from"], "message": case["message"], "tags": case["tags"],
             "name": _sender_name(case), "run": _brief(newest[case["id"]]) if case["id"] in newest else None}
            for split in cases.SPLITS for case in cases.load(split)
        ],
    }


def _sender_name(case: dict) -> str:
    return next((row["name"] for row in case["records"]["customers"] if row["email"] == case["from"]), "Unknown sender")


@router.get("/scorecard")
def scorecard(member: Membership = Depends(require("viewer"))) -> dict:
    saved = cases.scorecard()
    if saved is None:
        _error(404, "not_found", "No scorecard has been recorded yet")
    messages = {case["id"]: case for case in cases.load(saved["split"])}
    return {**saved, "messages": {key: {"message": case["message"], "tags": case["tags"]} for key, case in messages.items()}}


@router.post("/runs")
def start(payload: RunIn, member: Membership = Depends(require("operator")), db: Session = Depends(get_session)) -> dict:
    _release_stuck(db, member.workspace_id)
    # Locking the workspace row makes two simultaneous starts take turns.
    workspace = db.scalar(select(Workspace).where(Workspace.id == member.workspace_id).with_for_update())
    if not workspace.synthetic:
        _error(403, "forbidden", "The support desk only uses fictional records in a synthetic workspace")
    case = cases.find(payload.case_id)
    if case is None:
        _error(404, "not_found", "That message was not found")
    try:
        model = local_model()
    except ModelUnavailable as exc:
        _error(503, "model_unavailable", str(exc))
    if not model.ready():
        _error(503, "model_unavailable", f"Start Ollama and make sure {model.model} is installed, then try again")
    busy = db.scalar(select(DeskRun.id).where(DeskRun.workspace_id == workspace.id, DeskRun.state.in_(["queued", "running"])))
    if busy:
        _error(409, "busy", "The local model is already working on a message. Try again in a few seconds")
    run = DeskRun(workspace_id=workspace.id, created_by=member.user_id, case_id=case["id"],
                  message=(payload.message or case["message"]).strip(), model=model.model, state="queued", steps=[])
    db.add(run)
    db.flush()
    enqueue(db, workspace_id=workspace.id, kind="desk_run", payload={"run_id": str(run.id)}, max_attempts=2)
    audit(db, actor_id=member.user_id, workspace_id=workspace.id, action="desk_run_started", resource_type="desk_run", resource_id=str(run.id))
    db.commit()
    return _view(run)


@router.get("/runs/{run_id}")
def read(run_id: UUID, member: Membership = Depends(require("viewer")), db: Session = Depends(get_session)) -> dict:
    _release_stuck(db, member.workspace_id)
    return _view(_run(db, member, run_id))


@router.post("/runs/{run_id}/case")
def open_case(run_id: UUID, member: Membership = Depends(require("operator")), db: Session = Depends(get_session)) -> dict:
    """Hand a checked plan mismatch to the approval workflow. Nothing is changed here."""
    run = _run(db, member, run_id, lock=True)
    if run.incident_id:
        return {"incident_id": str(run.incident_id)}
    if run.state != "done" or not any(row["code"] == "plan_not_synced" for row in run.result["findings"]):
        _error(409, "not_applicable", "Only a plan mismatch confirmed by the records can become a repair case")
    workspace = db.get(Workspace, member.workspace_id)
    customer = next(row for row in cases.find(run.case_id)["records"]["customers"] if row["id"] == run.result["customer"]["id"])
    try:
        assert_demo_workspace(workspace)
        incident, _link = create_case(
            db, workspace, name=customer["name"], prefix="desk", description=f"From a support message: “{run.message[:300]}”",
            crm={"plan": customer["crm"]["plan"], "revision": customer["crm"]["revision"]},
            support={"plan": customer["support"]["plan"], "revision": 2, "source_revision_applied": customer["support"]["source_revision_applied"]},
        )
    except PermissionError:
        _error(403, "forbidden", "Repair cases can only be opened in the local northstar-demo workspace")
    run.incident_id = incident.id
    audit(db, actor_id=member.user_id, workspace_id=workspace.id, action="desk_case_opened", resource_type="incident", resource_id=str(incident.id))
    db.commit()
    return {"incident_id": str(incident.id)}


def execute(run_id: str, *, complete=None) -> None:
    """Worker entry point. Each step is saved as it happens, so the screen can follow along."""
    db = session_factory()()
    try:
        run = db.get(DeskRun, UUID(run_id))
        if run is None or run.state in {"done", "failed"}:
            return
        run.state, run.steps = "running", []
        db.commit()

        def save(step: dict) -> None:
            run.steps = [*run.steps, step]
            db.commit()

        case = {**cases.find(run.case_id), "message": run.message}
        try:
            result = investigate(case, complete or local_model(), on_step=save)
        except Exception as exc:
            db.rollback()
            run.state = "failed"
            run.error = str(exc) if isinstance(exc, ModelUnavailable) else "The investigation stopped unexpectedly. Nothing was changed."
            db.commit()
            if not isinstance(exc, ModelUnavailable):
                log.exception("desk run failed id=%s", run_id)
            return
        run.result = {key: value for key, value in result.items() if key != "steps"}
        run.state = "done"
        db.commit()
    finally:
        db.close()
