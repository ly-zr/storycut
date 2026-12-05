from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..jobs import Job
from ..jobs.queue import UnknownJobKindError
from .app_deps import Ctx

router = APIRouter(tags=["jobs"])


class SubmitJob(BaseModel):
    kind: str
    params: dict[str, Any] = Field(default_factory=dict)
    project_id: str | None = None
    depends_on: list[str] = Field(default_factory=list)


@router.get("/jobs")
async def list_jobs(ctx: Ctx, limit: int = 200) -> list[Job]:
    return ctx.jobs.list(limit=min(max(limit, 1), 1000))


@router.get("/jobs/kinds")
async def job_kinds(ctx: Ctx) -> list[str]:
    return ctx.jobs.kinds


@router.post("/jobs")
async def submit_job(body: SubmitJob, ctx: Ctx) -> Job:
    try:
        return await ctx.jobs.submit(body.kind, body.params, body.project_id, body.depends_on)
    except UnknownJobKindError as exc:
        raise HTTPException(400, f"unknown job kind: {exc}") from exc


@router.get("/jobs/{job_id}")
async def get_job(job_id: str, ctx: Ctx) -> Job:
    job = ctx.jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    return job


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: str, ctx: Ctx) -> Job:
    job = await ctx.jobs.cancel(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    return job
