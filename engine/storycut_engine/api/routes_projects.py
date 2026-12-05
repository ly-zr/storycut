from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from ..project import Project, ProjectStoreError, ProjectTooNewError
from ..project.schema import Language
from ..project.store import PROJECT_FILE, project_dir
from .app_deps import Ctx

router = APIRouter(prefix="/projects", tags=["projects"])


class CreateProject(BaseModel):
    directory: str
    title: str
    language: Language = "ru"


class OpenProject(BaseModel):
    path: str


class SaveProject(BaseModel):
    directory: str
    project: Project
    snapshot: bool = False


class ProjectResponse(BaseModel):
    directory: str
    project: Project


class RestoreSnapshot(BaseModel):
    directory: str
    name: str


class ForgetRecent(BaseModel):
    path: str


def _fail(exc: Exception) -> HTTPException:
    return HTTPException(400, str(exc))


@router.post("/create")
async def create_project(body: CreateProject, ctx: Ctx) -> ProjectResponse:
    directory = Path(body.directory).expanduser().resolve()
    try:
        project = await asyncio.to_thread(ctx.projects.create, directory, body.title, body.language)
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc
    return ProjectResponse(directory=str(directory), project=project)


@router.post("/open")
async def open_project(body: OpenProject, ctx: Ctx) -> ProjectResponse:
    try:
        directory, project = await asyncio.to_thread(ctx.projects.load, Path(body.path))
    except (ProjectStoreError, ProjectTooNewError, OSError) as exc:
        raise _fail(exc) from exc
    return ProjectResponse(directory=str(directory), project=project)


@router.put("/save")
async def save_project(body: SaveProject, ctx: Ctx) -> dict[str, Any]:
    try:
        project = await asyncio.to_thread(
            ctx.projects.save, Path(body.directory), body.project, body.snapshot
        )
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc
    return {"updated_at": project.updated_at}


@router.get("/recent")
async def recent_projects(ctx: Ctx) -> list[dict[str, Any]]:
    return await asyncio.to_thread(ctx.projects.recent)


@router.post("/recent/forget")
async def forget_recent(body: ForgetRecent, ctx: Ctx) -> dict[str, bool]:
    await asyncio.to_thread(ctx.projects.forget_recent, body.path)
    return {"ok": True}


@router.get("/media")
async def project_media(directory: str, path: str, ctx: Ctx) -> FileResponse:
    """A media file of the project (voice fragments, images...) for playback in the interface."""
    folder = project_dir(Path(directory).expanduser().resolve())
    target = (folder / path).resolve()
    if not target.is_relative_to(folder) or not (folder / PROJECT_FILE).is_file():
        raise HTTPException(403, "path is outside the project")
    if not target.is_file():
        raise HTTPException(404, "no such file")
    return FileResponse(target)


@router.get("/snapshots")
async def list_snapshots(directory: str, ctx: Ctx) -> list[dict[str, Any]]:
    return await asyncio.to_thread(ctx.projects.list_snapshots, Path(directory))


@router.post("/snapshots/restore")
async def restore_snapshot(body: RestoreSnapshot, ctx: Ctx) -> ProjectResponse:
    try:
        project = await asyncio.to_thread(
            ctx.projects.restore_snapshot, Path(body.directory), body.name
        )
    except (ProjectStoreError, OSError, ValueError) as exc:
        raise _fail(exc) from exc
    return ProjectResponse(directory=body.directory, project=project)
