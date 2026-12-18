import base64

import httpx
import pytest

from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.tts.gemini import GeminiTtsProvider, pace_prompt, split_text


def _answer(pcm: bytes) -> dict:
    data = base64.b64encode(pcm).decode()
    part = {"inlineData": {"mimeType": "audio/L16;codec=pcm;rate=24000", "data": data}}
    return {"candidates": [{"content": {"parts": [part]}}]}


def test_split_text_keeps_sentences_under_limit() -> None:
    text = "One two three. " * 50
    pieces = split_text(text, limit=100)
    assert all(len(p) <= 100 for p in pieces)
    assert " ".join(pieces).split() == text.split()


def test_pace_prompt_mentions_speed() -> None:
    assert "faster" in pace_prompt("x", 1.1)
    assert "slowly" in pace_prompt("x", 0.8)


async def test_synthesize_wraps_pcm_into_wav() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=_answer(b"\x00\x00" * 24_000))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        provider = GeminiTtsProvider(http, lambda: "k")
        audio = await provider.synthesize("Привет, мир.", "Kore", speed=1.0)
    assert audio.ext == "wav"
    assert audio.data[:4] == b"RIFF"
    assert audio.duration_us == 1_000_000
    assert seen[0].headers["x-goog-api-key"] == "k"
    assert len(await provider.voices("ru")) == 30


async def test_no_key() -> None:
    async with httpx.AsyncClient() as http:
        provider = GeminiTtsProvider(http, lambda: None)
        with pytest.raises(ProviderError) as error:
            await provider.synthesize("text", "Kore")
    assert error.value.kind == "no_key"
