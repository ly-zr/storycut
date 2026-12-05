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
