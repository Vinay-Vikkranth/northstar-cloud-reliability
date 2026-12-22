"""A lost reply is recovered from the receipt, and the saved record shows how."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select

from recovery_api import execute
from recovery_api.db import session_factory
from recovery_api.models import ConnectorConfig, Membership, User, Workspace
from recovery_api.security import hash_password, utcnow
from recovery_api.settings import get_settings
from recovery_worker.main import process_available_jobs

from test_review_regressions import _account, _approve, _prepare, _quiesce
from test_safety import _login, _reset_pair, _support

pytestmark = pytest.mark.integration
SUPPORT = {"Authorization": "Bearer support-local"}
PASSWORD = "correct-horse-1"


def _demo_people() -> dict:
    """The demo only runs in northstar-demo, which other tests may already have created."""
    _quiesce()
    _reset_pair()
    db = session_factory()()
    try:
        workspace = db.scalar(select(Workspace).where(Workspace.slug == "northstar-demo"))
        if workspace is None:
            workspace = Workspace(name="Northstar Demo", slug="northstar-demo", synthetic=True, created_at=utcnow())
            db.add(workspace)
            db.flush()
        for provider in ("crm_simulator", "support_service"):
            query = select(ConnectorConfig).where(ConnectorConfig.workspace_id == workspace.id, ConnectorConfig.provider == provider)
            if db.scalar(query) is None:
                db.add(
                    ConnectorConfig(
                        workspace_id=workspace.id, name=provider, provider=provider, secret_configured=True, settings={},
                        capabilities={"read": True, "write": provider == "support_service"}, created_at=utcnow(),
                    )
                )
        names = {}
        for role in ("operator", "approver"):
            user = User(username=f"{role}-{uuid.uuid4().hex[:8]}", password_hash=hash_password(PASSWORD), created_at=utcnow())
            db.add(user)
            db.flush()
            db.add(Membership(user_id=user.id, workspace_id=workspace.id, roles=[role], created_at=utcnow()))
            names[role] = user.username
        db.commit()
        workspace_id = str(workspace.id)
    finally:
        db.close()
    return {role: _login(name, PASSWORD, workspace_id) for role, name in names.items()}


def _ready_case(people: dict) -> dict:
    """Create the case and investigate it, ready for a decision."""
    created = people["operator"].post("/api/v1/demo/lost-response")
    assert created.status_code == 200, created.text
    path = f"/api/v1/incidents/{created.json()['incident_id']}"
    assert people["operator"].post(f"{path}/investigate").status_code == 200
    assert process_available_jobs() >= 1
    proposal = people["operator"].get(path).json()["proposal"]
    return {
        "path": path,
        "account": created.json()["account_id"],
        "approve": f"/api/v1/proposals/{proposal['id']}/approve",
        "body": {"proposal_hash": proposal["proposal_hash"], "reason": "Checked both revisions."},
    }


def _read(account_id: str) -> dict:
    return httpx.get(_support(f"/v1/accounts/{account_id}"), headers=SUPPORT, timeout=5).json()


def _kinds(detail: dict) -> list[str]:
    return [event["kind"] for event in detail["recovery"]["events"]]


def test_lost_reply_is_recovered_with_one_write_and_a_saved_timeline(services):
    people = _demo_people()
    case = _ready_case(people)
    assert _read(case["account"])["write_count"] == 0
    # Existing records stay put, and another account's reply is not affected.
    other = httpx.patch(
        _support("/v1/accounts/sup_alex"),
        headers={**SUPPORT, "Idempotency-Key": f"other-{uuid.uuid4().hex}", "If-Match": "2"},
        json={"plan": "premium", "expected_revision": 2, "source_revision": 4},
        timeout=5,
    )
    assert other.status_code == 200

    assert people["approver"].post(case["approve"], json=case["body"]).status_code == 200
    assert process_available_jobs() >= 1
    detail = people["operator"].get(case["path"]).json()
    assert detail["state"] == "RESOLVED", detail
    assert _kinds(detail) == ["proposed", "approved", "server_error", "receipt_found", "verified"]
    failed = detail["recovery"]["events"][2]
    assert failed["http_status"] == 500
    proof = detail["recovery"]["proof"]
    assert (proof["writes_before"], proof["writes_after"], proof["confirmed_writes"]) == (0, 1, 1)
    assert (proof["revision_before"], proof["revision_after"]) == (2, 3)
    assert proof["requests_sent"] == 1
    assert proof["source_unchanged"] is True
    assert proof["attribution"] == "confirmed"
    assert len(proof["trace_id"]) == 32
    # Enough of the key to compare by eye, not the key itself.
    assert proof["receipt"].startswith("repair-…") and len(proof["receipt"]) < 20

    again = people["approver"].post(case["approve"], json=case["body"])
    assert again.status_code == 409
    process_available_jobs()
    assert people["operator"].get(case["path"]).json()["recovery"] == detail["recovery"]
    assert _read(case["account"])["write_count"] == 1


def test_another_write_before_verification_is_reported_as_uncertain(services, monkeypatch):
    people = _demo_people()
    case = _ready_case(people)
    lookup = execute._lookup_receipt

    def someone_else_writes_first(intent):
        current = _read(case["account"])
        httpx.patch(
            _support(f"/v1/accounts/{case['account']}"),
            headers={**SUPPORT, "Idempotency-Key": f"someone-{uuid.uuid4().hex}", "If-Match": str(current["revision"])},
            json={"plan": "premium", "expected_revision": current["revision"], "source_revision": 4},
            timeout=5,
        ).raise_for_status()
        return lookup(intent)

    monkeypatch.setattr(execute, "_lookup_receipt", someone_else_writes_first)
    assert people["approver"].post(case["approve"], json=case["body"]).status_code == 200
    process_available_jobs()
    detail = people["operator"].get(case["path"]).json()
    assert detail["state"] == "ESCALATED"
    assert detail["recovery"]["proof"]["confirmed_writes"] == 2
    assert detail["recovery"]["proof"]["attribution"] == "uncertain"


def test_lost_reply_demo_is_refused_outside_the_local_demo(services, monkeypatch):
    people = _demo_people()
    assert people["approver"].post("/api/v1/demo/lost-response").status_code == 403
    monkeypatch.setattr(get_settings(), "cir_environment", "production")
    assert people["operator"].post("/api/v1/demo/lost-response").status_code == 403
    monkeypatch.undo()
    ordinary = _prepare("lost-reply-other")
    assert ordinary["operator_client"].post("/api/v1/demo/lost-response").status_code == 403


@pytest.mark.parametrize("change", ["source", "expired", "rejected"])
def test_a_stale_or_refused_approval_writes_nothing_and_says_why(services, change):
    ctx = _prepare(f"no-write-{change}")
    decision = {"proposal_hash": ctx["proposal"]["proposal_hash"], "reason": "Not this plan."}
    if change == "rejected":
        path = f"/api/v1/proposals/{ctx['proposal']['id']}/reject"
        assert ctx["approver_client"].post(path, json=decision).status_code == 200
        expected = {"kind": "rejected", "reason": "Not this plan."}
    else:
        _approve(ctx)
        if change == "source":
            httpx.patch(
                get_settings().cir_crm_base_url + "/admin/customers/cus_alex",
                headers={"X-Demo-Admin-Token": "crm-admin-local"}, json={"plan": "enterprise"}, timeout=5,
            ).raise_for_status()
            expected = {"kind": "stopped", "reason": "source changed after approval"}
        else:
            # The deadline is part of the approved hash, so move the clock instead of the row.
            real = execute.utcnow
            with pytest.MonkeyPatch.context() as patch:
                patch.setattr(execute, "utcnow", lambda: real() + timedelta(hours=1))
                process_available_jobs()
            expected = {"kind": "stopped", "reason": "proposal expired"}
    process_available_jobs()
    detail = ctx["operator_client"].get(f"/api/v1/incidents/{ctx['incident_id']}").json()
    assert expected.items() <= detail["recovery"]["events"][-1].items()
    assert detail["recovery"]["proof"] is None
    assert _account()["write_count"] == 0
