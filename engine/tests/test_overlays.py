from __future__ import annotations

import json
from typing import Any, ClassVar

from storycut_engine.pipeline import overlays

SCENES = [
    {"id": "a", "text": "On 29 May 1453 the city fell."},
    {"id": "b", "text": "The sultan brought 80,000 men."},
    {"id": "c", "text": "Nothing to show here."},
]


def test_catalog_lists_known_templates() -> None:
    cat = overlays.catalog()
    assert "big_date" in cat and "quote" in cat
    assert cat["big_date"]["params"].keys() == {"date", "caption"}
    text = overlays.catalog_text()
    assert text.count("\n") == len(cat) - 1
    assert "- quote (quote) — words of a real person" in text


def test_clean_suggestions_keeps_valid_ones() -> None:
    items: list[Any] = [
        {
            "scene": 2,
            "template": "Stat-Counter",
            "anchor": " 80,000\n men ",
            "params": {"value": 80000, "caption": "men", "extra": "x"},
        },
        {
            "scene": "1",
            "template": "big_date",
            "anchor": "29 May 1453",
            "params": {"date": "29 May 1453"},
        },
        {"scene": 1, "template": "quote", "params": {"quote": "second for scene 1"}},
        {"scene": 4, "template": "quote", "params": {"quote": "no such scene"}},
        {"scene": 3, "template": "unknown", "params": {"x": "y"}},
        {"scene": 3, "template": "key_term", "params": {"term": "  ", "definition": None}},
        "junk",
        {"scene": True, "template": "quote", "params": {"quote": "bool scene"}},
    ]
    out = overlays.clean_suggestions(items, ["a", "b", "c"])
    assert out == [
        {
            "scene_id": "a",
            "kind": "date",
            "template_id": "big_date",
            "anchor": "29 May 1453",
            "params": {"date": "29 May 1453", "caption": ""},
        },
        {
            "scene_id": "b",
            "kind": "number",
            "template_id": "stat_counter",
            "anchor": "80,000 men",
            "params": {"value": "80000", "caption": "men"},
        },
    ]


def test_multiline_texts_keep_indent() -> None:
    items = [
        {
            "scene": 1,
            "template": "family_tree",
            "params": {
                "title": "T",
                "people": "Manuel II — 1350–1425  \r\n\n  John VIII\n  Thomas",
            },
        },
        {
            "scene": 2,
            "template": "bar_chart",
            "params": {"items": ["A — 1", "B — 2.0"], "title": " Ranks\n"},
        },
    ]
    out = overlays.clean_suggestions(items, ["a", "b"])
    assert out[0]["params"]["people"] == "Manuel II — 1350–1425\n  John VIII\n  Thomas"
    assert out[1]["params"] == {"title": "Ranks", "items": "A — 1\nB — 2.0", "unit": ""}


class FakeChain:
    def __init__(self, answer: dict[str, Any]) -> None:
        self.answer = answer
        self.prompts: list[str] = []

    async def generate(self, messages: Any, **_: Any) -> tuple[str, str]:
        self.prompts.append(messages[-1]["content"])
        return json.dumps(self.answer), "fake"


async def test_suggest_job() -> None:
    chain = FakeChain(
        {
            "overlays": [
                {
                    "scene": 2,
                    "template": "stat_counter",
                    "anchor": "80,000",
                    "params": {"value": "80,000", "caption": "men of the sultan"},
                }
            ]
        }
    )
    handler = overlays.make_handlers(chain)["overlays.suggest"]  # type: ignore[arg-type]

    class Ctx:
        params: ClassVar[dict[str, Any]] = {
            "language": "en",
            "topic": {"title": "Fall"},
            "chapter_title": "Siege",
            "scenes": SCENES,
        }

        def progress(self, *_: Any) -> None:
            pass

    result = await handler(Ctx())  # type: ignore[arg-type]
    assert result["provider"] == "fake"
    assert result["overlays"] == [
        {
            "scene_id": "b",
            "kind": "number",
            "template_id": "stat_counter",
            "anchor": "80,000",
            "params": {"value": "80,000", "caption": "men of the sultan"},
        }
    ]
    assert "2. The sultan brought 80,000 men." in chain.prompts[0]
    assert "- army_compare (comparison)" in chain.prompts[0]


def test_alias_entry_makes_its_template_with_fixed_texts() -> None:
    items = [{"scene": 1, "template": "steps_list", "anchor": "first", "params": {"items": "A\nB"}}]
    [step] = overlays.clean_suggestions(items, ["s1"])
    assert step["template_id"] == "bullet_list" and step["kind"] == "steps"
    assert step["params"] == {"title": "", "items": "A\nB", "style": "numbers"}
