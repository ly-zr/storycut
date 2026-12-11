"""Version history (ADR 0017): snapshot requests, summaries and thinning of old snapshots.

The summary and the thinning rules repeat app/src/lib/versions.ts; both are checked against
tests/fixtures/version_parity.json.
"""

from __future__ import annotations

import hashlib
import json
import math
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field

SnapshotKind = Literal["manual", "auto", "ai", "restore", "import"]

KEEP_RECENT = 20
HOURLY_FOR_S = 48 * 3600
DAILY_FOR_S = 30 * 86400
MAX_AUTO = 60
MAX_KEPT = 100
MAX_LABEL = 120


class SnapshotRequest(BaseModel):
    kind: SnapshotKind = "manual"
    reason: str | None = Field(None, max_length=40, pattern=r"^[a-z_]+$")
    label: str = Field("", max_length=MAX_LABEL * 2)


def clean_label(label: str | None) -> str:
    return (label or "").strip()[:MAX_LABEL]


def _record(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def summarize(project: Any) -> dict[str, Any]:
    """A short description of a project for the history list (any parsed project file)."""
    p = _record(project)
    chapters = [_record(c) for c in _list(_record(p.get("script")).get("chapters"))]
    words = 0
    for chapter in chapters:
        for paragraph in map(_record, _list(chapter.get("paragraphs"))):
            text = paragraph.get("text")
            if isinstance(text, str):
                words += len(text.split())
    timeline = _record(p.get("timeline"))
    clips = sum(len(_list(_record(t).get("clips"))) for t in _list(timeline.get("tracks")))
    duration = timeline.get("duration_us")
    finite = (
        isinstance(duration, int | float)
        and not isinstance(duration, bool)
        and math.isfinite(duration)
    )
    title = p.get("title")
    return {
        "title": title if isinstance(title, str) else "",
        "chapters": len(chapters),
        "words": words,
        "scenes": len(_list(p.get("scenes"))),
        "clips": clips,
        "assets": len(_record(p.get("assets"))),
        "duration_us": max(0, math.floor(duration + 0.5)) if finite else 0,
    }


def fingerprint(project: Any) -> str:
    """SHA-256 of the project without updated_at: equal for states saved again unchanged."""
    data = {k: v for k, v in _record(project).items() if k != "updated_at"}
    text = json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class ThinItem:
    name: str
    saved_at: float
    kept: bool


def snapshots_to_delete(items: Iterable[ThinItem], now: float) -> list[str]:
    """Names of the snapshots to delete; the same rules as snapshotsToDelete in versions.ts."""
    newest = sorted(items, key=lambda i: i.name, reverse=True)
    remove = [i.name for i in newest if i.kept][MAX_KEPT:]
    seen: set[str] = set()
    survivors = 0
    for index, item in enumerate(i for i in newest if not i.kept):
        age = now - item.saved_at
        if age < HOURLY_FOR_S:
            bucket: str | None = f"h{math.floor(item.saved_at / 3600)}"
        elif age < DAILY_FOR_S:
            bucket = f"d{math.floor(item.saved_at / 86400)}"
        else:
            bucket = None
        if index < KEEP_RECENT:
            if bucket:
                seen.add(bucket)
            survivors += 1
            continue
        if bucket is None or bucket in seen or survivors >= MAX_AUTO:
            remove.append(item.name)
            continue
        seen.add(bucket)
        survivors += 1
    return remove
