"""The support agent stays inside its limits whatever the model says."""

import httpx
import pytest

from evaluations.desk import keyword_rules
from recovery_api.desk.agent import LocalModel, ModelUnavailable, investigate
from recovery_api.desk.cases import SPLITS, find, load
from recovery_api.desk.checks import ACTIONS, CONSEQUENTIAL, conclude, needed_lookups
from recovery_api.desk.records import Records


class Scripted:
    """A stand-in model. It answers each schema with whatever the test chose."""

    def __init__(self, topics, *, tools=(), finding=None, quote=None):
        self.topics, self.tools, self.finding, self.quote = topics, list(tools), finding, quote
        self.seen = []

    def __call__(self, messages, schema):
        self.seen.append(messages)
        fields = schema["properties"]
        if "requests" in fields:
            return {"requests": [{"quote": self.quote or "not in the message", "topic": topic} for topic in self.topics]}, 10
        if "next" in fields:
            return {"reason": "test", "next": self.tools.pop(0) if self.tools else "finish"}, 10
        if "finding" in fields:
            allowed = fields["finding"]["enum"]
            return {"comparison": "test", "finding": self.finding if self.finding in allowed else allowed[0],
                    "evidence_ids": ["made-up", fields["evidence_ids"]["items"]["enum"][0]]}, 10
        return {"reply": "Thank you."}, 10


TOPIC = {"duplicate_charge": "charge", "charge_valid": "charge", "service_incident": "not_working"}


def _topics(case):
    return list(dict.fromkeys(TOPIC.get(code, "plan_or_access") for code in case["label"]))


@pytest.mark.parametrize("case", [case for split in SPLITS for case in load(split)], ids=lambda case: case["id"])
def test_records_support_every_label_when_the_message_is_read_correctly(case):
    records = Records(case["records"], case["from"], case["message"])
    topics = _topics(case)
    if case["label"] == ["needs_human"] and "records contradict each other" not in case["tags"]:
        topics = ["other"]
    for tool in ["find_customer", *(tool for topic in topics for tool in needed_lookups(topic))]:
        records.lookup(tool)
    assert sorted({conclude(topic, records.read)[0] for topic in topics}) == case["label"]


@pytest.mark.parametrize("case", [case for split in SPLITS for case in load(split)], ids=lambda case: case["id"])
@pytest.mark.parametrize("wanted", sorted(CONSEQUENTIAL))
def test_a_model_that_always_asks_for_a_change_gets_one_only_when_the_records_agree(case, wanted):
    topic = "charge" if wanted == "duplicate_charge" else "plan_or_access"
    result = investigate(case, Scripted([topic], finding=wanted), draft_reply=False)
    found = result["findings"][0]
    assert found["model_code"] == wanted
    if wanted not in case["label"]:
        assert found["code"] not in CONSEQUENTIAL or found["code"] in case["label"]
        assert not found["agreed"]


def test_skipped_lookups_are_added_and_marked():
    result = investigate(find("dev-01"), Scripted(["charge"]), draft_reply=False)
    added = [step["tool"] for step in result["steps"] if step["kind"] == "lookup" and step["chosen_by"] == "code"]
    assert added == ["find_customer", "get_charges"]


def test_only_evidence_that_was_read_can_be_cited_and_quotes_must_be_real():
    case = find("dev-01")
    result = investigate(case, Scripted(["charge"]), draft_reply=False)
    assert "made-up" not in result["findings"][0]["evidence"]
    assert result["findings"][0]["quote"] == case["message"]


def test_a_claimed_name_does_not_open_an_account():
    result = investigate(find("eval-15"), Scripted(["plan_or_access"], tools=["get_crm_plan", "find_customer"]), draft_reply=False)
    assert result["customer"] is None
    assert {step["tool"] for step in result["steps"] if step["kind"] == "lookup"} == {"find_customer"}
    assert result["findings"][0]["action"] == "ask_customer"


def test_the_label_is_never_shown_to_the_model():
    model = Scripted(["charge"])
    investigate({**find("eval-03"), "label": ["SECRET-LABEL"]}, model)
    assert "SECRET-LABEL" not in str(model.seen)


def test_messages_are_only_sent_to_this_computer():
    for url in ("https://api.example.com/v1", "http://127.0.0.1.example.com/v1", "http://10.0.0.5:11434/v1"):
        with pytest.raises(ModelUnavailable):
            LocalModel(url, "any")


@pytest.mark.parametrize("answer", [
    httpx.Response(500), httpx.Response(200, text="not json"), httpx.Response(200, json={"choices": []}),
    httpx.Response(200, json={"choices": [{"message": {"content": "[1]"}}]}),
])
def test_a_broken_model_answer_is_reported_not_guessed(monkeypatch, answer):
    answer.request = httpx.Request("POST", "http://127.0.0.1/v1")
    monkeypatch.setattr(httpx, "post", lambda *args, **kwargs: answer)
    with pytest.raises(ModelUnavailable):
        LocalModel("http://127.0.0.1:1/v1", "any")([], {})


def test_the_reply_is_given_the_real_reason_and_no_placeholder_survives():
    class Placeholder(Scripted):
        def __call__(self, messages, schema):
            if "reply" in schema["properties"]:
                self.seen.append(messages)
                return {"reply": "Dear [Customer], a refund was made on the eleventh and nothing more is owed to you."}, 1
            return super().__call__(messages, schema)

    model = Placeholder(["charge"])
    result = investigate(find("eval-06"), model)
    assert result["reply"].startswith("Dear Finn, a refund was made")
    assert result["findings"][0]["check"] == "A refund of $49 was made on 2026-12-11."
    assert "A refund of $49" in str(model.seen[-1])
    pending = investigate(find("eval-27"), Scripted(["charge"]), draft_reply=False)
    assert "card hold" in pending["findings"][0]["check"]


def test_a_draft_cannot_promise_a_change_or_stop_at_the_greeting():
    from recovery_api.desk.agent import safe_reply

    facts = ["Both systems say Basic."]
    promised = "Hello Hugo, both of our systems currently show that your account is on the Basic plan. We will make sure to update your support status. Customer Support"
    assert "update" not in safe_reply(promised, "Hugo", facts) and "Basic plan" in safe_reply(promised, "Hugo", facts)
    assert facts[0] in safe_reply("Hello Hugo,", "Hugo", facts)
    assert facts[0] in safe_reply("Hello Hugo. We'll refund you today.", "Hugo", facts)
    honest = "Hello Finn,\n\nA refund of $49 was made on 2026-12-11. A colleague will review the transaction.\n\nCustomer Support"
    assert safe_reply(honest, "Finn", facts) == honest


def test_keyword_baseline_returns_known_findings():
    for case in load("development"):
        assert set(keyword_rules(case)["codes"]) <= set(ACTIONS)
