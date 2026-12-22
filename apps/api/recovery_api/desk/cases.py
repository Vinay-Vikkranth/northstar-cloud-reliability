"""Fictional support messages and the records behind each one."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

DATA = Path(__file__).resolve().parents[4] / "datasets" / "support_desk"
SPLITS = ("development", "evaluation")


@lru_cache
def load(split: str) -> tuple[dict, ...]:
    if split not in SPLITS:
        raise ValueError("unknown split")
    return tuple(json.loads((DATA / f"{split}.json").read_text(encoding="utf-8"))["cases"])


def find(case_id: str) -> dict | None:
    return next((case for split in SPLITS for case in load(split) if case["id"] == case_id), None)


def scorecard() -> dict | None:
    path = DATA / "scorecard.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
