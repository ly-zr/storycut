from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine import __version__
from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline import storyboard
from storycut_engine.pipeline.media import (
    SearchCache,
    download,
    file_stem,
    kinds_for,
    score,
    usable,
)
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.media import (
    ClevelandProvider,
    InternetArchiveProvider,
    MediaCandidate,
    MetProvider,
    NasaProvider,
    PexelsProvider,
    PixabayProvider,
    SearchRequest,
    SmithsonianProvider,
    WikimediaProvider,
    license_allowed,
    normalize_license,
)
from storycut_engine.providers.media.base import PROJECT_URL, plain_text, user_agent
from storycut_engine.providers.media.europeana import EuropeanaProvider
from storycut_engine.providers.media.internet_archive import license_from_url
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.settings import ChainEntry, ProviderSettings

from .conftest import TOKEN

THUMBS = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab"
JPEG = b"\xff\xd8\xff\xe0" + b"0" * 2000


def wiki_page(pageid: int, index: int, **info: Any) -> dict[str, Any]:
    base = {
        "mime": "image/jpeg",
        "url": f"https://upload.wikimedia.org/wikipedia/commons/a/ab/F{pageid}.jpg",
        "thumburl": f"{THUMBS}/F{pageid}.jpg/2560px-F{pageid}.jpg",
        "thumbwidth": 2560,
        "thumbheight": 1440,
        "width": 6000,
        "height": 3375,
        "descriptionurl": f"https://commons.wikimedia.org/wiki/File:F{pageid}.jpg",
        "extmetadata": {
            "LicenseShortName": {"value": "Public domain"},
            "Artist": {"value": '<a href="//x">Gentile <b>Bellini</b></a>'},
            "ObjectName": {"value": f"Picture {pageid}"},
        },
    }
    base.update(info)
    return {"pageid": pageid, "index": index, "title": f"File:F{pageid}.jpg", "imageinfo": [base]}


WIKI_ANSWER = {
    "query": {
        "pages": [
            wiki_page(2, 2),
            wiki_page(1, 1),
            # Non-commercial license: dropped by the search job.
            wiki_page(3, 3, extmetadata={"LicenseShortName": {"value": "CC BY-NC 2.0"}}),
            # Portrait: ranked last.
            wiki_page(4, 4, thumbwidth=1000, thumbheight=1500),
            # Not an image.
            wiki_page(5, 5, mime="application/pdf"),
        ]
    }
}


# -- licenses and helpers --------------------------------------------------------------------
def test_licenses() -> None:
    assert normalize_license("CC BY-SA 4.0") == "CC-BY-SA-4.0"
    assert normalize_license("cc-by-2.0") == "CC-BY-2.0"
    assert normalize_license("CC BY-NC-ND 3.0") == "CC-BY-NC-ND-3.0"
    assert normalize_license("Public domain") == "PD"
    assert normalize_license("PD-old-70") == "PD"
    assert normalize_license("CC0") == "CC0"
    assert normalize_license("") == "unknown"
    assert normalize_license("Attribution") == "Attribution"
    assert all(map(license_allowed, ["PD", "CC0", "CC-BY-4.0", "CC-BY-SA-3.0", "Pexels"]))
    assert not any(map(license_allowed, ["CC-BY-NC-2.0", "CC-BY-ND-4.0", "unknown", "GFDL"]))
    assert plain_text('<a href="x">Gentile&nbsp;<b>Bellini</b></a>\n') == "Gentile Bellini"
    assert file_stem("wikimedia:123") == "wikimedia_123"
    assert file_stem("../../etc") == "etc"
    assert user_agent("") == (
        f"StoryCut/{__version__} (desktop documentary video editor; {PROJECT_URL}) httpx"
    )
    assert "; https://x.org)" in user_agent("https://x.org")


def candidate(cid: str, width: int, height: int, **extra: Any) -> MediaCandidate:
    return MediaCandidate(
        id=cid,
        provider="x",
        kind=extra.pop("kind", "image"),
        page_url="p",
        thumb_url="t",
        download_url="d",
        width=width,
        height=height,
        license=extra.pop("license", "CC-BY-4.0"),
        **extra,
    )


def test_ranking_prefers_landscape_hd_free_and_relevant() -> None:
    def value(c: MediaCandidate, query_index: int = 0, source_index: int = 0) -> float:
        return score(c, query_index=query_index, source_index=source_index, preferred="image")

    wide = candidate("a", 1920, 1080)
    assert value(wide) > value(candidate("b", 1080, 1920))
    assert value(wide) > value(candidate("c", 800, 450))
    assert value(candidate("d", 1920, 1080, license="PD")) > value(wide)
    assert value(wide) > value(candidate("e", 1920, 1080, rank=5))
    assert value(wide) > value(wide, query_index=1)
    assert value(wide) > value(wide, source_index=1)
    video = candidate("v", 1920, 1080, kind="video")
    assert score(video, query_index=0, source_index=0, preferred="video") > value(video)


def test_search_cache(tmp_path: Path) -> None:
    cache = SearchCache(tmp_path)
    request = SearchRequest(query="Castle ", limit=5)
    assert cache.get("wikimedia", request) is None
    cache.put("wikimedia", request, [candidate("a", 10, 10)])
    assert [c.id for c in cache.get("wikimedia", SearchRequest(query="castle", limit=5)) or []] == [
        "a"
    ]
    assert cache.get("pexels", request) is None
    assert SearchCache(tmp_path, ttl_s=-1).get("wikimedia", request) is None


async def test_wikimedia_retries_a_busy_search(monkeypatch: pytest.MonkeyPatch) -> None:
    from storycut_engine.providers.media import wikimedia

    monkeypatch.setattr(wikimedia, "RETRY_DELAYS", (0.0, 0.0))
    busy = {"error": {"code": "cirrussearch-too-busy-error", "info": "Search is too busy"}}
    answers = [busy, WIKI_ANSWER]

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=answers.pop(0))

    found = await WikimediaProvider(mock_http(handler)).search(SearchRequest(query="x"), key=None)
    assert len(found) == 4

    calls = 0

    def always_busy(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=busy)

    with pytest.raises(ProviderError) as caught:
        await WikimediaProvider(mock_http(always_busy)).search(SearchRequest(query="x"), key=None)
    assert calls == 3 and caught.value.kind == "unavailable"
    assert "overloaded" in caught.value.message


# -- providers -------------------------------------------------------------------------------
def mock_http(handler: Any) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def test_wikimedia_search() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=WIKI_ANSWER)

    found = await WikimediaProvider(mock_http(handler)).search(
        SearchRequest(query="Mehmed II"), key=None
    )
    params = seen[0].url.params
    assert params["gsrsearch"] == "Mehmed II filetype:bitmap"
    assert params["gsrnamespace"] == "6" and params["iiurlwidth"] == "2560"
    assert seen[0].headers["user-agent"].startswith("StoryCut/")
    assert [c.id for c in found] == ["wikimedia:1", "wikimedia:2", "wikimedia:3", "wikimedia:4"]
    first = found[0]
    assert first.title == "Picture 1" and first.author == "Gentile Bellini"
    assert first.license == "PD" and (first.width, first.height) == (2560, 1440)
    assert first.thumb_url.endswith("/330px-F1.jpg") and "/2560px-" in first.download_url
    assert first.attribution.startswith('"Picture 1" by Gentile Bellini, PD, via Wikimedia')
    assert found[2].license == "CC-BY-NC-2.0"
    # No videos on Commons (for now).
    assert (
        await WikimediaProvider(mock_http(handler)).search(
            SearchRequest(query="x", kind="video"), key=None
        )
        == []
    )


async def test_pexels_photos_videos_and_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "px-key"
        if request.url.path == "/videos/search":
            return httpx.Response(
                200,
                json={
                    "videos": [
                        {
                            "id": 7,
                            "url": "https://www.pexels.com/video/7/",
                            "image": "https://images.pexels.com/videos/7/thumb.jpg",
                            "duration": 12,
                            "user": {"name": "Ann"},
                            "video_files": [
                                {
                                    "file_type": "video/mp4",
                                    "width": 3840,
                                    "height": 2160,
                                    "link": "4k",
                                },
                                {
                                    "file_type": "video/mp4",
                                    "width": 1920,
                                    "height": 1080,
                                    "link": "hd",
                                },
                                {
                                    "file_type": "video/mp4",
                                    "width": 640,
                                    "height": 360,
                                    "link": "sd",
                                },
                            ],
                        }
                    ]
                },
            )
        assert request.url.params["orientation"] == "landscape"
        return httpx.Response(
            200,
            json={
                "photos": [
                    {
                        "id": 5,
                        "width": 6000,
                        "height": 4000,
                        "url": "https://www.pexels.com/photo/5/",
                        "photographer": "Bob",
                        "alt": "A castle",
                        "src": {"original": "https://images.pexels.com/5.jpeg", "medium": "m"},
                    }
                ]
            },
        )

    pexels = PexelsProvider(mock_http(handler))
    [photo] = await pexels.search(SearchRequest(query="castle"), key="px-key")
    assert photo.id == "pexels:photo:5" and (photo.width, photo.height) == (2560, 1707)
    assert photo.download_url.endswith("w=2560") and photo.license == "Pexels"
    assert photo.attribution == "Photo by Bob on Pexels, https://www.pexels.com/photo/5/"
    [video] = await pexels.search(SearchRequest(query="sea", kind="video"), key="px-key")
    assert (video.download_url, video.width, video.duration_us) == ("hd", 1920, 12_000_000)

    with pytest.raises(ProviderError) as no_key:
        await pexels.search(SearchRequest(query="x"), key=None)
    assert no_key.value.kind == "no_key"

    quota = PexelsProvider(mock_http(lambda r: httpx.Response(429, text="slow down")))
    with pytest.raises(ProviderError) as exc:
        await quota.search(SearchRequest(query="x"), key="k")
    assert exc.value.kind == "quota"


async def test_pixabay_hides_the_key_in_errors() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["key"] == "pb-key"
        if "videos" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "hits": [
                        {
                            "id": 9,
                            "pageURL": "https://pixabay.com/videos/9/",
                            "duration": 20,
                            "user": "Cy",
                            "videos": {
                                "large": {"url": "L", "width": 3840, "height": 2160},
                                "medium": {
                                    "url": "M",
                                    "width": 1920,
                                    "height": 1080,
                                    "thumbnail": "t",
                                },
                            },
                        }
                    ]
                },
            )
        if request.url.params["q"] == "bad":
            return httpx.Response(400, text="[ERROR 400] invalid key pb-key")
        return httpx.Response(
            200,
            json={
                "hits": [
                    {
                        "id": 3,
                        "pageURL": "https://pixabay.com/photos/3/",
                        "largeImageURL": "https://pixabay.com/get/3_1280.jpg",
                        "webformatURL": "https://pixabay.com/get/3_640.jpg",
                        "imageWidth": 5000,
                        "imageHeight": 2500,
                        "user": "Dee",
                        "tags": "castle, tower",
                    }
                ]
            },
        )

    pixabay = PixabayProvider(mock_http(handler))
    [photo] = await pixabay.search(SearchRequest(query="castle"), key="pb-key")
    assert (photo.width, photo.height, photo.license) == (1280, 640, "Pixabay")
    [video] = await pixabay.search(SearchRequest(query="castle", kind="video"), key="pb-key")
    assert (video.download_url, video.width) == ("M", 1920)
    with pytest.raises(ProviderError) as exc:
        await pixabay.search(SearchRequest(query="bad"), key="pb-key")
    assert "pb-key" not in str(exc.value)


def test_settings_add_media_sources() -> None:
    old = ProviderSettings.model_validate({"llm": [{"id": "groq"}]})
    normalized = old.normalized(["gemini", "groq"], ["wikimedia", "pexels", "pixabay"])
    assert [e.id for e in normalized.media] == ["wikimedia", "pexels", "pixabay"]
    custom = ProviderSettings(media=[ChainEntry(id="pexels"), ChainEntry(id="gone")])
    media = custom.normalized([], ["wikimedia", "pexels"]).media
    assert [(e.id, e.enabled) for e in media] == [("pexels", True), ("wikimedia", True)]


# -- storyboard ------------------------------------------------------------------------------
STORYBOARD_PARAMS: dict[str, Any] = {
    "language": "ru",
    "topic": {"title": "Падение Константинополя"},
    "title": "Последний день",
    "genre": "documentary",
    "style": "dramatic",
    "chapter_title": "Цепь",
    "previous": "Карта Босфора",
    "scenes": [
        {"id": "s1", "text": "Весной  1453 года\nгород ждал.", "duration_us": 6_449_999},
        {"id": "s2", "text": "Флот Мехмеда вошёл в Босфор.", "duration_us": 7_050_000},
    ],
}


def test_storyboard_prompt() -> None:
    assert storyboard.seconds(6_449_999) == "6.4"
    assert storyboard.seconds(7_050_000) == "7.1"
    prompt = storyboard.describe_prompt(STORYBOARD_PARAMS)
    assert "1. [6.4 s] Весной 1453 года город ждал." in prompt
    assert "The shot right before scene 1: Карта Босфора" in prompt
    assert "exactly 2 scenes" in prompt and "in Russian." in prompt


def test_storyboard_answer_cleanup() -> None:
    model = storyboard.answer_model(1)
    answer = model.model_validate(
        {
            "scenes": [
                {
                    "visual_description": " Стены\n города ",
                    "search_queries": ["Walls", "walls", " ", "a", "b", "c", "d"],
                    "entities": [" Julius  Caesar ", "julius caesar", "Rome", "Senate", "Forum"],
                    "shot_type": "Archive photo",
                    "motion": "zoom",
                }
            ]
        }
    )
    scene = answer.scenes[0]  # type: ignore[attr-defined]
    assert scene.visual_description == "Стены города"
    assert scene.search_queries == ["Walls", "a", "b", "c"]
    assert scene.entities == ["Julius Caesar", "Rome", "Senate"]
    assert (scene.shot_type, scene.motion) == ("archive_photo", "ken_burns")
    with pytest.raises(ValueError):
        model.model_validate({"scenes": []})


# -- jobs through the API --------------------------------------------------------------------
def wait_job(client: TestClient, job_id: str) -> dict[str, Any]:
    for _ in range(400):
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def storyboard_answer() -> str:
    scene = {
        "visual_description": "Стены Константинополя на рассвете",
        "search_queries": ["Theodosian Walls", "Constantinople walls painting"],
        "image_prompt": "Theodosian walls at dawn, 1453",
        "shot_type": "painting",
        "motion": "ken_burns",
    }
    return json.dumps({"scenes": [{"n": 1, **scene}, {"n": 2, **scene}, {"n": 3, **scene}]})


def test_storyboard_and_media_jobs(tmp_path: Path) -> None:
    calls: dict[str, int] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        calls[host] = calls.get(host, 0) + 1
        if host == "generativelanguage.googleapis.com":
            text = storyboard_answer()
            return httpx.Response(
                200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]}
            )
        if host == "commons.wikimedia.org":
            return httpx.Response(200, json=WIKI_ANSWER)
        if host == "api.pexels.com":
            return httpx.Response(429, text="quota")
        if host == "pixabay.com":
            return httpx.Response(200, json={"hits": []})
        if host == "collectionapi.metmuseum.org":
            return httpx.Response(200, json={"total": 0, "objectIDs": []})
        if host == "openaccess-api.clevelandart.org":
            return httpx.Response(200, json={"info": {"total": 0}, "data": []})
        if host == "images-api.nasa.gov":
            return httpx.Response(200, json={"collection": {"items": []}})
        if host == "archive.org":
            return httpx.Response(200, json={"response": {"docs": []}})
        if host == "huggingface.co":  # the CLIP model (ADR 0050): offline here
            return httpx.Response(404)
        if host == "upload.wikimedia.org":
            if "F2" in request.url.path:
                return httpx.Response(404)
            return httpx.Response(200, content=JPEG, headers={"content-type": "image/jpeg"})
        raise AssertionError(f"unexpected request: {request.url}")

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    secrets = MemorySecretStore()
    secrets.set("gemini.api_key", "AIza-test")
    secrets.set("pexels.api_key", "px")
    ctx = EngineContext.build(settings, secrets=secrets, transport=httpx.MockTransport(handler))
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        state = client.get("/api/providers").json()
        media = {p["id"]: p for p in state["providers"] if p["category"] == "media"}
        assert set(media) == {
            "wikimedia",
            "met",
            "cleveland",
            "smithsonian",
            "europeana",
            "nasa",
            "internet_archive",
            "pexels",
            "pixabay",
            "incompetech",
            "freesound",
        }
        assert media["pexels"]["has_key"] and not media["pixabay"]["has_key"]
        assert media["europeana"]["needs_key"] and not media["europeana"]["has_key"]
        assert [e["id"] for e in state["settings"]["media"]] == [
            "wikimedia",
            "met",
            "cleveland",
            "smithsonian",
            "europeana",
            "pexels",
            "pixabay",
            "nasa",
            "internet_archive",
            "incompetech",
            "freesound",
        ]
        assert [(e["id"], e["enabled"]) for e in state["settings"]["ranking"]] == [("clip", True)]
        assert any(p["id"] == "clip" and p["category"] == "ranking" for p in state["providers"])
        assert client.put("/api/providers/pixabay/key", json={"key": "pb"}).status_code == 200
        assert client.post("/api/providers/wikimedia/test").json()["ok"] is True
        assert client.post("/api/providers/pexels/test").json()["message"].startswith("quota")

        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()

        params = {
            **STORYBOARD_PARAMS,
            "scenes": STORYBOARD_PARAMS["scenes"]
            + [{"id": "s3", "text": "Третья.", "duration_us": 5_000_000}],
        }
        job = client.post(
            "/api/jobs", json={"kind": "storyboard.describe", "params": params}
        ).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        scenes = done["result"]["scenes"]
        assert [s["id"] for s in scenes] == ["s1", "s2", "s3"]
        assert scenes[0]["shot_type"] == "painting" and done["result"]["provider"] == "gemini"

        # Wikimedia only (Pexels has no quota left, Pixabay is not asked: enough candidates).
        search = {
            "directory": str(project_dir),
            "per_scene": 2,
            "scenes": [
                {"id": "s1", "queries": ["Theodosian Walls"], "shot_type": "painting"},
                {"id": "s2", "queries": ["Theodosian Walls"], "avoid": []},
                {"id": "s3", "queries": ["Theodosian Walls"], "avoid": ["wikimedia:1"]},
            ],
        }
        job = client.post("/api/jobs", json={"kind": "media.search", "params": search}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        s1, s2, s3 = done["result"]["items"]
        # Best first: the portrait and the NC-licensed files are out.
        assert [c["id"] for c in s1["candidates"]] == ["wikimedia:1", "wikimedia:2"]
        assert s1["chosen"]["path"] == "media/wikimedia_1.jpg"
        assert (project_dir / "media" / "wikimedia_1.jpg").read_bytes() == JPEG
        # Scene 2 must not repeat scene 1; wikimedia:2 fails to download → the next one.
        assert s2["candidates"][0]["id"] == "wikimedia:2"
        assert s2["chosen"]["candidate_id"] == "wikimedia:4"
        # Scene 3 needs more fresh candidates: the stocks are asked too. Only an avoided file
        # can be downloaded in the end, which is better than nothing.
        assert s3["candidates"][0]["id"] == "wikimedia:2"
        assert s3["chosen"]["candidate_id"] == "wikimedia:1"
        assert done["result"]["failed"] == {"pexels": "quota: quota"}
        # The CLIP model could not be fetched: the search went on without it.
        assert "HTTP 404" in done["result"]["ranking_error"]
        # Provider tests + one search each, then the cache answers.
        assert calls["commons.wikimedia.org"] == 2
        assert calls["api.pexels.com"] == 2 and calls["pixabay.com"] == 1

        # Picking another candidate downloads it once.
        pick = {"directory": str(project_dir), "candidate": s1["candidates"][0]}
        job = client.post("/api/jobs", json={"kind": "media.download", "params": pick}).json()
        assert wait_job(client, job["id"])["result"]["path"] == "media/wikimedia_1.jpg"

        # A Pexels quota error is reported when nothing else could answer.
        client.put(
            "/api/providers/settings",
            json={
                "llm": state["settings"]["llm"],
                "media": [
                    {"id": "pexels"},
                    {"id": "wikimedia", "enabled": False},
                    {"id": "pixabay", "enabled": False},
                ],
            },
        ).raise_for_status()
        search["scenes"] = [{"id": "s9", "queries": ["new query"]}]
        job = client.post("/api/jobs", json={"kind": "media.search", "params": search}).json()
        done = wait_job(client, job["id"])
        [item] = done["result"]["items"]
        assert item["error"].startswith("media: unavailable: pexels: quota")
        assert "pexels" in done["result"]["failed"]


# -- archives of ADR 0047 --------------------------------------------------------------------
NASA_ITEM: dict[str, Any] = {
    "data": [
        {
            "media_type": "image",
            "nasa_id": "as11-40-5903",
            "title": "Apollo 11 Mission image",
            "center": "JSC",
        }
    ],
    "links": [
        {
            "href": "https://images-assets.nasa.gov/image/as11-40-5903/as11-40-5903~thumb.jpg",
            "render": "image",
            "width": 640,
            "height": 640,
        },
        {
            "href": "https://images-assets.nasa.gov/image/as11-40-5903/as11-40-5903~large.jpg",
            "render": "image",
            "width": 1920,
            "height": 1920,
        },
    ],
}


async def test_nasa_search() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        video = {"data": [{"media_type": "video", "nasa_id": "v"}], "links": []}
        return httpx.Response(200, json={"collection": {"items": [video, NASA_ITEM]}})

    found = await NasaProvider(mock_http(handler)).search(SearchRequest(query="Moon"), key=None)
    assert seen[0].url.params["media_type"] == "image"
    [moon] = found
    assert moon.id == "nasa:as11-40-5903" and moon.license == "PD" and moon.rank == 0
    assert moon.download_url.endswith("~large.jpg") and moon.thumb_url.endswith("~thumb.jpg")
    assert (moon.width, moon.height) == (1920, 1920) and moon.author == "NASA/JSC"
    assert "via NASA Image and Video Library" in moon.attribution


def archive_item(identifier: str, license_url: str, files: list[dict[str, Any]]) -> Any:
    return {
        "metadata": {
            "identifier": identifier,
            "title": "Bolton Castle",
            "creator": ["Gibson, Adrian"],
            "date": "1965-05-01",
            "licenseurl": license_url,
        },
        "files": files,
    }


def test_license_from_url() -> None:
    assert license_from_url("http://creativecommons.org/licenses/by-sa/2.0/") == "CC-BY-SA-2.0"
    assert (
        license_from_url("https://creativecommons.org/licenses/by-nc-nd/4.0/") == "CC-BY-NC-ND-4.0"
    )
    assert license_from_url("https://creativecommons.org/publicdomain/zero/1.0/") == "CC0"
    assert license_from_url("http://creativecommons.org/publicdomain/mark/1.0/") == "PD"
    assert license_from_url("https://example.org/rights") == "unknown"


async def test_internet_archive_search_checks_license_and_picks_original() -> None:
    by = "http://creativecommons.org/licenses/by/4.0/"
    items = {
        "GIB1": archive_item(
            "GIB1",
            by,
            [
                {"name": "__ia_thumb.jpg", "source": "original", "size": "90000"},
                {"name": "GIB1_thumb.jpg", "source": "derivative", "size": "6000"},
                {"name": "small.jpg", "source": "original", "size": "2000"},
                {"name": "GIB 1.JPG", "source": "original", "size": "302494"},
            ],
        ),
        "NC": archive_item(
            "NC",
            "https://creativecommons.org/licenses/by-nc/4.0/",
            [{"name": "a.jpg", "source": "original", "size": "500000"}],
        ),
        "NOPIC": archive_item("NOPIC", by, [{"name": "a.pdf", "source": "original"}]),
    }
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/advancedsearch.php":
            docs = [{"identifier": i} for i in ("GIB1", "NC", "NOPIC", "GONE")]
            return httpx.Response(200, json={"response": {"docs": docs}})
        identifier = request.url.path.rsplit("/", 1)[-1]
        if identifier in items:
            return httpx.Response(200, json=items[identifier])
        return httpx.Response(404)

    provider = InternetArchiveProvider(mock_http(handler))
    found = await provider.search(SearchRequest(query="castle"), key=None)
    query = seen[0].url.params["q"]
    assert query.startswith("(castle) AND mediatype:image") and "licenseurl" in query
    assert [c.id for c in found] == ["internet_archive:GIB1"]
    castle = found[0]
    assert castle.license == "CC-BY-4.0" and castle.license_url == by
    assert castle.download_url == "https://archive.org/download/GIB1/GIB%201.JPG"
    assert castle.thumb_url == "https://archive.org/services/img/GIB1"
    assert (castle.width, castle.height) == (0, 0) and castle.author == "Gibson, Adrian"
    assert castle.title == "Bolton Castle (1965-05-01)"
    assert "via Internet Archive" in castle.attribution
    assert await provider.search(SearchRequest(query="x", kind="audio"), key=None) == []


async def test_internet_archive_finds_public_domain_films() -> None:
    pd = "http://creativecommons.org/publicdomain/mark/1.0/"
    film = archive_item(
        "Newsreel1936",
        pd,
        [
            {"name": "Newsreel1936.mpeg", "source": "original", "format": "MPEG2"},
            {"name": "Newsreel1936_512kb.mp4", "source": "derivative", "format": "512Kb MPEG4"},
            {
                "name": "Newsreel1936.ia.mp4",
                "source": "derivative",
                "format": "h.264 IA",
                "length": "9:30",
            },
        ],
    )
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/advancedsearch.php":
            return httpx.Response(
                200, json={"response": {"docs": [{"identifier": "Newsreel1936"}]}}
            )
        return httpx.Response(200, json=film)

    provider = InternetArchiveProvider(mock_http(handler))
    found = await provider.search(SearchRequest(query="zeppelin", kind="video"), key=None)
    assert "mediatype:movies" in seen[0].url.params["q"]
    assert len(found) == 1 and found[0].kind == "video" and found[0].license == "PD"
    assert found[0].download_url.endswith("/Newsreel1936.ia.mp4")
    assert found[0].duration_us == 570_000_000


async def test_met_search_reads_public_domain_objects() -> None:
    objects = {
        1: {
            "objectID": 1,
            "isPublicDomain": True,
            "primaryImage": "https://images.metmuseum.org/a.jpg",
            "primaryImageSmall": "https://images.metmuseum.org/small/a.jpg",
            "title": "The Death of Socrates",
            "objectDate": "1787",
            "artistDisplayName": "Jacques Louis David",
            "objectURL": "https://www.metmuseum.org/art/collection/search/1",
        },
        2: {"objectID": 2, "isPublicDomain": False, "primaryImage": "https://x/b.jpg"},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/search"):
            assert request.url.params["isPublicDomain"] == "true"
            return httpx.Response(200, json={"total": 3, "objectIDs": [1, 2, 3]})
        object_id = int(request.url.path.rsplit("/", 1)[-1])
        if object_id not in objects:
            return httpx.Response(404, json={"message": "not found"})
        return httpx.Response(200, json=objects[object_id])

    found = await MetProvider(mock_http(handler)).search(SearchRequest(query="Socrates"), key=None)
    [socrates] = found
    assert socrates.id == "met:1" and socrates.license == "CC0"
    assert socrates.title == "The Death of Socrates (1787)"
    assert (socrates.width, socrates.height) == (0, 0)
    assert socrates.thumb_url.endswith("/small/a.jpg")


async def test_cleveland_search_takes_cc0_print_copies() -> None:
    cdn = "https://openaccess-cdn.clevelandart.org/1972.17.2"
    gros = {
        "id": 146727,
        "accession_number": "1972.17.2",
        "share_license_status": "CC0",
        "title": "Egyptian Family",
        "creation_date": "c. 1835",
        "creators": [{"description": "Antoine-Jean Gros (French, 1771–1835)"}],
        "url": "https://clevelandart.org/art/1972.17.2",
        "images": {
            "web": {"url": f"{cdn}/1972.17.2_web.jpg", "width": "326", "height": "893"},
            "print": {"url": f"{cdn}/1972.17.2_print.jpg", "width": "1242", "height": "3400"},
            "full": {"url": f"{cdn}/1972.17.2_full.tif", "width": "2155", "height": "5897"},
        },
    }
    copyrighted = {**gros, "id": 2, "share_license_status": "Copyrighted"}
    tiff_only = {
        **gros,
        "id": 3,
        "images": {"full": {"url": "https://x/a.tif", "width": "10", "height": "10"}},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["cc0"] == "1" and request.url.params["has_image"] == "1"
        return httpx.Response(200, json={"data": [gros, copyrighted, tiff_only]})

    provider = ClevelandProvider(mock_http(handler))
    [found] = await provider.search(SearchRequest(query="pyramids"), key=None)
    assert found.id == "cleveland:146727" and found.license == "CC0"
    assert found.download_url.endswith("_print.jpg") and (found.width, found.height) == (1242, 3400)
    assert found.thumb_url.endswith("_web.jpg")
    assert found.title == "Egyptian Family (c. 1835)" and found.author == "Antoine-Jean Gros"
    assert "The Cleveland Museum of Art" in found.attribution
    assert await provider.search(SearchRequest(query="x", kind="video"), key=None) == []


def smithsonian_row(ids_id: str = "NPG-NPG_77_99", access: str = "CC0") -> dict[str, Any]:
    return {
        "id": "ld1-1",
        "title": "Napoleon Sarony <I>Self-Portrait</I>",
        "url": "edanmdm:npg_NPG.77.99",
        "content": {
            "freetext": {
                "date": [{"label": "Date", "content": "c. 1874"}],
                "name": [
                    {"label": "Sitter", "content": "Someone Else"},
                    {"label": "Artist", "content": "Napoleon Sarony, 9 Mar 1821 - 9 Nov 1896"},
                ],
            },
            "descriptiveNonRepeating": {
                "record_ID": "npg_NPG.77.99",
                "data_source": "National Portrait Gallery",
                "record_link": "https://npg.si.edu/object/npg_NPG.77.99",
                "online_media": {
                    "media": [
                        {
                            "type": "Images",
                            "idsId": ids_id,
                            "usage": {"access": access},
                            "width": 5705,
                            "height": 7360,
                        }
                    ]
                },
            },
        },
    }


async def test_smithsonian_search_takes_cc0_pictures_and_hides_the_key() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.params["api_key"] == "bad":
            return httpx.Response(403, json={"error": {"code": "API_KEY_INVALID", "key": "bad"}})
        rows = [smithsonian_row(), smithsonian_row(access="usage conditions apply")]
        rows.append(smithsonian_row(ids_id="bad id/../x"))
        return httpx.Response(200, json={"response": {"rows": rows, "rowCount": 3}})

    provider = SmithsonianProvider(mock_http(handler))
    [found] = await provider.search(SearchRequest(query="Sarony"), key="si-key")
    assert seen[0].url.params["q"] == (
        '(Sarony) AND online_media_type:"Images" AND media_usage:"CC0"'
    )
    assert found.id == "smithsonian:npg_NPG.77.99" and found.license == "CC0"
    assert found.download_url.endswith("?id=NPG-NPG_77_99&max=2560")
    assert (found.width, found.height) == (1984, 2560)
    assert found.title == "Napoleon Sarony Self-Portrait (c. 1874)"
    assert found.author == "Napoleon Sarony"
    assert "National Portrait Gallery, Smithsonian Institution" in found.attribution

    with pytest.raises(ProviderError) as refused:
        await provider.search(SearchRequest(query="x"), key="bad")
    assert refused.value.kind == "auth" and '"bad"' not in str(refused.value)
    with pytest.raises(ProviderError) as no_key:
        await provider.search(SearchRequest(query="x"), key=None)
    assert no_key.value.kind == "no_key"


async def test_unknown_size_is_usable_and_measured_on_download(tmp_path: Path) -> None:
    unknown = candidate("met:7", 0, 0, license="CC0").model_copy(
        update={"download_url": "https://x/a.jpg"}
    )
    assert usable(unknown) and not usable(candidate("small", 300, 200))
    neutral = score(unknown, query_index=0, source_index=0, preferred="image")
    assert neutral == -unknown.rank + 2 + 3  # license and kind only

    picture = tmp_path / "picture.jpg"
    Image.new("RGB", (1200, 800), "gray").save(picture)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, content=picture.read_bytes(), headers={"content-type": "image/jpeg"}
        )

    asset = await download(mock_http(handler), tmp_path, unknown)
    assert (asset["width"], asset["height"]) == (1200, 800)


def europeana_item(record_id: str, rights: str, **extra: Any) -> dict[str, Any]:
    return {
        "id": record_id,
        "title": ["Edinburgh Castle"],
        "year": ["1872"],
        "dcCreator": ["http://data.europeana.eu/agent/1", "Wilson, George Washington"],
        "dataProvider": ["SLUB Dresden"],
        "rights": [rights],
        "edmIsShownBy": [f"http://fotothek.example.org{record_id}.jpg"],
        "edmPreview": ["https://api.europeana.eu/thumbnail/v2/url.json?uri=x&type=IMAGE"],
        **extra,
    }


async def test_europeana_search_filters_licenses_and_hides_the_key() -> None:
    seen: list[httpx.Request] = []
    pd = "http://creativecommons.org/publicdomain/mark/1.0/"
    items = [
        europeana_item("/2048128/df_lb_1", pd),
        europeana_item("/1/nc", "http://creativecommons.org/licenses/by-nc/4.0/"),
        europeana_item("/1/rs", "http://rightsstatements.org/vocab/InC/1.0/"),
        europeana_item("/1/nofile", pd, edmIsShownBy=[]),
        europeana_item("bad id", pd),
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.params["wskey"] == "bad-key":
            return httpx.Response(401, json={"apikey": "bad-key", "success": False})
        return httpx.Response(200, json={"success": True, "items": items})

    provider = EuropeanaProvider(mock_http(handler))
    found = await provider.search(SearchRequest(query="castle"), key="eu-key")
    params = seen[0].url.params
    assert params["reusability"] == "open" and params["query"] == "castle"
    assert params.get_list("qf") == [
        "TYPE:IMAGE",
        "IMAGE_SIZE:large",
        "IMAGE_SIZE:extra_large",
        "MIME_TYPE:image/jpeg",
        "MIME_TYPE:image/png",
    ]
    assert [c.id for c in found] == ["europeana:2048128/df_lb_1"]
    castle = found[0]
    assert castle.license == "PD" and castle.license_url == pd
    assert (
        castle.title == "Edinburgh Castle (1872)" and castle.author == "Wilson, George Washington"
    )
    assert castle.page_url == "https://www.europeana.eu/item/2048128/df_lb_1"
    assert castle.download_url == "http://fotothek.example.org/2048128/df_lb_1.jpg"
    assert (castle.width, castle.height) == (0, 0)
    assert "SLUB Dresden via Europeana" in castle.attribution
    assert await provider.search(SearchRequest(query="x", kind="video"), key="eu-key") == []
    with pytest.raises(ProviderError) as missing:
        await provider.search(SearchRequest(query="x"), key=None)
    assert missing.value.kind == "no_key"
    with pytest.raises(ProviderError) as refused:
        await provider.search(SearchRequest(query="x"), key="bad-key")
    assert refused.value.kind == "auth" and "bad-key" not in str(refused.value)


def test_kinds_follow_the_media_preference() -> None:
    # Video first for every shot a camera could film; paintings, maps and graphics stay still.
    assert kinds_for("archive_photo", "video") == ("video", "image")
    assert kinds_for("footage", "video") == ("video", "image")
    assert kinds_for("painting", "video") == ("image",)
    assert kinds_for("map", "video") == ("image",)
    assert kinds_for("archive_photo", "mixed") == ("image",)
    assert kinds_for("footage", "mixed") == ("video", "image")
    assert kinds_for("footage", "photo") == ("image", "video")
    assert kinds_for("archive_photo", "photo") == ("image",)


def test_unfitting_candidates_are_not_offered() -> None:
    from storycut_engine.pipeline.media import fits_scene

    assert fits_scene(0.30, 0.31)
    assert not fits_scene(0.18, 0.19)  # below the floor: unrelated
    assert not fits_scene(0.23, 0.31)  # far behind the best one


async def test_more_asks_every_query_for_the_next_page(tmp_path: Path) -> None:
    from storycut_engine.pipeline.media import SceneQuery, SceneSearch, SearchCache
    from storycut_engine.providers.base import ProviderInfo

    asked: list[tuple[str, int]] = []

    class Source:
        info = ProviderInfo(
            id="x", category="media", mode="free_api", name="X", license="-", needs_key=False
        )
        kinds = ("image",)

        async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
            asked.append((request.query, request.limit))
            return [candidate(f"{request.query}:{i}", 1920, 1080) for i in range(request.limit)]

    class Sources:
        def usable(self) -> tuple[list[Any], list[str]]:
            return [(Source(), None)], []

    finder = SceneSearch(Sources(), SearchCache(tmp_path))  # type: ignore[arg-type]
    scene = SceneQuery(id="s", queries=["walls", "ships"], exclude=["walls:0"])
    # A normal search stops at the first query that gives enough candidates.
    await finder.find(scene, 4)
    assert asked == [("walls", 20)]
    asked.clear()
    found = await finder.find(scene, 4, more=1)
    assert asked == [("walls", 40), ("ships", 40)]
    assert "walls:0" not in {c.id for c in found} and len(found) == 79
