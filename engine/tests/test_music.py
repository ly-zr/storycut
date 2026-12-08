from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any, ClassVar

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline import music
from storycut_engine.pipeline.media import url_extension
from storycut_engine.providers.media import (
    IncompetechProvider,
    MediaCandidate,
    SearchRequest,
    WikimediaProvider,
    music_license_allowed,
)
from storycut_engine.providers.media.incompetech import length_s, match, parse_query
from storycut_engine.providers.secrets import MemorySecretStore

from .conftest import TOKEN
from .test_media import wait_job

MP3 = b"ID3" + b"\x00" * 2000


def piece(title: str, feel: str, instruments: str, genre: str = "22", **extra: Any) -> dict:
    return {
        "uuid": title.lower().replace(" ", "-"),
        "title": title,
        "filename": f"{title}.mp3",
        "length": extra.pop("length", "00:03:20"),
        "instruments": instruments,
        "genre": genre,
        "description": extra.pop("description", ""),
        "feel": feel,
        "isrc": f"US{title[:3].upper()}",
        **extra,
    }


CATALOG = [
    piece("Synth Battle", "Epic, Action", "Synths, Drums", genre="7"),
    piece("Siege Drums", "Epic, Intense", "Strings, Brass, Timpani"),
    piece("Quiet Field", "Calming, Relaxed", "Piano, Strings"),
    piece("Short Sting", "Epic", "Brass", length="00:00:20"),
    piece("War Hymn", "Epic, Aggressive", "Choir, Strings"),
]


def audio_page(pageid: int, index: int, license_name: str = "Public domain", **info: Any) -> dict:
    name = f"Symphony_{pageid}.flac"
    base = {
        "mime": "audio/x-flac",
        "url": f"https://upload.wikimedia.org/wikipedia/commons/a/ab/{name}",
        "duration": 300.5,
        "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{name}",
        "derivatives": [
            {
                "type": 'audio/ogg; codecs="vorbis"',
                "src": f"https://upload.wikimedia.org/t/{name}.ogg",
            },
            {"type": "audio/mpeg", "src": f"https://upload.wikimedia.org/t/{name}.mp3"},
        ],
        "extmetadata": {
            "LicenseShortName": {"value": license_name},
            "Artist": {"value": "Musopen"},
            "ObjectName": {"value": f"Symphony {pageid}"},
        },
    }
    base.update(info)
    return {"pageid": pageid, "index": index, "title": f"File:{name}", "videoinfo": [base]}


WIKI_AUDIO = {
    "query": {
        "pages": [
            audio_page(11, 1),
            audio_page(12, 2, "CC BY-SA 4.0"),  # share-alike: not for music
            audio_page(13, 3, duration=30),  # a fragment
            audio_page(14, 4, "CC BY 4.0", duration=1000),
        ]
    }
}


# -- helpers ----------------------------------------------------------------------------------
def test_licenses_for_music() -> None:
    assert all(map(music_license_allowed, ["PD", "CC0", "CC-BY-4.0", "CC-BY-3.0"]))
    assert not any(
        map(music_license_allowed, ["CC-BY-SA-4.0", "CC-BY-NC-4.0", "Pixabay", "unknown"])
    )


def test_incompetech_matching() -> None:
    assert length_s("00:05:07") == 307 and length_s("4:01") == 241 and length_s("x") == 0
    assert parse_query("Epic strings -Synths") == (["epic", "strings"], ["synths"])
    siege, synth = CATALOG[1], CATALOG[0]
    # Mood words weigh most; instruments match singular and plural; "-" rules a piece out.
    assert match(siege, ["epic"], []) == 3.0
    assert match(siege, ["epic", "string"], []) == 4.5
    # Instruments alone do not make a piece fit: it must share a mood.
    assert match(siege, ["string"], []) == 0.0
    assert match(synth, ["epic"], ["synths"]) == 0.0
    assert match(siege, ["intense", "soundtrack"], []) == 5.0


async def test_incompetech_search() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        assert request.url.path.endswith("/pieces.json")
        return httpx.Response(200, json=CATALOG)

    provider = IncompetechProvider(httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    found = await provider.search(
        SearchRequest(query="epic intense strings -synths", kind="audio"), key=None
    )
    assert [c.title for c in found] == ["Siege Drums", "War Hymn"]
    first = found[0]
    assert first.id == "incompetech:siege-drums" and first.kind == "audio"
    assert first.download_url.endswith("/mp3-royaltyfree/Siege%20Drums.mp3")
    assert first.duration_us == 200_000_000 and first.license == "CC-BY-4.0"
    assert first.attribution.startswith('"Siege Drums" Kevin MacLeod (incompetech.com)')
    assert first.tags[:3] == ["Epic", "Intense", "Soundtrack"]
    assert await provider.search(SearchRequest(query="x", kind="image"), key=None) == []
    await provider.search(SearchRequest(query="calm", kind="audio"), key=None)
    assert calls == 1  # the catalogue is read once


async def test_wikimedia_audio_search() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["gsrsearch"] == "Musopen adagio filetype:audio"
        assert request.url.params["prop"] == "videoinfo"
        return httpx.Response(200, json=WIKI_AUDIO)

    provider = WikimediaProvider(httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    found = await provider.search(SearchRequest(query="Musopen adagio", kind="audio"), key=None)
    assert [c.id for c in found] == ["wikimedia:11", "wikimedia:14"]
    assert found[0].download_url.endswith("Symphony_11.flac.mp3")
    assert found[0].duration_us == 300_500_000 and found[0].license == "PD"
    assert found[1].license == "CC-BY-4.0" and "Musopen" in found[1].attribution


def test_url_extension() -> None:
    def cand(url: str, kind: str = "audio") -> MediaCandidate:
        return MediaCandidate(
            id="x",
            provider="x",
            kind=kind,
            page_url="",
            thumb_url="",
            download_url=url,  # type: ignore[arg-type]
            width=0,
            height=0,
            license="PD",
        )

    assert url_extension(cand("https://x/a/Some%20Piece.mp3")) == "mp3"
    assert url_extension(cand("https://x/a.ogg?x=1")) == "ogg"
    assert url_extension(cand("https://x/a.exe")) is None
    assert url_extension(cand("https://x/a.mp3", kind="image")) is None


def test_queries_for_sources() -> None:
    q = music.queries_for("incompetech", "epic", "orchestral")
    assert len(q) == 1 and q[0].startswith("epic action") and "-synths" in q[0]
    assert music.queries_for("wikimedia", "somber", "orchestral")[0] == "Musopen adagio"
    # The period style has its own recordings; the electronic one has none on Commons.
    assert music.queries_for("wikimedia", "epic", "period")[0] == "medieval music"
    assert music.queries_for("wikimedia", "epic", "electronic") == []
    assert music.queries_for("pexels", "epic", "orchestral") == []
    # Unknown ids fall back to the defaults.
    assert music.queries_for("wikimedia", "??", "??") == music.queries_for(
        "wikimedia", "calm", "orchestral"
    )


def test_clean_plan() -> None:
    items = [
        {"chapter": 2, "mood": "Epic", "style": "period"},
        {"chapter": "1", "mood": "nonsense"},
        {"chapter": 2, "mood": "calm"},  # second answer for chapter 2: ignored
        {"chapter": 9, "mood": "dark"},
        "junk",
    ]
    assert music.clean_plan(items, ["a", "b", "c"]) == [
        {"chapter_id": "a", "mood": "calm", "style": "period"},
        {"chapter_id": "b", "mood": "epic", "style": "period"},
        {"chapter_id": "c", "mood": "calm", "style": "period"},
    ]
    assert music.clean_plan([], ["a"]) == [
        {"chapter_id": "a", "mood": "calm", "style": "orchestral"}
    ]


def test_pick_covers_the_chapter() -> None:
    def cand(cid: str, seconds: int) -> MediaCandidate:
        return MediaCandidate(
            id=cid,
            provider="x",
            kind="audio",
            page_url="",
            thumb_url="",
            download_url="",
            width=0,
            height=0,
            license="PD",
            duration_us=seconds * 1_000_000,
        )

    ranked = [cand("a", 200), cand("b", 100), cand("c", 300), cand("d", 50)]
    assert [c.id for c in music.pick(ranked, 150_000_000, set())] == ["a"]
    # 197 + 97 s cover 290 s; the used piece goes last.
    assert [c.id for c in music.pick(ranked, 290_000_000, {"a"})] == ["b", "c"]
    assert len(music.pick(ranked, 10_000_000_000, set())) == music.MAX_TRACKS
    assert music.pick([], 1, set()) == []


def test_parse_loudness() -> None:
    summary = "[Parsed_ebur128_0] Summary:\n  Integrated loudness:\n    I:         -18.4 LUFS\n"
    assert music.parse_loudness("    I:  -30.0 LUFS\n" + summary) == -18.4
    assert music.parse_loudness("nothing") is None
    assert music.parse_loudness("    I:  -70.0 LUFS") is None


def _ffmpeg() -> str | None:
    return shutil.which("ffmpeg")


@pytest.mark.skipif(_ffmpeg() is None, reason="needs FFmpeg")
def test_measure_loudness(tmp_path: Path) -> None:
    # Loudness follows the level: a tone 10 dB louder measures 10 LU more (BS.1770).
    def tone(name: str, gain_db: int) -> float | None:
        path = tmp_path / name
        command = [_ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "sine=frequency=1000:duration=3"]
        subprocess.run([*command, "-af", f"volume={gain_db}dB", str(path)], check=True)  # type: ignore[list-item]
        return music.measure_loudness(path, None)

    quiet, loud = tone("quiet.wav", -10), tone("loud.wav", 0)
    assert quiet is not None and loud is not None
    assert abs(loud - quiet - 10) < 0.3


# -- jobs -------------------------------------------------------------------------------------
class FakeChain:
    def __init__(self, answer: dict[str, Any]) -> None:
        self.answer = answer
        self.prompts: list[str] = []

    async def generate(self, messages: Any, **_: Any) -> tuple[str, str]:
        self.prompts.append(messages[-1]["content"])
        return json.dumps(self.answer), "fake"


async def test_plan_job() -> None:
    chain = FakeChain({"chapters": [{"chapter": 1, "mood": "dark", "style": "orchestral"}]})
    handlers = music.make_handlers(chain, None, None, None, None)  # type: ignore[arg-type]

    class Ctx:
        params: ClassVar[dict[str, Any]] = {
            "language": "en",
            "topic": {"title": "Fall"},
            "chapters": [{"id": "c1", "title": "Siege", "text": "The walls fell."}],
        }

        def progress(self, *_: Any) -> None:
            pass

    result = await handlers["music.plan"](Ctx())
    assert result == {
        "chapters": [{"chapter_id": "c1", "mood": "dark", "style": "orchestral"}],
        "provider": "fake",
    }
    assert "1. Siege: The walls fell." in chain.prompts[0]
    assert "- epic — battles" in chain.prompts[0]


def test_clean_moments() -> None:
    items = [
        {"scene": 3, "kind": "Swell", "anchor": "  the   walls  fell "},
        {"scene": 3, "kind": "pause", "anchor": "same scene"},  # one moment per scene
        {"scene": "1", "kind": "pause", "anchor": "He died."},
        {"scene": 2, "kind": "swell", "anchor": "second swell"},  # one swell only
        {"scene": 9, "kind": "pause"},
        {"scene": 2, "kind": "boom"},
        "junk",
    ]
    assert music.clean_moments(items, ["a", "b", "c"]) == [
        {"scene_id": "a", "kind": "pause", "anchor": "He died."},
        {"scene_id": "c", "kind": "swell", "anchor": "the walls fell"},
    ]
    assert music.clean_moments([], ["a"]) == []


async def test_moments_job() -> None:
    chain = FakeChain({"moments": [{"scene": 2, "kind": "swell", "anchor": "The walls"}]})
    handlers = music.make_handlers(chain, None, None, None, None)  # type: ignore[arg-type]

    class Ctx:
        params: ClassVar[dict[str, Any]] = {
            "language": "en",
            "topic": {"title": "Fall"},
            "chapter_title": "Siege",
            "scenes": [{"id": "s1", "text": "Dawn."}, {"id": "s2", "text": "The walls fell."}],
        }

        def progress(self, *_: Any) -> None:
            pass

    result = await handlers["music.moments"](Ctx())
    assert result == {
        "moments": [{"scene_id": "s2", "kind": "swell", "anchor": "The walls"}],
        "provider": "fake",
    }
    assert "2. The walls fell." in chain.prompts[0]
    assert 'Chapter: "Siege"' in chain.prompts[0]


def test_search_and_download_jobs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: dict[str, int] = {}
    # FFmpeg is slow to start on some machines; the measurement has its own test.
    monkeypatch.setattr(music, "measure_loudness", lambda path, _dir: -20.0)

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host
        calls[host] = calls.get(host, 0) + 1
        if host == "commons.wikimedia.org":
            return httpx.Response(200, json=WIKI_AUDIO)
        if host == "incompetech.com" and request.url.path.endswith("pieces.json"):
            return httpx.Response(200, json=CATALOG)
        if host in ("incompetech.com", "upload.wikimedia.org"):
            # Incompetech names no type: the file name tells it is MP3.
            kind = "audio/mpeg" if host == "upload.wikimedia.org" else "application/octet-stream"
            return httpx.Response(200, content=MP3, headers={"content-type": kind})
        raise AssertionError(f"unexpected request: {request.url}")

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(handler)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        search = {
            "directory": str(project_dir),
            "per_chapter": 3,
            "chapters": [
                # 400 s: two pieces of Commons (300.5 s and 1000 s, public domain first).
                {"id": "c1", "mood": "epic", "style": "orchestral", "duration_us": 400_000_000},
                # The same pieces are not repeated in the next chapter.
                {"id": "c2", "mood": "epic", "style": "orchestral", "duration_us": 100_000_000},
            ],
        }
        job = client.post("/api/jobs", json={"kind": "music.search", "params": search}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        c1, c2 = done["result"]["items"]
        assert [t["candidate_id"] for t in c1["tracks"]] == ["wikimedia:11", "wikimedia:14"]
        assert c1["tracks"][0]["path"] == "media/wikimedia_11.mp3"
        assert c1["tracks"][0]["kind"] == "audio"
        assert c1["tracks"][0]["loudness_lufs"] == -20.0
        assert (project_dir / "media" / "wikimedia_11.mp3").read_bytes() == MP3
        assert c1["candidates"][0]["id"] == "wikimedia:11"
        assert c2["tracks"][0]["candidate_id"].startswith("incompetech:")
        assert (project_dir / "media").joinpath(
            c2["tracks"][0]["path"].split("/")[-1]
        ).suffix == ".mp3"

        pick = {"directory": str(project_dir), "candidate": c2["candidates"][-1]}
        job = client.post("/api/jobs", json={"kind": "music.download", "params": pick}).json()
        result = wait_job(client, job["id"])["result"]
        assert result["path"].startswith("media/") and "loudness_lufs" in result
