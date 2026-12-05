"""Voices for step 5: the catalog by language and short previews."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from ..providers.base import ProviderError, ProviderInfo
from ..providers.tts import TTS_LANGUAGES, TtsVoice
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
    return result


@router.post("/preview")
async def preview(body: PreviewRequest, ctx: Ctx) -> Response:
    provider = ctx.tts.get(body.provider)
    if provider is None:
        raise HTTPException(404, "no such voice provider")
    if provider.needs_download(body.voice):
        raise HTTPException(409, "voice is not downloaded")
    try:
        audio = await provider.synthesize(body.text, body.voice, speed=body.speed)
    except ProviderError as exc:
        raise HTTPException(502, f"{exc.provider}: {exc.kind}: {exc.message}") from exc
    return Response(audio.data, media_type=audio.media_type)
