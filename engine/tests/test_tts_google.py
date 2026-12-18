import base64
import io
import wave

import httpx
import pytest

from storycut_engine.providers.base import ProviderError
from storycut_engine.providers.tts.google_cloud import (
    GoogleCloudTtsProvider,
    display_name,
    wav_frames,
)


def _wav(frames: int) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(24_000)
        wav.writeframes(b"\x00\x00" * frames)
    return out.getvalue()


VOICES = {
    "voices": [
        {"name": "ru-RU-Standard-A", "languageCodes": ["ru-RU"], "ssmlGender": "FEMALE"},
        {"name": "ru-RU-Chirp3-HD-Charon", "languageCodes": ["ru-RU"], "ssmlGender": "MALE"},
        {"name": "ru-RU-Wavenet-D", "languageCodes": ["ru-RU"], "ssmlGender": "MALE"},
    ]
}


def test_display_name() -> None:
    assert display_name("en-US-Chirp3-HD-Charon", "en-US") == "Charon · Chirp 3 HD"
    assert display_name("de-DE-Wavenet-B", "de-DE") == "B · Wavenet"


def test_wav_frames_strips_header() -> None:
    frames, rate = wav_frames(_wav(100))
    assert len(frames) == 200 and rate == 24_000


async def test_voices_and_synthesize() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path.endswith("/voices"):
            return httpx.Response(200, json=VOICES)
        audio = base64.b64encode(_wav(12_000)).decode()
        return httpx.Response(200, json={"audioContent": audio})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        provider = GoogleCloudTtsProvider(http, lambda: "k")
        voices = await provider.voices("ru")
        assert voices[0].id == "ru-RU-Chirp3-HD-Charon"
        assert voices[0].gender == "male"
        text = "Первое предложение. " * 150  # two requests
        audio = await provider.synthesize(text, "ru-RU-Chirp3-HD-Charon", speed=1.1)
    assert audio.data[:4] == b"RIFF"
    synth = [r for r in seen if r.url.path.endswith("text:synthesize")]
    assert len(synth) == 2
    assert audio.duration_us == 1_000_000
    assert synth[0].headers["x-goog-api-key"] == "k"
    assert b'"speakingRate":1.1' in synth[0].content.replace(b" ", b"")


async def test_no_key() -> None:
    async with httpx.AsyncClient() as http:
        provider = GoogleCloudTtsProvider(http, lambda: None)
        assert await provider.voices("en") == []
        with pytest.raises(ProviderError) as error:
            await provider.synthesize("text", "en-US-Standard-A")
        assert error.value.kind == "no_key"
        assert not (await provider.health()).ok
