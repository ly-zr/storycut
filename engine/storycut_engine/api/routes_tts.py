"""Voices for step 5: the catalog by language and short previews."""

from __future__ import annotations

import asyncio
import subprocess
import tempfile
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from ..ffmpeg import find_tool
from ..proc import NO_WINDOW
from ..providers.base import ProviderError, ProviderInfo
from ..providers.tts import TTS_LANGUAGES, ChatterboxProvider, TtsVoice, VoiceStyle
from ..providers.tts.chatterbox import MAX_SAMPLE_BYTES, SAMPLE_EXTENSIONS
from .app_deps import Ctx

# Chatterbox refuses samples over 30 s; a longer recording is cut to this many seconds of speech.
SAMPLE_SECONDS = 25

router = APIRouter(prefix="/tts", tags=["tts"])


class VoiceCatalog(BaseModel):
    providers: list[ProviderInfo]
    voices: list[TtsVoice]
    # Providers whose voice list could not be loaded (e.g. Edge TTS offline).
    errors: dict[str, str] = Field(default_factory=dict)


class PreviewRequest(BaseModel):
    provider: str
    voice: str = Field(min_length=1)
    speed: float = Field(1.0, ge=0.5, le=2.0)
    text: str = Field(min_length=1, max_length=500)
    language: str | None = None
    exaggeration: float | None = Field(None, ge=0.25, le=2.0)
    cfg_weight: float | None = Field(None, ge=0.2, le=1.0)


class CloneRequest(BaseModel):
    # A local audio file the user picked: 10-30 s of clear speech, their own voice or one
    # they have the right to use (docs/audio.md).
    path: str = Field(min_length=1)
    name: str = Field("", max_length=60)


@router.get("/voices")
async def voices(language: str, ctx: Ctx) -> VoiceCatalog:
    if language not in TTS_LANGUAGES:
        raise HTTPException(400, f"unsupported language: {language}")
    result = VoiceCatalog(providers=[p.info for p in ctx.tts.values()], voices=[])
    for pid, provider in ctx.tts.items():
        try:
            result.voices += await provider.voices(language)
        except ProviderError as exc:
            result.errors[pid] = f"{exc.kind}: {exc.message}"
    ctx.voice_genders.apply(result.voices)
    return result


class SetGender(BaseModel):
    provider: str = Field(min_length=1)
    voice: str = Field(min_length=1)
    gender: Literal["male", "female"] | None = None


@router.put("/voices/gender")
async def set_gender(body: SetGender, ctx: Ctx) -> dict[str, bool]:
    """The user's own gender for a voice (cloned, multi-speaker, or a correction)."""
    ctx.voice_genders.set(body.provider, body.voice, body.gender)
    return {"ok": True}


@router.post("/preview")
async def preview(body: PreviewRequest, ctx: Ctx) -> Response:
    provider = ctx.tts.get(body.provider)
    if provider is None:
        raise HTTPException(404, "no such voice provider")
    if provider.needs_download(body.voice):
        raise HTTPException(409, "voice is not downloaded")
    style = None
    if body.exaggeration is not None or body.cfg_weight is not None:
        style = VoiceStyle(
            exaggeration=0.5 if body.exaggeration is None else body.exaggeration,
            cfg_weight=0.5 if body.cfg_weight is None else body.cfg_weight,
        )
    try:
        audio = await provider.synthesize(
            body.text, body.voice, speed=body.speed, language=body.language, style=style
        )
    except ProviderError as exc:
        raise HTTPException(502, f"{exc.provider}: {exc.kind}: {exc.message}") from exc
    return Response(audio.data, media_type=audio.media_type)


@router.post("/chatterbox/clone")
async def clone_voice(body: CloneRequest, ctx: Ctx) -> TtsVoice:
    """Uploads a voice sample to the Chatterbox server; the new voice can be chosen at once."""
    provider = ctx.tts.get("chatterbox")
    if not isinstance(provider, ChatterboxProvider):
        raise HTTPException(404, "Chatterbox is not available")
    path = Path(body.path).expanduser()
    if path.suffix.lower() not in SAMPLE_EXTENSIONS:
        raise HTTPException(400, "the sample must be a .wav or .mp3 file")
    ffmpeg = find_tool("ffmpeg", ctx.settings.ffmpeg_dir)
    try:
        if ffmpeg is not None:
            # Any length works: the sample is cut to its first seconds of speech.
            data = await asyncio.to_thread(trim_sample, ffmpeg, path)
            suffix = ".wav"
        else:
            if path.stat().st_size > MAX_SAMPLE_BYTES:
                raise HTTPException(400, "the sample must be up to 25 MB")
            data = path.read_bytes()
            suffix = path.suffix.lower()
    except OSError as exc:
        raise HTTPException(400, f"cannot read the sample: {exc}") from exc
    name = f"{body.name.strip() or path.stem}{suffix}"
    try:
        return await provider.upload_sample(name, data)
    except ProviderError as exc:
        raise HTTPException(502, f"{exc.provider}: {exc.kind}: {exc.message}") from exc


SAMPLE_CLEANUP = ",".join(
    [
        "highpass=f=80",  # hum and rumble
        "lowpass=f=11000",  # hiss above the voice
        "afftdn=nr=18:nf=-35:tn=1",  # steady background noise, tracked over time
        "silenceremove=start_periods=1:start_threshold=-45dB",
        "loudnorm=I=-20:TP=-2:LRA=11",
    ]
)


def trim_sample(ffmpeg: Path, source: Path) -> bytes:
    """The first SAMPLE_SECONDS of speech of a recording as mono 24 kHz WAV.

    Leading silence is dropped so a pause at the start does not eat the sample.
    Chatterbox clones everything it hears, room noise and hiss included, so the
    sample is cleaned first: rumble and hiss are cut by band filters, the steady
    background is removed by an adaptive FFT denoiser, and the level is evened out.
    """
    if not source.is_file():
        raise OSError(f"no such file: {source}")
    with tempfile.TemporaryDirectory() as folder:
        out = Path(folder) / "sample.wav"
        command = [
            str(ffmpeg), "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
            "-vn", "-af", SAMPLE_CLEANUP,
            "-t", str(SAMPLE_SECONDS), "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", str(out),
        ]  # fmt: skip
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=120, creationflags=NO_WINDOW
        )
        if result.returncode != 0 or not out.is_file() or out.stat().st_size <= 44:
            raise OSError(f"ffmpeg could not read the recording: {result.stderr.strip()[-300:]}")
        return out.read_bytes()
