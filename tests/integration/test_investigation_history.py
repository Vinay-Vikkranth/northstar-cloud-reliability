"""The current investigation never borrows a proposal, repair or verification from an earlier one."""

import uuid

import httpx
import pytest
from sqlalchemy import text

from recovery_api.db import session_factory
from recovery_api.settings import get_settings
from recovery_worker.main import process_available_jobs

from test_review_regressions import _account, _approve, _prepare
from test_safety import _reset_pair

pytestmark = pytest.mark.integration


def _detail(ctx) -> dict:
    response = ctx["operator_client"].get(f"/api/v1/incidents/{ctx['incident_id']}")
    assert response.status_code == 200, response.text
    return response.json()


def _post(ctx, action: str) -> dict:
    response = ctx["operator_client"].post(f"/api/v1/incidents/{ctx['incident_id']}/{action}")
    assert response.status_code == 200, response.text
    return response.json()


def _set_crm_plan(plan: str) -> None:
    httpx.patch(
        get_settings().cir_crm_base_url + "/admin/customers/cus_alex",
        headers={"X-Demo-Admin-Token": "crm-admin-local"},
        json={"plan": plan},
        timeout=5,
    ).raise_for_status()


def _verified_first_run(slug: str) -> tuple[dict, str]:
    """Run A finds the mismatch, a separate approver accepts it, and one write is verified."""
    ctx = _prepare(slug)
    _approve(ctx)
    assert process_available_jobs() >= 1
    first = _detail(ctx)
    assert first["state"] == "RESOLVED" and first["verification"]["outcome"] == "verified"
    assert first["proposal"]["id"] == ctx["proposal"]["id"]
    assert _account()["write_count"] == 1
    return ctx, first["investigation"]["id"]


def _assert_no_borrowed_repair(detail: dict) -> None:
    assert detail["proposal"] is None
    assert detail["repair_id"] is None
    assert detail["repair_state"] is None
    assert detail["verification"] is None


def test_second_run_on_a_healthy_pair_does_not_show_the_first_repair(services):
    ctx, run_a = _verified_first_run("history-healthy")
    _post(ctx, "reopen")
    run_b = _post(ctx, "investigate")["investigation_id"]

    during = _detail(ctx)
    assert during["investigation"]["id"] == run_b
    assert during["diagnosis"] is None
    _assert_no_borrowed_repair(during)
    assert during["records"] == {"source": None, "destination": None}

    assert process_available_jobs() >= 1
    after = _detail(ctx)
    assert after["investigation"]["id"] == run_b
    assert after["diagnosis"]["cause"] == "no_mismatch"
    _assert_no_borrowed_repair(after)
    # Good evidence is visible even though there is nothing to propose.
    assert after["records"]["source"]["plan"] == "premium"
    assert after["records"]["destination"]["plan"] == "premium"
    assert after["records"]["destination"]["revision"] == 3

    # Run A stays readable, and carries nothing that could be used to act on it.
    assert after["history_total"] == 1
    past = after["history"][0]
    assert past["investigation_id"] == run_a
    assert (past["before"], past["after"]) == ("basic", "premium")
    assert past["decision_state"] == "approved"
    assert past["repair_state"] == "VERIFIED"
    assert past["verification_outcome"] == "verified"
    assert "proposal_hash" not in past
    assert ctx["operator_client"].get(f"/api/v1/investigations/{run_a}").json()["proposal_id"] == ctx["proposal"]["id"]
    assert _account()["write_count"] == 1


def test_second_run_with_an_unmapped_plan_shows_the_raw_value_and_no_repair(services):
    ctx, _run_a = _verified_first_run("history-unmapped")
    _set_crm_plan("gold")
    _post(ctx, "reopen")
    _post(ctx, "investigate")
    assert process_available_jobs() >= 1
    detail = _detail(ctx)
    assert detail["state"] == "NEEDS_INFORMATION"
    assert detail["diagnosis"]["next_action"] == "correct_mapping"
    _assert_no_borrowed_repair(detail)
    source = detail["records"]["source"]
    assert (source["status"], source["plan"], source["raw_plan"]) == ("unmapped", None, "gold")
    assert detail["records"]["destination"]["plan"] == "premium"
    assert _account()["write_count"] == 1


def test_superseded_pending_decision_moves_to_history_and_cannot_write(services):
    ctx = _prepare("history-superseded")
    old = ctx["proposal"]
    # The records agree by the time the second investigation reads them.
    _reset_pair(source_plan="premium", dest_plan="premium", applied=4)
    _post(ctx, "investigate")
    body = {"proposal_hash": old["proposal_hash"], "reason": "Approving from a page left open."}

    for finished in (False, True):
        if finished:
            assert process_available_jobs() >= 1
        detail = _detail(ctx)
        _assert_no_borrowed_repair(detail)
        assert detail["history"][0]["decision_state"] == "superseded"
        for _attempt in range(2):
            denied = ctx["approver_client"].post(f"/api/v1/proposals/{old['id']}/approve", json=body)
            assert denied.status_code == 409, denied.text
    process_available_jobs()
    assert _account()["write_count"] == 0


def test_new_pending_decision_can_be_cancelled_after_an_older_verified_repair(services):
    ctx, run_a = _verified_first_run("history-cancel")
    # Cancelling the run that owns the committed write is still refused.
    assert ctx["operator_client"].post(f"/api/v1/incidents/{ctx['incident_id']}/cancel").status_code == 409
    _set_crm_plan("enterprise")
    _post(ctx, "reopen")
    _post(ctx, "investigate")
    assert process_available_jobs() >= 1
    second = _detail(ctx)
    assert (second["proposal"]["before"], second["proposal"]["after"]) == ("premium", "enterprise")
    assert second["repair_state"] is None and second["verification"] is None

    cancelled = _post(ctx, "cancel")
    assert cancelled["state"] == "OPEN"
    assert cancelled["proposal"]["decision_state"] == "cancelled"
    assert cancelled["history"][0]["investigation_id"] == run_a
    assert cancelled["history"][0]["repair_state"] == "VERIFIED"
    process_available_jobs()
    assert _account()["write_count"] == 1


def test_history_stays_inside_the_workspace_and_incident(services):
    ctx, run_a = _verified_first_run("history-tenant-a")
    other = _prepare("history-tenant-b")
    assert other["operator_client"].get(f"/api/v1/incidents/{ctx['incident_id']}").status_code == 404
    assert _detail(other)["history"] == []

    # Even a damaged pointer must not surface another workspace's investigation.
    db = session_factory()()
    try:
        db.execute(
            text("UPDATE incidents SET active_investigation_id = :run WHERE id = :id"),
            {"run": uuid.UUID(run_a), "id": uuid.UUID(other["incident_id"])},
        )
        db.commit()
    finally:
        db.close()
    detail = _detail(other)
    assert detail["investigation"] is None and detail["diagnosis"] is None
    _assert_no_borrowed_repair(detail)
    assert run_a not in {item["investigation_id"] for item in detail["history"]}
