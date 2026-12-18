"""Step 8: suggestions of motion graphics from the script.

The interface submits `overlays.suggest` with the scenes of one chapter (or a part of it). The
text model marks what deserves an on-screen graphic (dates, numbers, places, quotations…) and
fills a template from the catalogue (prompts/overlay_catalog.json) for it, with the words
of the scene at which the graphic should appear. The interface places the suggestions on the
graphics track by word timings (app/src/motion/autoplace.ts, ADR 0031). The web engine
mirrors this module in app/src/web/pipeline/overlays.ts.
"""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from .storyboard import MAX_SCENES_PER_JOB, SceneText
from .writing import Topic, language_name, messages, topic_block

CATALOG_PATH = Path(__file__).parent.parent / "prompts" / "overlay_catalog.json"
MAX_ANCHOR = 80
MAX_VALUE = 600


@cache
def catalog() -> dict[str, dict[str, Any]]:
    """Templates the model may suggest, by id: their kind and texts."""
    data = json.loads(CATALOG_PATH.read_text("utf-8"))
    return {item["id"]: item for item in data["templates"]}


# A Short wants graphics in nearly every scene, big and simple (ADR 0089).
SHORT_RULE = (
    "\n- This is a vertical Short of under a minute: scenes last 1.5 to 3 seconds and the viewer "
    "must be held every second. Give a graphic to nearly every scene, as big and simple as "
    "possible: one number, one date, one place, one short term, or a list of at most 3 short "
    "items. Keep every text to a few words."
)


def catalog_text() -> str:
    lines = []
    for tpl in catalog().values():
        texts = "; ".join(f'"{key}": {hint}' for key, hint in tpl["params"].items())
        lines.append(f"- {tpl['id']} ({tpl['kind']}) — {tpl['use']}. Texts: {texts}")
    return "\n".join(lines)


class SuggestParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: str = "en"
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    genre: str = "documentary"
    style: str = "dramatic"
    chapter_title: str = ""
    format: Literal["long", "short"] = "long"
    scenes: list[SceneText] = Field(min_length=1, max_length=MAX_SCENES_PER_JOB)


class SuggestAnswer(BaseModel):
    model_config = ConfigDict(extra="ignore")

    overlays: list[Any] = Field(default_factory=list)


def _clean_text(value: Any) -> str:
    return " ".join(str(value or "").split())


def _text_of(value: Any) -> str:
    """A text of a template: lines kept (with their indent), blank lines and ends dropped."""
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, list):
        value = "\n".join(_text_of(v) for v in value)
    lines = [line.rstrip() for line in str(value).replace("\r\n", "\n").split("\n")]
    lines = [line for line in lines if line.strip()]
    if len(lines) == 1:
        return _clean_text(lines[0])[:MAX_VALUE]
    return "\n".join(lines)[:MAX_VALUE]


def _scene_number(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return 0


def clean_suggestions(items: list[Any], scene_ids: list[str]) -> list[dict[str, Any]]:
    """Valid suggestions, at most one per scene (the first), in scene order."""
    by_scene: dict[int, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        number = _scene_number(item.get("scene"))
        if not 1 <= number <= len(scene_ids) or number in by_scene:
            continue
        template_id = _clean_text(item.get("template")).lower().replace(" ", "_").replace("-", "_")
        spec = catalog().get(template_id)
        if spec is None:
            continue
        raw = item.get("params")
        raw = raw if isinstance(raw, dict) else {}
        params = {key: _text_of(raw.get(key)) for key in spec["params"]}
        if not any(params.values()):
            continue
        by_scene[number] = {
            "scene_id": scene_ids[number - 1],
            "kind": spec["kind"],
            # An alias entry (steps_list) makes another template, with texts of its own.
            "template_id": spec.get("template", template_id),
            "anchor": _clean_text(item.get("anchor"))[:MAX_ANCHOR],
            "params": {**params, **spec.get("fixed", {})},
        }
    return [by_scene[n] for n in sorted(by_scene)]


def suggest_prompt(params: dict[str, Any]) -> str:
    p = SuggestParams(**params)
    scenes = "\n".join(f"{index + 1}. {_clean_text(s.text)}" for index, s in enumerate(p.scenes))
    return render(
        "overlays",
        topic=topic_block(Topic(**p.topic)),
        title=_clean_text(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        style=p.style.replace("_", " "),
        chapter_title=_clean_text(p.chapter_title),
        count=len(p.scenes),
        scenes=scenes,
        catalog=catalog_text(),
        language_name=language_name(p.language),
        format_rule=SHORT_RULE if p.format == "short" else "",
    )


def make_handlers(chain: LlmChain) -> dict[str, Any]:
    async def suggest(ctx: JobContext) -> dict[str, Any]:
        params = SuggestParams(**ctx.params)
        count = len(params.scenes)
        ctx.progress(0.05, f"reading {count} scene(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, suggest_prompt(ctx.params)),
            SuggestAnswer,
            temperature=0.4,
            max_tokens=max(2048, count * 200),
        )
        items: list[Any] = answer.overlays  # type: ignore[attr-defined]
        overlays = clean_suggestions(items, [s.id for s in params.scenes])
        return {"overlays": overlays, "provider": provider}

    return {"overlays.suggest": suggest}


def register_overlays(queue: JobQueue, chain: LlmChain) -> None:
    for kind, handler in make_handlers(chain).items():
        queue.register(kind, handler, JobPool.CPU)
