from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from .. import diagnostics
from ..system import system_info
from .app_deps import Ctx

router = APIRouter(tags=["system"])


@router.get("/system")
async def get_system(ctx: Ctx) -> dict[str, Any]:
    info = await asyncio.to_thread(system_info, ctx.settings.ffmpeg_dir)
    info["models"] = ctx.models.status()
    info["data_dir"] = str(ctx.settings.data_dir)
    return info


class ReportRequest(BaseModel):
    project_path: str | None = None
    app_log_dir: str | None = None


@router.post("/diagnostics/report")
async def make_report(body: ReportRequest, ctx: Ctx) -> dict[str, str]:
    info = await asyncio.to_thread(system_info, ctx.settings.ffmpeg_dir)
    log_dirs = [ctx.settings.log_dir]
    if body.app_log_dir:
        log_dirs.append(Path(body.app_log_dir))
    jobs = [j.model_dump(mode="json", exclude={"params", "result"}) for j in ctx.jobs.list(100)]
    path = await asyncio.to_thread(
        diagnostics.build_report,
        ctx.settings.data_dir / "reports",
        log_dirs,
        info,
        [ctx.settings.token],
        Path(body.project_path) if body.project_path else None,
        {"recent_jobs": jobs, "models": ctx.models.status()},
    )
    return {"path": str(path)}


# -- the sound effects pack (ADR 0091) ---------------------------------------------------------
@router.get("/sfxpack")
async def sfxpack_status(ctx: Ctx) -> dict[str, Any]:
    """Installed categories and, when GitHub answers, the categories of the published pack."""
    from ..providers.base import ProviderError
    from ..sfxpack import categories

    out: dict[str, Any] = {
        "categories": [{"id": c, "kinds": kinds} for c, kinds in categories().items()],
        "installed": ctx.sfxpack.installed(),
        "manifest": None,
        "error": None,
    }
    try:
        out["manifest"] = (await ctx.sfxpack.manifest(ctx.http)).model_dump()
    except ProviderError as exc:
        out["error"] = f"{exc.kind}: {exc.message}"
    return out


@router.delete("/sfxpack/{category}")
async def sfxpack_remove(category: str, ctx: Ctx) -> dict[str, Any]:
    from fastapi import HTTPException

    try:
        ctx.sfxpack.remove(category)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"installed": ctx.sfxpack.installed()}


# -- IP-Adapter in the user's ComfyUI (ADR 0127) ------------------------------------------------
@router.get("/comfyui/ipadapter")
async def comfyui_ipadapter_status(ctx: Ctx) -> dict[str, Any]:
    from ..comfy_addons import comfy_root, status

    folder = await asyncio.to_thread(ctx.comfyui_folder)
    return status(comfy_root(folder) if folder else None)
