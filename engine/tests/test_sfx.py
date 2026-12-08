from __future__ import annotations

from pathlib import Path
from typing import Any, ClassVar

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline import music, sfx
from storycut_engine.providers.media import SearchRequest, sound_license_allowed
from storycut_engine.providers.media.freesound import (
    FreesoundProvider,
    freesound_license,
    license_url,
    search_params,
    sound_candidate,
)
from storycut_engine.providers.secrets import MemorySecretStore

from .conftest import TOKEN
from .test_media import wait_job
from .test_music import MP3, FakeChain


def sound(sound_id: int, license_name: str, seconds: float = 95.5, **extra: Any) -> dict:
    return {
        "id": sound_id,
        "name": f"Rain {sound_id}",
        "username": "fieldrec",
        "license": license_name,
        "duration": seconds,
        "previews": {"preview-hq-mp3": f"https://cdn.freesound.org/previews/{sound_id}-hq.mp3"},
        "url": f"https://freesound.org/people/fieldrec/sounds/{sound_id}/",
        "tags": ["rain", "ambience"],
        "images": {"waveform_m": f"https://cdn.freesound.org/displays/{sound_id}_wave_M.png"},
        **extra,
    }


CC0 = "http://creativecommons.org/publicdomain/zero/1.0/"
BY4 = "https://creativecommons.org/licenses/by/4.0/"
NC3 = "http://creativecommons.org/licenses/by-nc/3.0/"


def test_freesound_licenses() -> None:
    assert freesound_license(CC0) == "CC0"
    assert freesound_license(BY4) == "CC-BY-4.0"
    assert freesound_license(NC3) == "CC-BY-NC-3.0"
    assert freesound_license("Creative Commons 0") == "CC0"
    assert freesound_license("Attribution") == "CC-BY"
    assert freesound_license("Attribution NonCommercial 4.0") == "CC-BY-NC-4.0"
    assert freesound_license("http://creativecommons.org/licenses/sampling+/1.0/") == "Sampling+"
    assert license_url("CC-BY-3.0") == "https://creativecommons.org/licenses/by/3.0/"
    assert license_url("CC-BY") == "https://creativecommons.org/licenses/by/4.0/"
    assert sound_license_allowed("CC0") and sound_license_allowed("CC-BY-4.0")
    assert not sound_license_allowed("CC-BY-NC-3.0")
    assert not sound_license_allowed("CC-BY-SA-4.0")
    assert not sound_license_allowed("Sampling+")


def test_sound_candidate() -> None:
    found = sound_candidate(sound(7, BY4), 2)
    assert found is not None
    assert found.id == "freesound:7" and found.kind == "audio" and found.rank == 2
    assert found.duration_us == 95_500_000
    assert found.license == "CC-BY-4.0"
    assert found.attribution == (
        '"Rain 7" by fieldrec (https://freesound.org/people/fieldrec/sounds/7/), CC BY 4.0'
    )
    assert sound_candidate(sound(8, CC0), 0).attribution == ""  # type: ignore[union-attr]
    assert sound_candidate(sound(9, NC3), 0) is None
    assert sound_candidate({**sound(10, CC0), "previews": {}}, 0) is None


def test_search_params() -> None:
    request = SearchRequest(query="rain", kind="sound", limit=80, min_duration_s=20)
    assert search_params(request) == {
        "query": "rain",
        "fields": search_params(request)["fields"],
        "page_size": "50",
        "filter": "duration:[20 TO *]",
    }
    assert "filter" not in search_params(SearchRequest(query="x", kind="sound"))


async def test_freesound_search() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"results": [sound(1, NC3), sound(2, CC0), "junk"]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        provider = FreesoundProvider(http)
        assert await provider.search(SearchRequest(query="rain", kind="audio"), key="k") == []
        found = await provider.search(SearchRequest(query="rain", kind="sound"), key="secret")
    assert [c.id for c in found] == ["freesound:2"]
    assert found[0].rank == 0
    # The key is sent in a header, never in the URL.
    assert seen[0].headers["Authorization"] == "Token secret"
    assert "secret" not in str(seen[0].url)


def test_clean_beds() -> None:
    items = [
        {"from": 4, "to": 5, "kind": "Rain"},
        {"from": 1, "to": 2, "kind": "wind"},
        {"from": 2, "to": 3, "kind": "battle"},  # overlaps the wind: dropped
        {"from": 6, "to": 6, "kind": "rain"},  # joins the rain before it
        {"from": "8", "kind": "gunfire"},  # one scene, but the sea starts earlier: dropped
        {"from": 9, "to": 7, "kind": "sea"},  # reversed
        {"from": 2, "to": 40, "kind": "sea"},
        {"from": 1, "to": 1, "kind": "rocket"},
        "junk",
    ]
    ids = [f"s{n}" for n in range(1, 10)]
    assert sfx.clean_beds(items, ids) == [
        {"from_scene_id": "s1", "to_scene_id": "s2", "kind": "wind"},
        {"from_scene_id": "s4", "to_scene_id": "s6", "kind": "rain"},
        {"from_scene_id": "s7", "to_scene_id": "s9", "kind": "sea"},
    ]
    one = sfx.clean_beds([{"from": "2", "kind": "gunfire"}], ids)
    assert one == [{"from_scene_id": "s2", "to_scene_id": "s2", "kind": "gunfire"}]
    many = [{"from": n, "to": n, "kind": k} for n, k in enumerate(["wind", "rain"] * 5, start=1)]
    assert len(sfx.clean_beds(many, [f"s{n}" for n in range(1, 11)])) == sfx.MAX_BEDS


async def test_ambience_job() -> None:
    chain = FakeChain({"beds": [{"from": 1, "to": 2, "kind": "storm"}]})
    handlers = sfx.make_handlers(chain, None, None, None, None)  # type: ignore[arg-type]

    class Ctx:
        params: ClassVar[dict[str, Any]] = {
            "language": "en",
            "topic": {"title": "Fall"},
            "chapter_title": "Siege",
            "scenes": [{"id": "s1", "text": "Night."}, {"id": "s2", "text": "Thunder."}],
        }

        def progress(self, *_: Any) -> None:
            pass

    result = await handlers["sfx.ambience"](Ctx())
    assert result == {
        "beds": [{"from_scene_id": "s1", "to_scene_id": "s2", "kind": "storm"}],
        "provider": "fake",
    }
    assert "2. Thunder." in chain.prompts[0]
    assert "- gunfire — a battle with guns" in chain.prompts[0]


def test_every_kind_has_queries() -> None:
    assert len(sfx.kinds()) >= 20
    for kind in sfx.kinds():
        assert sfx.queries_for("freesound", kind)


def test_search_and_download_jobs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(music, "measure_loudness", lambda path, _dir: -30.0)
    queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "freesound.org":
            queries.append(request.url.params["query"])
            assert request.url.params["filter"] == "duration:[20 TO 900]"
            short = sound(3, CC0, seconds=25)
            return httpx.Response(200, json={"results": [short, sound(4, BY4), sound(5, CC0)]})
        if request.url.host == "cdn.freesound.org":
            if "3-hq" in request.url.path:
                return httpx.Response(404)
            return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg"})
        raise AssertionError(f"unexpected request: {request.url}")

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    secrets = MemorySecretStore()
    ctx = EngineContext.build(settings, secrets=secrets, transport=httpx.MockTransport(handler))
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        params = {"directory": str(project_dir), "kinds": [{"kind": "rain"}, {"kind": "storm"}]}

        job = client.post("/api/jobs", json={"kind": "sfx.search", "params": params}).json()
        failed = wait_job(client, job["id"])
        assert failed["status"] == "failed" and "Freesound needs a free API key" in failed["error"]

        secrets.set("freesound.api_key", "k")
        job = client.post("/api/jobs", json={"kind": "sfx.search", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        rain, storm = done["result"]["items"]
        # Long CC0 first; then CC0 before CC BY, even when short.
        assert [c["id"] for c in rain["candidates"]] == [
            "freesound:5",
            "freesound:3",
            "freesound:4",
        ]
        assert rain["file"]["candidate_id"] == "freesound:5"
        assert rain["file"]["loudness_lufs"] == -30.0
        assert (project_dir / "media" / "freesound_5.mp3").read_bytes() == MP3
        # The storm does not take the rain's recording; the broken file falls to the next one.
        assert storm["file"]["candidate_id"] == "freesound:4"
        assert storm["error"] is None
        assert queries[0] == sfx.queries_for("freesound", "rain")[0]

        pick = {"directory": str(project_dir), "candidate": rain["candidates"][2]}
        job = client.post("/api/jobs", json={"kind": "sfx.download", "params": pick}).json()
        result = wait_job(client, job["id"])["result"]
        assert result["path"] == "media/freesound_4.mp3"


def test_clean_spots() -> None:
    items = [
        {"scene": 2, "anchor": "  the  cannons ", "kind": "Cannon", "strength": 2},
        {"scene": 2, "anchor": "fired", "kind": "explosion", "strength": 3},  # stronger: wins
        {"scene": 2, "anchor": "again", "kind": "gunshot", "strength": 3},  # tie: the first stays
        {"scene": "4", "anchor": "signed", "kind": "quill"},  # strength 2 by default
        {"scene": 5, "anchor": "x", "kind": "whoosh", "strength": 3},  # transitions only
        {"scene": 6, "anchor": "x", "kind": "laser", "strength": 3},
        {"scene": 9, "anchor": "x", "kind": "bell", "strength": 3},  # no such scene
        {"scene": 1, "anchor": "x" * 200, "kind": "bell", "strength": 7},
        "junk",
    ]
    ids = [f"s{n}" for n in range(1, 7)]
    assert sfx.clean_spots(items, ids) == [
        {"scene_id": "s1", "anchor": "x" * sfx.MAX_ANCHOR, "kind": "bell", "strength": 3},
        {"scene_id": "s2", "anchor": "fired", "kind": "explosion", "strength": 3},
        {"scene_id": "s4", "anchor": "signed", "kind": "quill", "strength": 2},
    ]
    # Too many: the weakest go, the rest stay in scene order.
    count = sfx.MAX_SPOTS + 6
    many = [
        {"scene": n, "anchor": "a", "kind": "bell", "strength": 1 if n <= 6 else 2}
        for n in range(1, count + 1)
    ]
    kept = sfx.clean_spots(many, [f"s{n}" for n in range(1, count + 1)])
    assert len(kept) == sfx.MAX_SPOTS
    assert kept[0]["scene_id"] == "s7" and all(k["strength"] == 2 for k in kept)


async def test_spots_job() -> None:
    chain = FakeChain({"spots": [{"scene": 2, "anchor": "Thunder", "kind": "thunder"}]})
    handlers = sfx.make_handlers(chain, None, None, None, None)  # type: ignore[arg-type]

    class Ctx:
        params: ClassVar[dict[str, Any]] = {
            "language": "en",
            "topic": {"title": "Fall"},
            "chapter_title": "Siege",
            "scenes": [{"id": "s1", "text": "Night."}, {"id": "s2", "text": "Thunder."}],
        }

        def progress(self, *_: Any) -> None:
            pass

    result = await handlers["sfx.spots"](Ctx())
    assert result == {
        "spots": [{"scene_id": "s2", "anchor": "Thunder", "kind": "thunder", "strength": 2}],
        "provider": "fake",
    }
    assert "- quill — writing with a quill" in chain.prompts[0]
    assert "whoosh" not in chain.prompts[0]


def test_every_spot_kind_has_queries() -> None:
    assert len(sfx.spot_kinds()) >= 20
    assert sfx.spot_kinds()["whoosh"].get("transition")
    assert not set(sfx.spot_kinds()) & set(sfx.kinds())  # one id never means two things
    for kind in sfx.spot_kinds():
        assert sfx.queries_for("freesound", kind, "spots")
    assert sfx.queries_for("freesound", "rain", "spots") == []


def test_spot_score() -> None:
    def candidate(seconds: float) -> Any:
        return sfx.MediaCandidate(
            id=f"f:{seconds}",
            provider="freesound",
            kind="audio",
            page_url="https://x",
            thumb_url="",
            download_url="https://x",
            width=0,
            height=0,
            license="CC-BY-4.0",
            rank=0,
            duration_us=round(seconds * 1_000_000),
        )

    def spot(seconds: float) -> float:
        return sfx.score(candidate(seconds), query_index=0, source_index=0, sound_set="spots")

    assert spot(2) > spot(7) > spot(11)
    assert spot(0.2) < spot(2)
    assert sfx.score(candidate(90), query_index=0, source_index=0) > sfx.score(
        candidate(2), query_index=0, source_index=0
    )


def test_spot_search_job(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(music, "measure_loudness", lambda path, _dir: -20.0)
    filters: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "freesound.org":
            filters.append(request.url.params["filter"])
            found = [sound(6, CC0, seconds=11), sound(7, CC0, seconds=1.5)]
            return httpx.Response(200, json={"results": found})
        if request.url.host == "cdn.freesound.org":
            return httpx.Response(200, content=MP3, headers={"content-type": "audio/mpeg"})
        raise AssertionError(f"unexpected request: {request.url}")

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    secrets = MemorySecretStore()
    secrets.set("freesound.api_key", "k")
    ctx = EngineContext.build(settings, secrets=secrets, transport=httpx.MockTransport(handler))
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        params = {"directory": str(project_dir), "set": "spots", "kinds": [{"kind": "cannon"}]}
        job = client.post("/api/jobs", json={"kind": "sfx.search", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        (cannon,) = done["result"]["items"]
        assert cannon["file"]["candidate_id"] == "freesound:7"  # the short one
        assert filters[0] == "duration:[0.3 TO 12]"
