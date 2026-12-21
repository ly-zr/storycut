from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.secrets import MemorySecretStore
from storycut_engine.providers.tts import ChatterboxProvider, VoiceStyle
from storycut_engine.providers.tts.chatterbox import display_name, parse_voice, safe_sample_name

from .conftest import TOKEN
from .test_tts import make_wav, wait_job


class FakeChatterbox:
    """Chatterbox-TTS-Server with the multilingual (or English) model loaded."""

    def __init__(self, model: str = "multilingual") -> None:
        self.model = model
        self.requests: list[dict[str, Any]] = []
        self.references = ["anna.wav"]
        self.uploads: list[bytes] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != "127.0.0.1":
            # Other providers (the Piper catalog) are offline in this test.
            raise httpx.ConnectError("offline")
        assert request.url.port == 8004
        path = request.url.path
        if path == "/api/model-info":
            return httpx.Response(
                200,
                json={
                    "loaded": True,
                    "type": self.model,
                    "device": "cuda",
                    "supports_multilingual": self.model == "multilingual",
                },
            )
        if path == "/get_predefined_voices":
            return httpx.Response(
                200, json=[{"display_name": "Abigail", "filename": "Abigail.wav"}]
            )
        if path == "/get_reference_files":
            return httpx.Response(200, json=self.references)
        if path == "/tts":
            self.requests.append(json.loads(request.content))
            return httpx.Response(
                200, content=make_wav(1.5, 24000), headers={"content-type": "audio/wav"}
            )
        if path == "/upload_reference":
            body = request.content
            self.uploads.append(body)
            assert b'name="files"; filename="My_voice.wav"' in body
            self.references.append("My_voice.wav")
            return httpx.Response(
                200,
                json={
                    "message": "Processed 1 file(s).",
                    "uploaded_files": ["My_voice.wav"],
                    "all_reference_files": self.references,
                    "errors": [],
                },
            )
        raise AssertionError(f"unexpected request: {request.url}")


def provider(server: FakeChatterbox, enabled: bool = True) -> ChatterboxProvider:
    http = httpx.AsyncClient(transport=httpx.MockTransport(server))
    return ChatterboxProvider(http, lambda: {"base_url": ""} if enabled else None)


def test_names() -> None:
    assert parse_voice("c:anna.wav") == ("clone", "anna.wav")
    assert parse_voice("p:Abigail.wav") == ("predefined", "Abigail.wav")
    with pytest.raises(ProviderError):
        parse_voice("Abigail.wav")
    assert display_name("anna_reading-2.wav") == "Anna Reading 2"
    assert safe_sample_name("Мой голос (1).WAV") == "Мой_голос_1.wav"
    with pytest.raises(ProviderError):
        safe_sample_name("voice.ogg")


async def test_voices_and_synthesis() -> None:
    server = FakeChatterbox()
    tts = provider(server)
    voices = await tts.voices("ru")
    assert [(v.id, v.name, v.cloned, v.locale) for v in voices] == [
        ("c:anna.wav", "Anna", True, "ru-RU"),
        ("p:Abigail.wav", "Abigail", False, "ru-RU"),
    ]
    audio = await tts.synthesize(
        "Весной город ждал рассвета.",
        "c:anna.wav",
        speed=1.1,
        language="ru",
        style=VoiceStyle(exaggeration=3.0, cfg_weight=0.3),
    )
    assert audio.ext == "wav" and audio.duration_us == 1_500_000
    sent = server.requests[-1]
    assert sent["voice_mode"] == "clone" and sent["reference_audio_filename"] == "anna.wav"
    assert sent["language"] == "ru" and sent["speed_factor"] == 1.1
    # Out-of-range values are clamped to what the server accepts.
    assert sent["exaggeration"] == 2.0 and sent["cfg_weight"] == 0.3
    await tts.synthesize("Hello.", "p:Abigail.wav")
    sent = server.requests[-1]
    assert sent["predefined_voice_id"] == "Abigail.wav" and sent["exaggeration"] == 0.5


async def test_disabled_and_english_model() -> None:
    assert await provider(FakeChatterbox(), enabled=False).voices("en") == []
    english = provider(FakeChatterbox(model="turbo"))
    with pytest.raises(ProviderError, match="Multilingual"):
        await english.synthesize("Привет.", "p:Abigail.wav", language="ru")
    # English text works with any model.
    assert (await english.synthesize("Hi.", "p:Abigail.wav", language="en")).duration_us > 0
    health = await english.health()
    assert health.ok is False and "Multilingual" in health.message
    assert (await provider(FakeChatterbox()).health()).message == "multilingual · cuda"


async def test_unreachable_server() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    tts = ChatterboxProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(refuse)), lambda: {"base_url": ""}
    )
    with pytest.raises(ProviderError, match=r"start\.bat") as info:
        await tts.voices("en")
    assert info.value.kind == "unavailable"


def test_settings_clone_and_voice_job(tmp_path: Path) -> None:
    server = FakeChatterbox()
    settings = Settings(token=TOKEN, data_dir=tmp_path / "d", log_dir=tmp_path / "l")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(server)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        state = client.get("/api/providers").json()
        assert state["settings"]["tts"] == [
            {
                "id": "chatterbox",
                "enabled": False,
                "model": "",
                "base_url": "",
                "server_dir": "",
                "chunk_chars": 0,
                "parallel": 1,
            },
            {
                "id": "kokoro",
                "enabled": False,
                "model": "",
                "base_url": "",
                "server_dir": "",
                "chunk_chars": 0,
                "parallel": 1,
            },
            {
                "id": "google_tts",
                "enabled": False,
                "model": "",
                "base_url": "",
                "server_dir": "",
                "chunk_chars": 0,
                "parallel": 1,
            },
        ]
        assert "chatterbox" in {p["id"] for p in state["providers"]}
        # Disabled: no voices, no requests to the server.
        catalog = client.get("/api/tts/voices", params={"language": "de"}).json()
        assert not [v for v in catalog["voices"] if v["provider"] == "chatterbox"]
        tts_chain = [{"id": "chatterbox", "enabled": True, "model": "", "base_url": ""}]
        client.put("/api/providers/settings", json={**state["settings"], "tts": tts_chain})
        assert client.post("/api/providers/chatterbox/test").json()["ok"] is True

        sample = tmp_path / "sample.wav"
        sample.write_bytes(make_wav(12, 24000))
        voice = client.post(
            "/api/tts/chatterbox/clone", json={"path": str(sample), "name": "My voice"}
        ).json()
        assert voice["id"] == "c:My_voice.wav" and voice["cloned"] is True
        bad = client.post("/api/tts/chatterbox/clone", json={"path": str(tmp_path / "x.ogg")})
        assert bad.status_code == 400
        catalog = client.get("/api/tts/voices", params={"language": "de"}).json()
        assert "c:My_voice.wav" in {v["id"] for v in catalog["voices"]}

        preview = client.post(
            "/api/tts/preview",
            json={
                "provider": "chatterbox",
                "voice": "c:My_voice.wav",
                "text": "Guten Morgen.",
                "language": "de",
                "exaggeration": 0.8,
            },
        )
        assert preview.headers["content-type"] == "audio/wav"
        assert server.requests[-1]["exaggeration"] == 0.8
        assert server.requests[-1]["cfg_weight"] == 0.5

        project_dir = tmp_path / "project"
        created = client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        )
        assert created.status_code == 200, created.text
        job = client.post(
            "/api/jobs",
            json={
                "kind": "voice.synthesize",
                "params": {
                    "directory": str(project_dir),
                    "language": "de",
                    "voice": {
                        "provider": "chatterbox",
                        "voice": "p:Abigail.wav",
                        "speed": 1.0,
                        "exaggeration": 1.2,
                        "cfg_weight": 0.4,
                    },
                    "items": [{"id": "a", "text": "Im Frühjahr 1453."}],
                },
            },
        ).json()
        done = wait_job(client, job["id"])
        assert done["status"] == "done", done
        assert done["result"]["items"][0]["format"] == "wav"
        sent = server.requests[-1]
        assert sent["language"] == "de" and sent["exaggeration"] == 1.2
        assert sent["cfg_weight"] == 0.4


def test_long_sample_is_trimmed(tmp_path: Path) -> None:
    import io
    import shutil
    import subprocess
    import wave

    import pytest

    from storycut_engine.api.routes_tts import SAMPLE_SECONDS, trim_sample

    found = shutil.which("ffmpeg")
    if found is None:
        pytest.skip("ffmpeg is not installed")
    source = tmp_path / "long.mp3"
    subprocess.run(
        [found, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=d=90", str(source)],
        check=True,
    )
    data = trim_sample(Path(found), source)
    with wave.open(io.BytesIO(data)) as w:
        assert w.getnchannels() == 1
        assert abs(w.getnframes() / w.getframerate() - SAMPLE_SECONDS) < 0.5


async def test_chunk_size_and_parallel_requests_follow_the_settings() -> None:
    import asyncio

    from storycut_engine.providers.tts.chatterbox import CHUNK_CHARS, chunk_chars, parallel_requests

    assert chunk_chars({}) == CHUNK_CHARS == 400
    assert chunk_chars({"chunk_chars": "90"}) == 150
    assert chunk_chars({"chunk_chars": "9000"}) == 600
    assert chunk_chars({"chunk_chars": "x"}) == CHUNK_CHARS
    assert parallel_requests({}) == 1 and parallel_requests({"parallel": "5"}) == 2

    active = 0
    peak = 0
    sizes: list[int] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        if request.url.path == "/api/model-info":
            return httpx.Response(200, json={"loaded": True, "supports_multilingual": True})
        sizes.append(json.loads(request.content)["chunk_size"])
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.02)
        active -= 1
        return httpx.Response(200, content=make_wav(0.5, 24000))

    options = {"base_url": "", "chunk_chars": "500", "parallel": "1"}
    tts = ChatterboxProvider(
        httpx.AsyncClient(transport=httpx.MockTransport(handler)), lambda: options
    )
    await asyncio.gather(*(tts.synthesize("Hi.", "p:A.wav") for _ in range(4)))
    assert peak == 1 and sizes == [500] * 4
    options["parallel"] = "2"
    await asyncio.gather(*(tts.synthesize("Hi.", "p:A.wav") for _ in range(4)))
    assert peak == 2


async def test_health_warns_when_the_model_runs_on_the_cpu() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "loaded": True,
                "type": "multilingual",
                "device": "cpu",
                "supports_multilingual": True,
            },
        )

    tts = ChatterboxProvider(httpx.AsyncClient(transport=httpx.MockTransport(handler)), lambda: {})
    health = await tts.health()
    assert health.ok and health.warning == "cpu"
    assert (await provider(FakeChatterbox()).health()).warning == ""


async def test_other_gpu_servers_unload_their_models() -> None:
    from storycut_engine.models.gpu_servers import free_gpu_servers
    from storycut_engine.providers.settings import ChainEntry, ProviderSettings

    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(f"{request.method} {request.url.port}{request.url.path}")
        if request.url.path == "/api/ps":
            return httpx.Response(200, json={"models": [{"name": "qwen3:8b"}]})
        if request.url.port == 7860:
            raise httpx.ConnectError("not running")
        return httpx.Response(200, json={})

    settings = ProviderSettings(
        llm=[ChainEntry(id="ollama", enabled=True)],
        image=[ChainEntry(id="comfyui", enabled=True), ChainEntry(id="a1111", enabled=True)],
        video=[],
    )
    freed = await free_gpu_servers(
        httpx.AsyncClient(transport=httpx.MockTransport(handler)), settings
    )
    assert freed == ["ollama:qwen3:8b", "comfyui"]
    assert seen == [
        "GET 11434/api/ps",
        "POST 11434/api/generate",
        "POST 8188/free",
        "POST 7860/sdapi/v1/unload-checkpoint",
    ]
    # Disabled servers are not asked.
    seen.clear()
    off = ProviderSettings(llm=[ChainEntry(id="ollama", enabled=False)], image=[], video=[])
    assert (
        await free_gpu_servers(httpx.AsyncClient(transport=httpx.MockTransport(handler)), off) == []
    )
    assert seen == []


def test_speed_meter_measures_throughput_and_eta() -> None:
    from storycut_engine.pipeline import voice

    now = [100.0]
    meter = voice.SpeedMeter(clock=lambda: now[0])
    assert meter.rates("chatterbox") is None
    # Two fragments of 200 characters, 10 s of audio each, 20 s of work each.
    now[0] = 120.0
    meter.record("chatterbox", 200, 10.0, started=100.0)
    now[0] = 140.0
    meter.record("chatterbox", 200, 10.0, started=120.0)
    # A pause between voice-overs is not counted as work.
    now[0] = 1000.0
    meter.record("chatterbox", 200, 10.0, started=980.0)
    chars_s, audio_s = meter.rates("chatterbox") or (0, 0)
    assert chars_s == pytest.approx(10.0) and audio_s == pytest.approx(0.5)

    old = voice.SPEED
    voice.SPEED = meter
    try:
        assert voice.speed_message(3, 12, "chatterbox", 6000) == (
            "fragment 3/12 · 0.5x real time · ~10 min left"
        )
        assert voice.speed_message(1, 2, "edge", 100) == "fragment 1/2"
    finally:
        voice.SPEED = old
