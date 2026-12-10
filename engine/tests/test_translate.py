from __future__ import annotations

import json
from typing import Any, ClassVar

import pytest
from pydantic import ValidationError

from storycut_engine.pipeline import translate

PARAMS: dict[str, Any] = {
    "source_language": "ru",
    "language": "en",
    "context": "Падение Константинополя",
    "title": "Штурм",
    "glossary": [{"source": "Мехмед II", "target": "Mehmed II"}],
    "items": [
        {"id": "p1", "parts": ["Султан Мехмед II", "отдал приказ."]},
        {"id": "p2", "parts": ["Город пал."]},
    ],
}


class FakeChain:
    def __init__(self, *answers: dict[str, Any]) -> None:
        self.answers = list(answers)
        self.prompts: list[str] = []

    async def generate(self, messages: Any, **_: Any) -> tuple[str, str]:
        self.prompts.append(messages[-1]["content"])
        return json.dumps(self.answers.pop(0), ensure_ascii=False), "fake"


class Ctx:
    params: ClassVar[dict[str, Any]] = PARAMS

    def progress(self, *_: Any) -> None:
        pass


def test_prompt_lists_parts_glossary_and_title() -> None:
    prompt = translate.translate_prompt(PARAMS)
    assert "from Russian into English" in prompt
    assert "Video: Падение Константинополя" in prompt
    assert "  - Мехмед II → Mehmed II" in prompt
    assert 'Chapter title: "Штурм"' in prompt
    assert '"parts": [\n   "Султан Мехмед II",\n   "отдал приказ."\n  ]' in prompt
    assert '"title": "the translated chapter title"' in prompt


def test_texts_prompt_has_no_title() -> None:
    prompt = translate.translate_prompt(
        {**PARAMS, "kind": "texts", "glossary": [], "items": [{"id": "a", "parts": ["1453"]}]}
    )
    assert "on-screen texts" in prompt
    assert "Chapter title" not in prompt
    assert '"title": ""' in prompt
    assert "(none yet)" in prompt


@pytest.mark.parametrize(
    "change",
    [
        {"language": "ru"},
        {"language": "fr"},
        {"items": []},
        {"items": [{"id": "bad id", "parts": ["x"]}]},
        {"items": [{"id": "a", "parts": ["  "]}]},
    ],
)
def test_bad_params(change: dict[str, Any]) -> None:
    with pytest.raises((ValidationError, ValueError)):
        translate.translate_prompt({**PARAMS, **change})


def test_answer_must_cover_every_item_and_the_title() -> None:
    model = translate.answer_model(["p1", "p2"], True)
    ok = {"title": "Storm", "items": [{"id": "p1", "parts": ["a"]}, {"id": "p2", "parts": "b"}]}
    assert model.model_validate(ok).items[1].parts == ["b"]  # type: ignore[attr-defined]
    with pytest.raises(ValidationError):
        model.model_validate({"title": "Storm", "items": [{"id": "p1", "parts": ["a"]}]})
    with pytest.raises(ValidationError):
        model.model_validate({**ok, "title": " "})
    with pytest.raises(ValidationError):
        model.model_validate({**ok, "items": [ok["items"][0], {"id": "p2", "parts": [""]}]})


def test_clean_terms() -> None:
    raw: list[Any] = [
        {"source": " Мехмед  II ", "target": "Mehmed II"},
        {"source": "мехмед ii", "target": "Mehmet"},
        {"source": "Галата", "target": ""},
        {"source": "x" * 81, "target": "y"},
        "junk",
    ]
    assert translate.clean_terms(raw) == [{"source": "Мехмед II", "target": "Mehmed II"}]


async def test_translate_job_keeps_order_and_retries_incomplete_answers() -> None:
    chain = FakeChain(
        {"title": "Storm", "items": [{"id": "p2", "parts": ["The city fell."]}]},
        {
            "title": " The  storm ",
            "items": [
                {"id": "p2", "parts": ["The city fell."]},
                {"id": "p1", "parts": ["Sultan Mehmed II", "gave  the\r\norder."]},
            ],
            "terms": [{"source": "Мехмед II", "target": "Mehmed II"}],
        },
    )
    handler = translate.make_handlers(chain)["script.translate"]  # type: ignore[arg-type]
    result = await handler(Ctx())  # type: ignore[arg-type]
    assert result == {
        "kind": "chapter",
        "title": "The storm",
        "items": [
            {"id": "p1", "parts": ["Sultan Mehmed II", "gave the\norder."]},
            {"id": "p2", "parts": ["The city fell."]},
        ],
        "terms": [{"source": "Мехмед II", "target": "Mehmed II"}],
        "provider": "fake",
    }
    assert len(chain.prompts) == 2
    assert "items not translated: p1" in chain.prompts[1]
