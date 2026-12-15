from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from storycut_engine.pipeline.media import SceneQuery, SceneSearch, SearchCache, match_texts
from storycut_engine.providers.base import ProviderInfo
from storycut_engine.providers.media import MediaCandidate, SearchRequest
from storycut_engine.providers.media.wikidata import Entity, names_it


def _candidate(cid: str, provider: str, title: str, rank: int = 0) -> MediaCandidate:
    return MediaCandidate(
        id=cid,
        provider=provider,
        kind="image",
        title=title,
        page_url="https://example.org/p",
        thumb_url="https://example.org/t.jpg",
        download_url="https://example.org/d.jpg",
        width=1920,
        height=1080,
        license="Pexels",
        rank=rank,
    )


class FakeStock:
    info = ProviderInfo(
        id="pexels",
        category="media",
        mode="free_api",
        name="Pexels",
        license="pexels",
        needs_key=False,
    )
    kinds = ("image",)

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        return [
            _candidate("pexels:1", "pexels", "Statue of Liberty in New York"),
            _candidate("pexels:2", "pexels", "Bronze statue of Julius Caesar in Rome", 1),
        ]


class FakeSources:
    def usable(self) -> tuple[list[tuple[Any, str | None]], dict[str, str]]:
        return [(FakeStock(), None)], {}


def commons_page(pageid: int, name: str) -> dict[str, Any]:
    return {
        "pageid": pageid,
        "index": pageid,
        "title": f"File:{name}",
        "imageinfo": [
            {
                "mime": "image/jpeg",
                "url": f"https://upload.wikimedia.org/{name}",
                "thumburl": f"https://upload.wikimedia.org/thumb/2560px-{name}",
                "thumbwidth": 2560,
                "thumbheight": 1440,
                "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{name}",
                "extmetadata": {
                    "LicenseShortName": {"value": "Public domain"},
                    "Artist": {"value": "Unknown"},
                    "ObjectName": {"value": name},
                },
            }
        ],
    }


def route(request: httpx.Request) -> httpx.Response:
    params = request.url.params
    if request.url.host == "www.wikidata.org":
        if params["action"] == "wbsearchentities":
            return httpx.Response(200, json={"search": [{"id": "Q1048", "label": "Julius Caesar"}]})
        claims = {
            "P18": [{"mainsnak": {"datavalue": {"value": "Caesar bust.jpg"}}}],
            "P373": [{"mainsnak": {"datavalue": {"value": "Julius Caesar"}}}],
        }
        return httpx.Response(200, json={"entities": {"Q1048": {"claims": claims}}})
    if "titles" in params:
        return httpx.Response(200, json={"query": {"pages": [commons_page(7, "Caesar bust.jpg")]}})
    assert params["gsrsearch"].startswith('incategory:"Julius Caesar"')
    return httpx.Response(200, json={"query": {"pages": [commons_page(8, "Caesar coin.jpg")]}})


def test_names_it() -> None:
    caesar = [Entity(name="Julius Caesar", qid="Q1048", label="Julius Caesar")]
    assert names_it("Bust of Caesar, marble", caesar)
    assert not names_it("Statue of Liberty", caesar)


def test_match_texts_carry_the_name() -> None:
    scene = SceneQuery(
        id="s", queries=["roman statue"], describe=["a marble statue"], entities=["Julius Caesar"]
    )
    assert match_texts(scene) == ["Julius Caesar: a marble statue"]


async def test_entity_pictures_first_and_stock_of_others_dropped(tmp_path: Path) -> None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(route)) as http:
        search = SceneSearch(FakeSources(), SearchCache(tmp_path), http=http)  # type: ignore[arg-type]
        scene = SceneQuery(id="s1", queries=["monument to Caesar"], entities=["Julius Caesar"])
        found = await search.find(scene, want=3)
    ids = [c.id for c in found]
    assert ids[:2] == ["wikimedia:7", "wikimedia:8"]
    assert "pexels:2" in ids and "pexels:1" not in ids
