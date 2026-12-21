from __future__ import annotations

import json
from typing import Any, ClassVar

import httpx

from storycut_engine.pipeline import facts


def test_tokens_keep_numbers_and_word_stems() -> None:
    assert facts.tokens("В 1453 году Константинополь пал, a_b") == {
        "1453",
        "году",
        "конста",
        "пал",
    }


def test_passages_drop_headings_and_cut_long_lines() -> None:
    text = "Lead.\n\n== Part ==\n" + " ".join(["word"] * 300)
    units = facts.passages(text)
    assert units[0] == "Lead."
    assert all(len(u) <= facts.PASSAGE_WORDS_CHARS for u in units)
    assert sum(u.count("word") for u in units) == 300


def test_select_passages_prefers_shared_numbers() -> None:
    text = "The lead.\nNothing here.\nThe city fell in 1453.\nThe city was big."
    assert facts.select_passages(text, "The city fell in 1453", "") == (
        "The lead.\nThe city fell in 1453.\nThe city was big."
    )
    assert facts.select_passages("", "x", "y") == ""


def test_wikidata_dates_and_numbers() -> None:
    entity = {
        "claims": {
            "P569": [
                {
                    "mainsnak": {
                        "datavalue": {
                            "type": "time",
                            "value": {"time": "+1769-08-15T00:00:00Z", "precision": 11},
                        }
                    }
                }
            ],
            "P570": [
                {
                    "mainsnak": {
                        "datavalue": {
                            "type": "time",
                            "value": {"time": "-0044-03-15T00:00:00Z", "precision": 9},
                        }
                    }
                }
            ],
            "P1082": [
                {"mainsnak": {"datavalue": {"type": "quantity", "value": {"amount": "+80000"}}}},
                {"mainsnak": {"snaktype": "novalue"}},
            ],
        }
    }
    assert facts.wikidata_facts(entity) == [
        "- date of birth: 1769-08-15",
        "- date of death: 44 BC",
        "- population: 80000",
    ]
    assert facts.format_time({"time": "+1500-00-00T00:00:00Z", "precision": 7}) == "15th century"
    assert facts.format_time({"time": "+1500-00-00T00:00:00Z", "precision": 6}) == ""


def test_clean_claims_and_verdicts() -> None:
    claims = facts.clean_claims(
        [
            {
                "paragraph": 1,
                "quote": " fell  in 1453 ",
                "claim": "The city fell in 1453.",
                "query": "Fall",
                "query_en": "Fall of Constantinople",
            },
            {"paragraph": "2", "claim": "the city fell in 1453.", "quote": "dup"},
            {"paragraph": 3, "claim": "No such paragraph"},
            {"paragraph": 2, "claim": "Mehmed was 21.", "quote": "21"},
            "junk",
        ],
        ["p1", "p2"],
    )
    assert [c["paragraph_id"] for c in claims] == ["p1", "p2"]
    assert claims[0]["quote"] == "fell in 1453"
    claims[0]["page"] = {
        "wiki": "en",
        "title": "Fall of Constantinople",
        "url": "https://en.wikipedia.org/wiki/Fall_of_Constantinople",
        "extract": "The city fell on 29 May 1453.",
        "entity": None,
    }
    claims[1]["page"] = None
    out = facts.apply_verdicts(
        claims,
        [
            {"claim": 1, "status": "Contradicts", "found": "29 May 1453", "source": 7},
            {"claim": 2, "status": "confirmed", "source": 1},
        ],
        "en",
    )
    assert out[0]["status"] == "contradicts"
    assert out[0]["found"] == "29 May 1453"
    assert out[0]["sources"] == [
        {
            "kind": "wikipedia",
            "title": "Wikipedia (en): Fall of Constantinople",
            "url": "https://en.wikipedia.org/wiki/Fall_of_Constantinople",
        }
    ]
    # No evidence: never confirmed, whatever the model says.
    assert out[1]["status"] == "not_found" and out[1]["sources"] == []


class FakeChain:
    def __init__(self, answers: list[dict[str, Any]]) -> None:
        self.answers = answers
        self.prompts: list[str] = []

    async def generate(self, messages: Any, **_: Any) -> tuple[str, str]:
        self.prompts.append(messages[-1]["content"])
        return json.dumps(self.answers[len(self.prompts) - 1]), "fake"


class Ctx:
    params: ClassVar[dict[str, Any]] = {
        "language": "ru",
        "topic": {"title": "Падение Константинополя"},
        "chapter_title": "Штурм",
        "paragraphs": [{"id": "p1", "text": "Город пал 29 мая 1453 года."}],
    }

    def progress(self, *_: Any) -> None:
        pass

    def check_cancelled(self) -> None:
        pass


async def test_check_job_uses_wikipedia_then_english_and_wikidata() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        host = request.url.host
        if host == "ru.wikipedia.org":
            return httpx.Response(200, json={"batchcomplete": True})
        if host == "en.wikipedia.org":
            assert request.url.params["gsrsearch"] == "Fall of Constantinople"
            return httpx.Response(
                200,
                json={
                    "query": {
                        "pages": [
                            {
                                "title": "Fall of Constantinople",
                                "fullurl": "https://en.wikipedia.org/wiki/Fall_of_Constantinople",
                                "extract": "The city fell on 29 May 1453.",
                                "pageprops": {"wikibase_item": "Q190029"},
                            }
                        ]
                    }
                },
            )
        assert request.url.params["ids"] == "Q190029"
        return httpx.Response(
            200,
            json={
                "entities": {
                    "Q190029": {
                        "id": "Q190029",
                        "labels": {"ru": {"value": "Падение Константинополя"}},
                        "claims": {
                            "P585": [
                                {
                                    "mainsnak": {
                                        "datavalue": {
                                            "type": "time",
                                            "value": {
                                                "time": "+1453-05-29T00:00:00Z",
                                                "precision": 11,
                                            },
                                        }
                                    }
                                }
                            ]
                        },
                    }
                }
            },
        )

    chain = FakeChain(
        [
            {
                "claims": [
                    {
                        "paragraph": 1,
                        "quote": "пал 29 мая 1453 года",
                        "claim": "Constantinople fell on 29 May 1453.",
                        "query": "Падение",
                        "query_en": "Fall of Constantinople",
                    }
                ]
            },
            {"verdicts": [{"claim": 1, "status": "confirmed", "source": 2}]},
        ]
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        run = facts.make_handlers(chain, http)["facts.check"]  # type: ignore[arg-type]
        result = await run(Ctx())  # type: ignore[arg-type]
    assert [r.url.host for r in requests] == [
        "ru.wikipedia.org",
        "en.wikipedia.org",
        "www.wikidata.org",
    ]
    assert result["claims"] == [
        {
            "paragraph_id": "p1",
            "quote": "пал 29 мая 1453 года",
            "claim": "Constantinople fell on 29 May 1453.",
            "status": "confirmed",
            "found": "",
            "sources": [
                {
                    "kind": "wikidata",
                    "title": "Wikidata: Падение Константинополя (Q190029)",
                    "url": "https://www.wikidata.org/wiki/Q190029",
                }
            ],
        }
    ]
    assert "- point in time: 1453-05-29" in chain.prompts[1]


async def test_check_job_without_claims_makes_no_requests() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request expected")

    chain = FakeChain([{"claims": []}])
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        run = facts.make_handlers(chain, http)["facts.check"]  # type: ignore[arg-type]
        result = await run(Ctx())  # type: ignore[arg-type]
    assert result == {"claims": [], "provider": "fake"}
