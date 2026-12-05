# ruff: noqa: RUF001
"""Prompt cases shared with the web engine: both must render identical prompts.

Regenerate the fixture after changing a prompt or writing.py:
    uv run python -m tests.prompt_cases
then make app/src/web/pipeline/writing.test.ts pass too.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from storycut_engine.pipeline import writing

FIXTURE = Path(__file__).parent / "fixtures" / "prompt_cases.json"

CONCEPT = {
    "title": "Последний день Византии",
    "logline": "Город держится 53 дня.",
    "angle": "Глазами защитников",
    "chapters": [
        {"title": "Цепь", "beats": ["Цепь через Золотой Рог", "Флот Мехмеда"]},
        {"title": "Корабли по суше", "beats": ["Волок"]},
        {"title": "Штурм", "beats": []},
    ],
}
TOPIC = {"title": "Падение Константинополя", "summary": "1453", "hook": "Конец империи"}
NARRATION = {"genre": "top_n", "pace": "fast", "duration_min": 33}

CASES: list[tuple[str, str, dict[str, Any]]] = [
    ("topics", "ru", {"query": "средневековье", "count": 12}),
    ("topics", "en", {"query": "space", "avoid": ["Apollo 13"], "similar_to": TOPIC}),
    ("concepts", "de", {"topic": TOPIC, "narration": NARRATION}),
    ("refine", "ru", {"topic": TOPIC, "concept": CONCEPT, "instruction": "больше интриги"}),
    ("merge", "es", {"topic": TOPIC, "concepts": [CONCEPT, CONCEPT]}),
    (
        "chapter",
        "ru",
        {"topic": TOPIC, "narration": NARRATION, "concept": CONCEPT, "chapter_index": 0},
    ),
    (
        "chapter",
        "ru",
        {"topic": TOPIC, "concept": CONCEPT, "chapter_index": 2, "previous_ending": "И тогда…"},
    ),
    ("rewrite", "ru", {"mode": "shorten", "text": "Текст.", "context": "Фильм"}),
]


def render_case(kind: str, language: str, params: dict[str, Any]) -> list[str]:
    params = {**params, "language": language}
    if kind == "topics":
        prompt = writing.topics_prompt(params)
    elif kind == "concepts":
        prompt = writing.concepts_prompt(params)
    elif kind == "refine":
        prompt = writing.refine_prompt(params)
    elif kind == "merge":
        prompt = writing.merge_prompt(params)
    elif kind == "chapter":
        prompt = writing.chapter_prompt(params)[0]
    else:
        prompt = writing.rewrite_prompt(params)
    return [m["content"] for m in writing.messages(language, prompt)]


def build() -> list[dict[str, Any]]:
    return [
        {"kind": k, "language": lang, "params": p, "expected": render_case(k, lang, p)}
        for k, lang, p in CASES
    ]


if __name__ == "__main__":
    FIXTURE.write_text(json.dumps(build(), ensure_ascii=False, indent=1) + "\n", "utf-8")
    print(f"wrote {FIXTURE}")
