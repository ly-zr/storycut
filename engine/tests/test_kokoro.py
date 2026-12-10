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
from storycut_engine.providers.tts import KokoroProvider
from storycut_engine.providers.tts.kokoro import display_name, voice_language

from .conftest import TOKEN
from .test_tts import make_wav

VOICES = ["af_heart", "am_michael", "bf_emma", "ef_dora", "em_alex", "jf_alpha", "zm_yunxi"]


class FakeKokoro:
    """Kokoro-FastAPI with its built-in voices."""

    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != "127.0.0.1":
            raise httpx.ConnectError("offline")
        assert request.url.port == 8880
        if request.url.path == "/v1/audio/voices":
            return httpx.Response(200, json={"voices": VOICES})
        if request.url.path == "/v1/audio/speech":
            self.requests.append(json.loads(request.content))
            return httpx.Response(200, content=make_wav(0.5), headers={"content-type": "audio/wav"})
        return httpx.Response(404)


def test_names() -> None:
    assert display_name("af_heart") == "Heart"
    assert display_name("af_bella+af_sky") == "af_bella+af_sky"
    assert voice_language("bm_george") == ("en", "en-GB", "b")
    assert voice_language("ef_dora") == ("es", "es-ES", "e")
    assert voice_language("jf_alpha") is None


async def test_voices_by_language_and_synthesis() -> None:
    server = FakeKokoro()
    async with httpx.AsyncClient(transport=httpx.MockTransport(server)) as http:
        provider = KokoroProvider(http, lambda: {"base_url": ""})
        english = await provider.voices("en")
        assert [v.id for v in english] == ["af_heart", "am_michael", "bf_emma"]
        assert english[1].gender == "male" and english[2].locale == "en-GB"
        assert [v.id for v in await provider.voices("es")] == ["ef_dora", "em_alex"]
        # Russian and German: no voices, the voice step uses another provider.
        assert await provider.voices("ru") == [] and await provider.voices("de") == []
        audio = await provider.synthesize("Hola.", "ef_dora", speed=1.2, language="es")
        assert audio.ext == "wav" and audio.duration_us == 500_000
        assert server.requests[-1]["lang_code"] == "e" and server.requests[-1]["speed"] == 1.2
        with pytest.raises(ProviderError) as wrong:
            await provider.synthesize("Привет.", "af_heart", language="ru")
        assert wrong.value.kind == "bad_request"
        health = await provider.health({"base_url": ""})
        assert health.ok and health.models[:2] == ["af_heart", "am_michael"]
        off = KokoroProvider(http, lambda: None)
        assert await off.voices("en") == []


async def test_unreachable_server() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    async with httpx.AsyncClient(transport=httpx.MockTransport(down)) as http:
        provider = KokoroProvider(http, lambda: {"base_url": ""})
        with pytest.raises(ProviderError) as error:
            await provider.voices("en")
        assert error.value.kind == "unavailable" and "Kokoro-FastAPI" in error.value.message


def test_kokoro_in_settings_and_catalog(tmp_path: Path) -> None:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "d", log_dir=tmp_path / "l")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(FakeKokoro())
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        state = client.get("/api/providers").json()
        entry = next(e for e in state["settings"]["tts"] if e["id"] == "kokoro")
        assert entry["enabled"] is False  # a separate install: off until the user turns it on
        state["settings"]["tts"] = [
            {**e, "enabled": True} if e["id"] == "kokoro" else e for e in state["settings"]["tts"]
        ]
        client.put("/api/providers/settings", json=state["settings"]).raise_for_status()
        catalog = client.get("/api/tts/voices", params={"language": "en"}).json()
        assert any(v["provider"] == "kokoro" for v in catalog["voices"])
        info = next(p for p in catalog["providers"] if p["id"] == "kokoro")
        assert info["languages"] == ["en", "es"]
        assert client.post("/api/providers/kokoro/test").json()["ok"]
