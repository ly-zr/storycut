"""Prompt cases shared with the web engine: both must render identical prompts.

Regenerate the fixture after changing a prompt or writing.py:
    uv run python -m tests.prompt_cases
then make app/src/web/pipeline/writing.test.ts pass too.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from storycut_engine.pipeline import (
    facts,
    music,
    overlays,
    publish,
    sfx,
    shorts,
    storyboard,
    translate,
    writing,
)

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
# The narrator's measured speech rate replaces the pace's rate.
NARRATION_RATE = {**NARRATION, "words_per_minute": 128}
# A Short (ADR 0087): one chapter, counted in seconds.
SHORT = {"genre": "documentary", "pace": "fast", "format": "short", "duration_s": 40}
# A Shorts genre adds its structure to the Short's rules (ADR 0088).
SHORT_MYTH = {**SHORT, "genre": "myth_or_truth"}
SHORT_CONCEPT = {"title": "Цепь", "logline": "", "angle": "", "chapters": [CONCEPT["chapters"][0]]}

LONG_EXTRACT = (
    "Падение Константинополя — захват столицы Византийской империи османскими войсками"
    " 29 мая 1453 года.\n\n== Осада ==\n"
    + " ".join(["Осада длилась 53 дня, город защищали около 7000 воинов."] * 16)
    + "\nМехмед II вступил в город в тот же день.\n\n== Память ==\nО событии писали хронисты."
)


def _snak(kind: str, value: dict[str, Any]) -> dict[str, Any]:
    return {"mainsnak": {"datavalue": {"type": kind, "value": value}}}


WIKIDATA_CLAIMS = {
    "P585": [
        _snak("time", {"time": "+1453-05-29T00:00:00Z", "precision": 11}),
        _snak("time", {"time": "+1453-00-00T00:00:00Z", "precision": 9}),
    ],
    "P580": [_snak("time", {"time": "-0480-00-00T00:00:00Z", "precision": 7})],
    "P1120": [_snak("quantity", {"amount": "+4000", "unit": "1"})],
    "P2046": [
        _snak("quantity", {"amount": "+12.5", "unit": "http://www.wikidata.org/entity/Q712226"})
    ],
    "P31": [_snak("wikibase-entityid", {"id": "Q178561"})],
}

CASES: list[tuple[str, str, dict[str, Any]]] = [
    ("topics", "ru", {"query": "средневековье", "count": 12}),
    ("topics", "en", {"query": "space", "avoid": ["Apollo 13"], "similar_to": TOPIC}),
    ("concepts", "de", {"topic": TOPIC, "narration": NARRATION}),
    ("refine", "ru", {"topic": TOPIC, "concept": CONCEPT, "instruction": "больше интриги"}),
    ("merge", "es", {"topic": TOPIC, "concepts": [CONCEPT, CONCEPT]}),
    ("concepts", "en", {"topic": TOPIC, "narration": {"genre": "custom_genre"}}),
    ("concepts", "ru", {"topic": TOPIC, "narration": SHORT}),
    ("concepts", "ru", {"topic": TOPIC, "narration": NARRATION_RATE}),
    ("concepts", "en", {"topic": TOPIC, "narration": SHORT_MYTH}),
    # A chapter count chosen in the wizard (ADR 0096).
    ("concepts", "en", {"topic": TOPIC, "narration": {"duration_min": 30, "chapters": 6}}),
    (
        "chapter",
        "en",
        {"topic": TOPIC, "narration": SHORT, "concept": SHORT_CONCEPT, "chapter_index": 0},
    ),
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
    (
        "chapter",
        "ru",
        {
            "topic": TOPIC,
            "concept": {**CONCEPT, "hook": "Цепь", "payoff": "Конец империи"},
            "chapter_index": 1,
            "earlier": ["Стены стояли тысячу лет."],
        },
    ),
    ("rewrite", "ru", {"mode": "shorten", "text": "Текст.", "context": "Фильм"}),
    # "Extend to duration": new paragraphs inside a chapter and a new chapter between two.
    (
        "extend",
        "ru",
        {
            "topic": TOPIC,
            "narration": NARRATION_RATE,
            "concept": CONCEPT,
            "mode": "paragraphs",
            "chapter_index": 1,
            "count": 2,
            "words": 180,
            "before": "Корабли поползли по брёвнам.",
            "after": "К утру флот стоял в Золотом Роге.",
        },
    ),
    (
        "extend",
        "en",
        {
            "topic": TOPIC,
            "narration": NARRATION,
            "concept": CONCEPT,
            "mode": "chapter",
            "after_chapter_index": 0,
            "words": 600,
            "before": "The chain held.",
        },
    ),
    (
        "storyboard",
        "de",
        {
            "topic": TOPIC,
            "title": "Der letzte Tag",
            "genre": "top_n",
            "style": "dark",
            "chapter_title": "Die Kette",
            "media": "video",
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
        "overlays",
        "en",
        {
            "topic": TOPIC,
            "title": "The last day",
            "format": "short",
            "scenes": [{"id": "a", "text": "In 1453 the city fell."}],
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
        "music",
        "en",
        {
            "topic": TOPIC,
            "genre": "custom_genre",
            "chapters": [{"id": "c1", "title": "One", "text": "Text."}],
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
    (
        "facts_extract",
        "ru",
        {
            "topic": TOPIC,
            "title": "Последний день",
            "chapter_title": "Штурм",
            "paragraphs": [
                {"id": "p1", "text": "29 мая  1453 года\nгород пал."},
                {"id": "p2", "text": "Султану Мехмеду II был 21 год."},
            ],
        },
    ),
    (
        "facts_verify",
        "ru",
        {
            "claims": [
                {
                    "claim": "Constantinople fell on 29 May 1453.",
                    "quote": "29 мая 1453 года город пал",
                    "page": {
                        "wiki": "ru",
                        "title": "Падение Константинополя",
                        "url": "https://ru.wikipedia.org/wiki/Падение_Константинополя",
                        "extract": LONG_EXTRACT,
                        "entity": {
                            "id": "Q190029",
                            "labels": {"en": {"value": "Fall of Constantinople"}},
                            "claims": WIKIDATA_CLAIMS,
                        },
                    },
                },
                {"claim": "Mehmed II was 21.", "quote": "был 21 год", "page": None},
            ]
        },
    ),
    (
        "translate",
        "en",
        {
            "source_language": "ru",
            "context": "Падение Константинополя",
            "title": "Последний  штурм",
            "glossary": [{"source": "Мехмед II", "target": "Mehmed II"}],
            "items": [
                {"id": "p1", "parts": ["29 мая 1453 года султан", "отдал приказ «вперёд»."]},
                {"id": "p2", "parts": ["[[voice:quote:tense]]Город пал![[/voice]] [[pause:600]]"]},
            ],
        },
    ),
    (
        "translate",
        "de",
        {
            "source_language": "en",
            "kind": "texts",
            "items": [{"id": "c1.caption", "parts": ["Siege of Constantinople\nApril 1453"]}],
        },
    ),
    (
        "translate",
        "en",
        {
            "source_language": "ru",
            "kind": "gist",
            "context": "Падение Константинополя",
            "items": [{"id": "g0", "parts": ["Город держится 53 дня."]}],
        },
    ),
    (
        "youtube",
        "ru",
        {
            "topic": TOPIC,
            "title": "Последний  день Византии",
            "genre": "documentary",
            "duration_us": 1_984_000_000,
            "chapters": [
                {"title": "Цепь", "text": "Весной  1453 года\nгород ждал."},
                {"title": "", "text": "Штурм начался на рассвете."},
            ],
        },
    ),
    ("youtube", "en", {"topic": TOPIC, "chapters": [{"title": "One", "text": "Text."}]}),
    # Moments for Shorts (ADR 0088).
    (
        "shorts_pick",
        "ru",
        {
            "topic": TOPIC,
            "title": "Последний  день Византии",
            "genre": "top_n",
            "count": 3,
            "max_s": 60,
            "scenes": [
                {
                    "text": "Весной  1453 года\nгород ждал.",
                    "start_us": 650_000,
                    "end_us": 7_349_999,
                },
                {"text": "Цепь перекрыла залив.", "start_us": 7_350_000, "end_us": 14_050_000},
                {"text": "И флот встал.", "start_us": 59_950_000, "end_us": 3_725_000_000},
            ],
            "taken": [{"start_us": 61_000_000, "end_us": 95_400_000}],
        },
    ),
    (
        "shorts_pick",
        "en",
        {"scenes": [{"text": "One.", "start_us": 0, "end_us": 1_000_000}], "max_s": 30},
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
    elif kind == "extend":
        prompt = writing.extend_prompt(params)[0]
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
    elif kind == "facts_extract":
        prompt = facts.extract_prompt(params)
    elif kind == "facts_verify":
        prompt = facts.verify_prompt(language, params["claims"])
    elif kind == "translate":
        prompt = translate.translate_prompt(params)
    elif kind == "youtube":
        prompt = publish.youtube_prompt(params)
    elif kind == "shorts_pick":
        prompt = shorts.pick_prompt(params)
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
