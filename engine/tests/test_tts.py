from __future__ import annotations

import hashlib
import io
import json
import time
import wave
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.tts import EdgeTtsProvider, PiperProvider
from storycut_engine.providers.tts.edge import rate_of
from storycut_engine.providers.tts.piper import wav_duration_us

from .conftest import TOKEN


def make_wav(seconds: float, rate: int = 22050) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(b"\x00\x00" * int(rate * seconds))
    return buffer.getvalue()


# -- Edge ------------------------------------------------------------------------------------
EDGE_VOICES = [
    {"ShortName": "ru-RU-DmitryNeural", "Locale": "ru-RU", "Gender": "Male"},
    {"ShortName": "en-US-AndrewMultilingualNeural", "Locale": "en-US", "Gender": "Male"},
    {"ShortName": "fr-FR-HenriNeural", "Locale": "fr-FR", "Gender": "Male"},
    {"ShortName": "it-IT-GiuseppeMultilingualNeural", "Locale": "it-IT", "Gender": "Male"},
]


def edge(chunks: list[dict[str, Any]] | Exception) -> EdgeTtsProvider:
    calls: list[tuple[str, str, str]] = []

    async def list_voices() -> list[dict[str, Any]]:
        return EDGE_VOICES

    async def stream(text: str, voice: str, rate: str) -> AsyncIterator[dict[str, Any]]:
        calls.append((text, voice, rate))
        if isinstance(chunks, Exception):
            raise chunks
        for chunk in chunks:
            yield chunk

    provider = EdgeTtsProvider(list_voices, stream)
    provider.retry_delays = (0.0, 0.0)  # retry at once in tests
    provider.calls = calls  # type: ignore[attr-defined]
    return provider


async def test_edge_retries_refused_requests() -> None:
    attempts: list[int] = []

    async def stream(text: str, voice: str, rate: str) -> AsyncIterator[dict[str, Any]]:
        attempts.append(1)
        if len(attempts) < 3:
            raise ConnectionError("closed before audio")
        yield {"type": "audio", "data": b"x" * 600}

    provider = EdgeTtsProvider(stream=stream)
    provider.retry_delays = (0.0, 0.0)
    audio = await provider.synthesize("x", "v")
    assert (len(attempts), audio.duration_us) == (3, 100_000)


def test_rate_of() -> None:
    assert (rate_of(1.0), rate_of(1.15), rate_of(0.9)) == ("+0%", "+15%", "-10%")


async def test_edge_voices_and_synthesis() -> None:
    provider = edge([{"type": "audio", "data": b"x" * 6000}, {"type": "SentenceBoundary"}])
    ru = await provider.voices("ru")
    # Native voices first, then multilingual voices of other locales (also it-IT ones).
    assert [(v.id, v.language, v.gender) for v in ru] == [
        ("ru-RU-DmitryNeural", "ru", "male"),
        ("en-US-AndrewMultilingualNeural", "ru", "male"),
        ("it-IT-GiuseppeMultilingualNeural", "ru", "male"),
    ]
    assert ru[0].name == "Dmitry (ru-RU)"
    assert [v.name for v in await provider.voices("en")] == [
        "Andrew · multilingual (en-US)",
        "Giuseppe · multilingual (it-IT)",
    ]

    audio = await provider.synthesize("Привет", "ru-RU-DmitryNeural", speed=1.1)
    assert (audio.ext, audio.duration_us, audio.media_type) == ("mp3", 1_000_000, "audio/mpeg")
    assert provider.calls == [("Привет", "ru-RU-DmitryNeural", "+10%")]  # type: ignore[attr-defined]


async def test_edge_errors() -> None:
    with pytest.raises(ProviderError) as info:
        await edge(ConnectionError("down")).synthesize("x", "v")
    assert info.value.kind == "unavailable"
    with pytest.raises(ProviderError) as info:
        await edge([]).synthesize("x", "v")
    assert info.value.kind == "bad_response"


# -- Piper -----------------------------------------------------------------------------------
MODEL = b"onnx-model-bytes"
CONFIG = b'{"audio": {"sample_rate": 22050}}'
CATALOG = {
    "ru_RU-denis-medium": {
        "key": "ru_RU-denis-medium",
        "name": "denis",
        "language": {"code": "ru_RU", "family": "ru"},
        "quality": "medium",
        "files": {
            "ru/ru_RU/denis/medium/ru_RU-denis-medium.onnx": {
                "size_bytes": len(MODEL),
                "md5_digest": hashlib.md5(MODEL).hexdigest(),
            },
            "ru/ru_RU/denis/medium/ru_RU-denis-medium.onnx.json": {"size_bytes": len(CONFIG)},
            "ru/ru_RU/denis/medium/MODEL_CARD": {"size_bytes": 10},
        },
    },
    "en_US-ryan-high": {
        "key": "en_US-ryan-high",
        "name": "ryan",
        "language": {"code": "en_US", "family": "en"},
        "quality": "high",
        "files": {},
    },
}


def piper_http(requests: list[str], model: bytes = MODEL) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.path)
        if request.url.path.endswith("voices.json"):
            return httpx.Response(200, json=CATALOG)
        if request.url.path.endswith(".onnx"):
            return httpx.Response(200, content=model)
        if request.url.path.endswith(".onnx.json"):
            return httpx.Response(200, content=CONFIG)
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def piper(tmp_path: Path, requests: list[str], model: bytes = MODEL) -> PiperProvider:
    def loader(path: Path) -> str:
        assert path.read_bytes() == MODEL
        return "loaded-voice"

    def synthesizer(voice: Any, text: str, speed: float) -> bytes:
        assert voice == "loaded-voice"
        return make_wav(len(text) / 10 / speed)

    return PiperProvider(piper_http(requests, model), tmp_path / "piper", loader, synthesizer)


async def test_piper_catalog_download_and_synthesis(tmp_path: Path) -> None:
    requests: list[str] = []
    provider = piper(tmp_path, requests)
    voices = await provider.voices("ru")
    assert len(voices) == 1
    voice = voices[0]
    assert (voice.id, voice.locale, voice.installed) == ("ru_RU-denis-medium", "ru-RU", False)
    assert voice.license_url and voice.license_url.endswith("ru/ru_RU/denis/medium/MODEL_CARD")
    assert provider.needs_download("ru_RU-denis-medium")

    with pytest.raises(ProviderError):
        await provider.synthesize("x", "ru_RU-denis-medium")

    progress: list[float] = []
    await provider.download("ru_RU-denis-medium", lambda f, _m: progress.append(f))
    assert not provider.needs_download("ru_RU-denis-medium")
    assert progress[-1] == 1.0
    assert not any(p.endswith("MODEL_CARD") for p in requests)

    audio = await provider.synthesize("0123456789", "ru_RU-denis-medium", speed=2.0)
    assert (audio.ext, audio.duration_us) == ("wav", 500_000)
    assert (await provider.voices("ru"))[0].installed

    # Stress marks (ADR 0040) are dropped before Piper: the same ten letters are read.
    audio = await provider.synthesize("за\u0301мок12345", "ru_RU-denis-medium", speed=2.0)
    assert audio.duration_us == 500_000

    # The catalog is cached on disk: a new provider does not fetch it again.
    requests.clear()
    await piper(tmp_path, requests).voices("en")
    assert requests == []


async def test_piper_rejects_corrupted_download(tmp_path: Path) -> None:
    provider = piper(tmp_path, [], model=b"broken")
    with pytest.raises(ProviderError) as info:
        await provider.download("ru_RU-denis-medium", lambda f, m: None)
    assert info.value.kind == "bad_response"
    assert provider.needs_download("ru_RU-denis-medium")
    assert list((tmp_path / "piper").glob("*.part")) == []


async def test_piper_works_offline_with_builtin_catalog(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline")

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    voices = await PiperProvider(http, tmp_path / "piper").voices("de")
    assert [v.id for v in voices] == ["de_DE-thorsten-medium"]


def test_wav_duration() -> None:
    assert wav_duration_us(make_wav(1.5)) == 1_500_000


# -- jobs and routes -------------------------------------------------------------------------
@pytest.fixture
def voice_client(tmp_path: Path) -> TestClient:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "d", log_dir=tmp_path / "l")
    from storycut_engine.providers.secrets import MemorySecretStore

    ctx = EngineContext.build(settings, secrets=MemorySecretStore())
    ctx.tts["edge"] = edge([{"type": "audio", "data": b"m" * 3000}])  # type: ignore[assignment]
    ctx.tts["piper"] = piper(tmp_path, [])
    client = TestClient(create_app(ctx))
    client.headers["Authorization"] = f"Bearer {TOKEN}"
    return client


def wait_job(client: TestClient, job_id: str) -> dict[str, Any]:
    for _ in range(300):
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_voice_routes_and_jobs(voice_client: TestClient, tmp_path: Path) -> None:
    with voice_client as client:
        catalog = client.get("/api/tts/voices", params={"language": "ru"}).json()
        providers = {p["id"] for p in catalog["providers"]}
        assert providers == {"edge", "piper", "chatterbox", "kokoro", "gemini_tts", "google_tts"}
        local = {v["id"] for v in catalog["voices"] if v["provider"] != "gemini_tts"}
        assert local == {
            "ru-RU-DmitryNeural",
            "en-US-AndrewMultilingualNeural",
            "it-IT-GiuseppeMultilingualNeural",
            "ru_RU-denis-medium",
        }
        assert client.get("/api/tts/voices", params={"language": "fr"}).status_code == 400

        preview = client.post(
            "/api/tts/preview",
            json={"provider": "edge", "voice": "ru-RU-DmitryNeural", "text": "Да"},
        )
        assert preview.headers["content-type"] == "audio/mpeg" and len(preview.content) == 3000
        not_downloaded = client.post(
            "/api/tts/preview",
            json={"provider": "piper", "voice": "ru_RU-denis-medium", "text": "Да"},
        )
        assert not_downloaded.status_code == 409

        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()

        # Piper downloads the voice inside the job, then writes one WAV per fragment.
        params = {
            "directory": str(project_dir),
            "voice": {"provider": "piper", "voice": "ru_RU-denis-medium", "speed": 1.0},
            "items": [{"id": "s1", "text": "0123456789"}, {"id": "s2", "text": "01234"}],
            "paragraph_id": "p1",
        }
        job = client.post("/api/jobs", json={"kind": "voice.synthesize", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        items = done["result"]["items"]
        assert [(i["id"], i["duration_us"], i["format"]) for i in items] == [
            ("s1", 1_000_000, "wav"),
            ("s2", 500_000, "wav"),
        ]
        assert all(i["path"].startswith("generated/voice/") for i in items)

        media = client.get(
            "/api/projects/media", params={"directory": str(project_dir), "path": items[0]["path"]}
        )
        assert media.status_code == 200 and media.content[:4] == b"RIFF"
        escape = client.get(
            "/api/projects/media",
            params={"directory": str(project_dir), "path": "../d/jobs.db"},
        )
        assert escape.status_code == 403

        bad = {**params, "directory": str(tmp_path)}
        job = client.post("/api/jobs", json={"kind": "voice.synthesize", "params": bad}).json()
        assert "not a project folder" in wait_job(client, job["id"])["error"]

        job = client.post(
            "/api/jobs",
            json={"kind": "voice.download", "params": {"provider": "piper", "voice": "nope"}},
        ).json()
        assert "unknown voice" in wait_job(client, job["id"])["error"]
        assert json.loads(json.dumps(done))  # the job result is plain JSON


def test_fragments_with_their_own_voice(voice_client: TestClient, tmp_path: Path) -> None:
    # [[voice:quote]] markup (ADR 0039): one fragment of the job is voiced by another provider.
    with voice_client as client:
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        params = {
            "directory": str(project_dir),
            "voice": {"provider": "piper", "voice": "ru_RU-denis-medium", "speed": 1.0},
            "items": [
                {"id": "s1", "text": "0123456789"},
                {
                    "id": "s2",
                    "text": "Да",
                    "voice": {"provider": "edge", "voice": "ru-RU-DmitryNeural", "speed": 1.1},
                },
            ],
        }
        job = client.post("/api/jobs", json={"kind": "voice.synthesize", "params": params}).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        items = done["result"]["items"]
        assert [(i["provider"], i["voice"], i["format"]) for i in items] == [
            ("piper", "ru_RU-denis-medium", "wav"),
            ("edge", "ru-RU-DmitryNeural", "mp3"),
        ]
        assert done["result"]["provider"] == "piper"

        params["items"][1]["voice"]["provider"] = "nope"  # type: ignore[index]
        job = client.post("/api/jobs", json={"kind": "voice.synthesize", "params": params}).json()
        assert "unknown voice provider" in wait_job(client, job["id"])["error"]
