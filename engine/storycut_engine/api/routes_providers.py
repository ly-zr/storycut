"""AI provider settings: chain order, models, API keys (write-only) and connection tests."""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..providers.base import HealthStatus, ProviderError, ProviderInfo
from ..providers.image import secret_name
from ..providers.limits import LIMITS
from ..providers.llm.base import LAST_QUOTA
from ..providers.llm.base import probe as probe_llm
from ..providers.llm.chain import worker_url
from ..providers.llm.openai_compat import openrouter_credits
from ..providers.settings import ProviderSettings
from ..providers.tts import ChatterboxProvider, KokoroProvider
from .app_deps import Ctx
from .context import EngineContext

log = logging.getLogger(__name__)
router = APIRouter(tags=["providers"])


class ProviderStatus(ProviderInfo):
    has_key: bool


class ProvidersState(BaseModel):
    settings: ProviderSettings
    providers: list[ProviderStatus]
    keys_persistent: bool


class SetKey(BaseModel):
    key: str | None = None


def _infos(ctx: EngineContext) -> dict[str, ProviderInfo]:
    """Providers with settings in the AI providers screen: text, media, music, images, videos,
    voices and rankers."""
    infos = {pid: p.info for pid, p in ctx.llm.providers.items()}
    infos.update({pid: p.info for pid, p in ctx.media.providers.items()})
    infos.update({pid: p.info for pid, p in ctx.music.providers.items()})
    infos.update({pid: p.info for pid, p in ctx.images.providers.items()})
    infos.update({pid: p.info for pid, p in ctx.videos.providers.items()})
    infos.update({pid: p.info for pid, p in ctx.rankers.providers.items()})
    infos.update({pid: ctx.tts[pid].info for pid in ctx.tts_servers()})
    return infos


def _secret(ctx: EngineContext, provider_id: str) -> str:
    info = _infos(ctx).get(provider_id)
    return secret_name(info) if info is not None else f"{provider_id}.api_key"


def _key_for(ctx: EngineContext, provider_id: str) -> str | None:
    return ctx.secrets.get(_secret(ctx, provider_id))


def _state(ctx: EngineContext) -> ProvidersState:
    return ProvidersState(
        settings=ctx.provider_settings(),
        providers=[
            ProviderStatus(**info.model_dump(), has_key=bool(_key_for(ctx, pid)))
            for pid, info in _infos(ctx).items()
        ],
        keys_persistent=ctx.secrets.persistent,
    )


@router.get("/providers")
async def get_providers(ctx: Ctx) -> ProvidersState:
    return _state(ctx)


@router.put("/providers/settings")
async def save_settings(body: ProviderSettings, ctx: Ctx) -> ProvidersState:
    ctx.save_provider_settings(body)
    await ctx.sync_local_servers()
    return _state(ctx)


@router.put("/providers/{provider_id}/key")
async def set_key(provider_id: str, body: SetKey, ctx: Ctx) -> ProvidersState:
    if provider_id not in _infos(ctx):
        raise HTTPException(404, "no such provider")
    key = (body.key or "").strip() or None
    ctx.secrets.set(_secret(ctx, provider_id), key)
    return _state(ctx)


@router.post("/providers/{provider_id}/test")
async def test_provider(provider_id: str, ctx: Ctx) -> HealthStatus:
    try:
        status = await _test(provider_id, ctx)
    except HTTPException:
        raise
    except Exception as exc:  # an unexpected answer must show as a message, not a failed fetch
        log.exception("provider test %s failed", provider_id)
        status = HealthStatus(ok=False, message=f"bad_response: {type(exc).__name__}: {exc}")
    server = ctx.local_servers.get(provider_id)
    if not status.ok and server is not None and server.exited:
        status = HealthStatus(
            ok=False,
            message=f"StoryCut started {server.script}, but the server stopped; see its log"
            f" {server.log_path}. {status.message}",
        )
    elif not status.ok and server is not None and server.running:
        status = HealthStatus(
            ok=False,
            message=f"starting: StoryCut started {server.script}; the server is still loading"
            f" (the first start downloads the models and takes a few minutes). {status.message}",
        )
    return status


async def _test(provider_id: str, ctx: EngineContext) -> HealthStatus:
    source = ctx.media.providers.get(provider_id)
    if source is not None:
        try:
            return await source.health(key=_key_for(ctx, provider_id))
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    generator = ctx.music.providers.get(provider_id)
    if generator is not None:
        try:
            return await generator.health(ctx.music.options(provider_id))
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    painter = ctx.images.providers.get(provider_id)
    if painter is not None:
        try:
            return await painter.health(ctx.images.options(provider_id))
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    animator = ctx.videos.providers.get(provider_id)
    if animator is not None:
        try:
            return await animator.health(ctx.videos.options(provider_id))
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    ranker = ctx.rankers.providers.get(provider_id)
    if ranker is not None:
        try:
            return await ranker.health()
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    voice = ctx.tts.get(provider_id) if provider_id in ctx.tts_servers() else None
    if isinstance(voice, ChatterboxProvider | KokoroProvider):
        entry = next((e for e in ctx.provider_settings().tts if e.id == provider_id), None)
        try:
            return await voice.health({"base_url": entry.base_url} if entry else {})
        except ProviderError as exc:
            return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    if voice is not None:
        return await voice.health()
    provider = ctx.llm.providers.get(provider_id)
    if provider is None:
        raise HTTPException(404, "no such provider")
    entry = next((e for e in ctx.provider_settings().llm if e.id == provider_id), None)
    options: dict[str, str] = {"model": entry.model, "base_url": entry.base_url} if entry else {}
    if provider_id == "workers_ai" and not options.get("base_url"):
        options["base_url"] = worker_url(ctx.provider_settings())
    key = ctx.llm.key_for(provider_id)
    try:
        status = await provider.health(key=key, options=options)  # type: ignore[arg-type]
    except ProviderError as exc:
        return HealthStatus(ok=False, message=f"{exc.kind}: {exc.message}")
    status = await probe_llm(provider, key, options, status)  # type: ignore[arg-type]
    quota = dict(LAST_QUOTA.get(provider_id, {}))
    if provider_id == "openrouter" and key:
        quota.update(await openrouter_credits(ctx.http, key))
    return status.model_copy(update={"quota": quota}) if quota else status


class Preflight(BaseModel):
    kind: Literal["llm", "image", "tts"]
    provider: str | None = None


class PreflightResult(BaseModel):
    ok: bool
    # The provider that will do the work, when one answered.
    worker: str = ""
    # Providers that cannot work now, with the reason: shown before a long job starts.
    problems: list[str] = []
    # Codes of HealthStatus.warning: the provider works, but the user should know ("cpu").
    warnings: list[str] = []


@router.post("/providers/preflight")
async def preflight(body: Preflight, ctx: Ctx) -> PreflightResult:
    """Checks the providers of a long job (script, voice-over, pictures) before it starts,
    so a missing key or a used-up limit shows now, not halfway through (ADR 0092)."""
    settings = ctx.provider_settings()
    if body.kind == "tts":
        if not body.provider or body.provider not in ctx.tts_servers():
            return PreflightResult(ok=True, worker=body.provider or "")
        status = await test_provider(body.provider, ctx)
        problems = [] if status.ok else [f"{body.provider}: {status.message}"]
        warnings = [status.warning] if status.ok and status.warning else []
        return PreflightResult(
            ok=status.ok, worker=body.provider, problems=problems, warnings=warnings
        )
    if body.kind == "image":
        ids = [body.provider] if body.provider else [e.id for e in settings.image if e.enabled]
    else:
        ids = [e.id for e in settings.llm if e.enabled]
    problems: list[str] = []
    for provider_id in ids:
        if (remembered := LIMITS.blocked(provider_id)) is not None:
            problems.append(f"{provider_id}: {remembered.kind}: {remembered.message}")
            continue
        try:
            status = await test_provider(provider_id, ctx)
        except HTTPException:
            continue
        if status.ok:
            return PreflightResult(ok=True, worker=provider_id, problems=problems)
        problems.append(f"{provider_id}: {status.message}")
    if not ids:
        problems.append("no provider is enabled — open Settings → AI providers")
    return PreflightResult(ok=False, problems=problems)
