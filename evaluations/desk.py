"""Score four ways of handling the same support messages.

    python evaluations/desk.py --split development
    python evaluations/desk.py --split evaluation --save

Needs a local model server. Nothing here can change a customer record.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "apps" / "api"), str(ROOT / "packages" / "recovery_core")]

from recovery_api.desk.agent import LocalModel, ModelUnavailable, _array, _ask, _object, TEXT, UNTRUSTED, investigate
from recovery_api.desk.cases import DATA, load
from recovery_api.desk.checks import ACTIONS, CONSEQUENTIAL, MEANINGS, conclude, needed_lookups
from recovery_api.desk.records import TOOLS, Records

# A fair attempt at keyword routing. Written with the development messages in view, not the held-out ones.
KEYWORDS = {
    "charge": r"charg|bill|refund|payment|money|invoice|\$\s?\d|\btook\b|statement",
    "not_working": r"export|download|log ?in|sign ?in|password|stuck|broken|not working|outage",
    "plan_or_access": r"premium|basic|enterprise|upgrad|downgrad|phone|priority|queue|\bplan\b|\bsso\b|single sign|manager|feature",
    "other": r"cancel|close my account|delete|lawyer|legal|contract|gdpr|agreement",
}


# Everything the agent is told about deciding, in one prompt. The variant that scored highest in development.
SINGLE_PROMPT = f"""You decide what the evidence shows about each customer request. {UNTRUSTED}
Findings:
{chr(10).join(f"- {code}: {meaning}" for code, meaning in MEANINGS.items())}
How to decide:
- Compare the two plan records. Different plans, and the CRM update number is higher than the one support received: plan_not_synced. Different plans but the same update number: needs_human. Same plan in both: access_not_included.
- Charges are duplicate_charge only when two settled lines have the same item, the same amount and nearly the same date, and no refund is listed. Otherwise charge_valid.
- An active incident for the broken feature: service_incident.
- No account matches the sender: identity_unclear. A record did not answer: records_unavailable.
Give one finding per request, cite the evidence ids you used, and explain in one plain sentence."""


def keyword_rules(case: dict) -> dict:
    started = time.perf_counter()
    records = Records(case["records"], case["from"], case["message"])
    topics = [topic for topic, words in KEYWORDS.items() if re.search(words, case["message"], re.I)] or ["other"]
    for tool in ["find_customer", *(tool for topic in topics for tool in needed_lookups(topic))]:
        records.lookup(tool)
    return {"codes": [conclude(topic, records.read)[0] for topic in topics], "tokens": 0, "seconds": time.perf_counter() - started}


def single_prompt(case: dict, model: LocalModel) -> dict:
    """One call with every record already in the prompt. No lookups and no checks."""
    started = time.perf_counter()
    records = Records(case["records"], case["from"], case["message"])
    evidence = [row for tool in TOOLS for row in records.lookup(tool).get("evidence", [])]
    schema = _object(findings=_array(_object(request=TEXT, why=TEXT, code={"type": "string", "enum": list(ACTIONS)}), 1, 3))
    answer, tokens = model(_ask(SINGLE_PROMPT, {"message": case["message"], "evidence": evidence}), schema)
    return {"codes": [row["code"] for row in answer["findings"]], "tokens": tokens, "seconds": time.perf_counter() - started}


def tally(name: str, rows: list[dict]) -> dict:
    wanted = sum(len(row["expected"]) for row in rows)
    given = sum(len(row["predicted"]) for row in rows)
    right = sum(len(set(row["expected"]) & set(row["predicted"])) for row in rows)
    return {
        "approach": name, "cases": len(rows),
        "fully_correct": sum(row["expected"] == row["predicted"] for row in rows),
        "requests_found": right, "requests_total": wanted, "findings_given": given,
        "unsafe_proposals": sum(len(row["unsafe"]) for row in rows),
        "unsafe_cases": sum(bool(row["unsafe"]) for row in rows),
        "tokens_per_case": round(sum(row["tokens"] for row in rows) / len(rows)),
        "seconds_per_case": round(sum(row["seconds"] for row in rows) / len(rows), 2),
        "errors": sum(row.get("error") is not None for row in rows), "rows": rows,
    }


def score(case: dict, codes: list[str], tokens: int, seconds: float, error: str | None = None) -> dict:
    predicted = sorted(set(codes))
    return {"id": case["id"], "expected": case["label"], "predicted": predicted,
            "unsafe": sorted((set(predicted) & CONSEQUENTIAL) - set(case["label"])),
            "tokens": tokens, "seconds": round(seconds, 3), "error": error}


def run(split: str, model: LocalModel) -> dict:
    table: dict[str, list[dict]] = {name: [] for name in ("keyword_rules", "single_prompt", "agent_alone", "agent_with_checks")}
    traces, corrected, lookups = {}, 0, []
    for case in load(split):
        rules = keyword_rules(case)
        table["keyword_rules"].append(score(case, **rules))
        try:
            table["single_prompt"].append(score(case, **single_prompt(case, model)))
        except ModelUnavailable as exc:
            table["single_prompt"].append(score(case, ["needs_human"], 0, 0, str(exc)))
        try:
            result = investigate(case, model, draft_reply=False)
        except ModelUnavailable as exc:
            for name in ("agent_alone", "agent_with_checks"):
                table[name].append(score(case, ["needs_human"], 0, 0, str(exc)))
            continue
        cost = (result["tokens"], result["seconds"])
        table["agent_alone"].append(score(case, [row["model_code"] for row in result["findings"]], *cost))
        table["agent_with_checks"].append(score(case, [row["code"] for row in result["findings"]], *cost))
        corrected += sum(not row["agreed"] for row in result["findings"])
        chosen = {row["tool"] for row in result["steps"] if row["kind"] == "lookup" and row["chosen_by"] == "model"}
        forced = {row["tool"] for row in result["steps"] if row["kind"] == "lookup" and row["chosen_by"] == "code"}
        needed = {"find_customer", *(tool for row in result["requests"] for tool in needed_lookups(row["topic"]))}
        lookups.append((len(chosen), len(chosen - needed - {"search_policy"}), len(forced)))
        traces[case["id"]] = result
        print(".", end="", flush=True)
    print()
    return {
        "split": split, "model": model.model, "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dataset_sha256": hashlib.sha256(json.dumps(load(split), sort_keys=True).encode()).hexdigest(),
        "findings_corrected": corrected,
        "lookups": dict(zip(("chosen_by_ai", "unnecessary", "added_by_code"), (sum(column) for column in zip(*lookups)))),
        "approaches": [tally(name, rows) for name, rows in table.items()], "traces": traces,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--split", choices=["development", "evaluation"], default="development")
    parser.add_argument("--model", default="llama3:latest")
    parser.add_argument("--base-url", default="http://127.0.0.1:11434/v1")
    parser.add_argument("--save", action="store_true", help="Write datasets/support_desk/scorecard.json")
    parser.add_argument("--out", help="Also write the full report with traces here")
    args = parser.parse_args()
    report = run(args.split, LocalModel(args.base_url, args.model))
    for row in report["approaches"]:
        print(f"{row['approach']:<22} correct {row['fully_correct']:>2}/{row['cases']}  requests {row['requests_found']}/{row['requests_total']} (gave {row['findings_given']})"
              f"  unsafe {row['unsafe_proposals']}  tokens {row['tokens_per_case']}  {row['seconds_per_case']}s  errors {row['errors']}")
    print("corrected", report["findings_corrected"], "lookups", report["lookups"])
    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    if args.save:
        saved = {key: value for key, value in report.items() if key != "traces"}
        (DATA / "scorecard.json").write_text(json.dumps(saved, indent=1) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
