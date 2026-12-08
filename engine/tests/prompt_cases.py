"""Prompt cases shared with the web engine: both must render identical prompts.

Regenerate the fixture after changing a prompt or writing.py:
    uv run python -m tests.prompt_cases
then make app/src/web/pipeline/writing.test.ts pass too.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from storycut_engine.pipeline import music, overlays, sfx, storyboard, writing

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
    (
        "storyboard",
        "de",
        {
            "topic": TOPIC,
            "title": "Der letzte Tag",
            "genre": "top_n",
            "style": "dark",
            "chapter_title": "Die Kette",
            "previous": "  Karte des\nBosporus ",
            "scenes": [
                {
                    "id": "a",
                    "text": "Im Frühjahr  1453\nwartete die Stadt.",
                    "duration_us": 6_449_999,
                },
                {"id": "b", "text": "Die Flotte kam.", "duration_us": 7_050_000},
            ],
        },
    ),
    (
        "storyboard",
        "en",
        {"topic": TOPIC, "scenes": [{"id": "a", "text": "One.", "duration_us": 0}]},
    ),
    (
        "overlays",
        "ru",
        {
            "topic": TOPIC,
            "title": "Последний день",
            "genre": "documentary",
            "style": "dark_mood",
            "chapter_title": "Цепь",
            "scenes": [
                {"id": "a", "text": "29 мая  1453 года\nгород пал."},
                {"id": "b", "text": "Султан привёл 80 000 воинов."},
            ],
        },
    ),
    (
        "music",
        "ru",
        {
            "topic": TOPIC,
            "title": "Последний день",
            "genre": "documentary",
            "style": "dark_mood",
            "chapters": [
                {"id": "c1", "title": "Цепь", "text": "Весной  1453 года\nгород ждал."},
                {"id": "c2", "title": "", "text": "Штурм начался на рассвете."},
            ],
        },
    ),
    (
        "music_moments",
        "de",
        {
            "topic": TOPIC,
            "title": "Der letzte Tag",
            "genre": "documentary",
            "style": "dark_mood",
            "chapter_title": "Der Sturm",
            "scenes": [
                {"id": "a", "text": "Im Morgengrauen  begann\nder Sturm."},
                {"id": "b", "text": "Der Kaiser fiel."},
            ],
        },
    ),
    (
        "ambience",
        "ru",
        {
            "topic": TOPIC,
            "title": "Последний день",
            "genre": "documentary",
            "style": "dark_mood",
            "chapter_title": "Штурм",
            "scenes": [
                {"id": "a", "text": "Ночью  шёл\nдождь."},
                {"id": "b", "text": "На рассвете ударили пушки."},
            ],
        },
    ),
    (
        "spots",
        "es",
        {
            "topic": TOPIC,
            "title": "El último día",
            "genre": "documentary",
            "style": "dark_mood",
            "chapter_title": "El asalto",
            "scenes": [
                {"id": "a", "text": "Al amanecer  sonaron\nlos cañones."},
                {"id": "b", "text": "El emperador firmó la orden."},
            ],
        },
    ),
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
    elif kind == "storyboard":
        prompt = storyboard.describe_prompt(params)
    elif kind == "overlays":
        prompt = overlays.suggest_prompt(params)
    elif kind == "music":
        prompt = music.plan_prompt(params)
    elif kind == "music_moments":
        prompt = music.moments_prompt(params)
    elif kind == "ambience":
        prompt = sfx.ambience_prompt(params)
    elif kind == "spots":
        prompt = sfx.spots_prompt(params)
    else:
        prompt = writing.rewrite_prompt(params)
    return [m["content"] for m in writing.messages(language, prompt)]


def build() -> list[dict[str, Any]]:
    return [
        {"kind": k, "language": lang, "params": p, "expected": render_case(k, lang, p)}
        for k, lang, p in CASES
    ]


if __name__ == "__main__":
    text = json.dumps(build(), ensure_ascii=False, indent=1) + "\n"
    FIXTURE.write_text(text, "utf-8", newline="\n")  # LF on Windows too
    print(f"wrote {FIXTURE}")
