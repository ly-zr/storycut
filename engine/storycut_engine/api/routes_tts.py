"""Voices for step 5: the catalog by language and short previews."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from ..providers.base import ProviderError, ProviderInfo
from ..providers.tts import TTS_LANGUAGES, ChatterboxProvider, TtsVoice, VoiceStyle
from ..providers.tts.chatterbox import MAX_SAMPLE_BYTES, SAMPLE_EXTENSIONS
from .app_deps import Ctx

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
    try:
        if path.stat().st_size > MAX_SAMPLE_BYTES:
            raise HTTPException(400, "the sample must be up to 25 MB")
        data = path.read_bytes()
    except OSError as exc:
        raise HTTPException(400, f"cannot read the sample: {exc}") from exc
    name = f"{body.name.strip() or path.stem}{path.suffix.lower()}"
    try:
        return await provider.upload_sample(name, data)
    except ProviderError as exc:
        raise HTTPException(502, f"{exc.provider}: {exc.kind}: {exc.message}") from exc
