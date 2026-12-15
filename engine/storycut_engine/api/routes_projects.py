from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, ValidationError

from ..pipeline.library import ImportFailed, save_pasted
from ..project import Project, ProjectStoreError, ProjectTooNewError
from ..project.history import SnapshotRequest
from ..project.schema import Language
from ..project.store import PROJECT_FILE, project_dir
from ..render import graphics, preview_media, sounds
from ..render.export import RENDERS_DIR
from ..render.filters import LutError, parse_cube
from .app_deps import Ctx

router = APIRouter(prefix="/projects", tags=["projects"])

LUT_DIR = "luts"
MAX_LUT_TEXT = 20_000_000  # a 65³ .cube is about 7 MB


class CreateProject(BaseModel):
    directory: str
    title: str
    language: Language = "ru"


class AddLut(BaseModel):
    directory: str
    name: str
    text: str = Field(max_length=MAX_LUT_TEXT)


class OpenProject(BaseModel):
    path: str


class SaveProject(BaseModel):
    directory: str
    project: Project
    # true is the request of older interfaces: a snapshot saved by the user.
    snapshot: SnapshotRequest | bool | None = None

    def snapshot_request(self) -> SnapshotRequest | None:
        if isinstance(self.snapshot, SnapshotRequest):
            return self.snapshot
        return SnapshotRequest(kind="manual") if self.snapshot else None


class ProjectResponse(BaseModel):
    directory: str
    project: Project


class SnapshotRef(BaseModel):
    directory: str
    name: str


class LabelSnapshot(SnapshotRef):
    label: str = Field("", max_length=1000)


class ForgetRecent(BaseModel):
    path: str


class GraphicsKeys(BaseModel):
    directory: str
    keys: list[str] = Field(max_length=5000)


class CommitGraphics(BaseModel):
    directory: str
    key: str
    manifest: graphics.GraphicsManifest


def _fail(exc: Exception) -> HTTPException:
    return HTTPException(400, str(exc))


# A project of an hour is a JSON of several megabytes: reading, checking and writing it takes
# hundreds of milliseconds, which must not stop the event loop (job progress, other requests).
# So these routes parse and serialize the project in a worker thread.


async def _project_response(directory: str, project: Project) -> Response:
    text = await asyncio.to_thread(
        lambda: ProjectResponse(directory=directory, project=project).model_dump_json()
    )
    return Response(text, media_type="application/json")


@router.post("/create", response_model=ProjectResponse)
async def create_project(body: CreateProject, ctx: Ctx) -> Response:
    directory = Path(body.directory).expanduser().resolve()
    try:
        project = await asyncio.to_thread(ctx.projects.create, directory, body.title, body.language)
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc
    return await _project_response(str(directory), project)


@router.post("/open", response_model=ProjectResponse)
async def open_project(body: OpenProject, ctx: Ctx) -> Response:
    try:
        directory, project = await asyncio.to_thread(ctx.projects.load, Path(body.path))
    except (ProjectStoreError, ProjectTooNewError, OSError) as exc:
        raise _fail(exc) from exc
    return await _project_response(str(directory), project)


@router.put("/save")
async def save_project(request: Request, ctx: Ctx) -> dict[str, Any]:
    """Saves a project: the body is a SaveProject."""
    raw = await request.body()

    def run() -> Project:
        body = SaveProject.model_validate_json(raw)
        return ctx.projects.save(Path(body.directory), body.project, body.snapshot_request())

    try:
        project = await asyncio.to_thread(run)
    except ValidationError as exc:
        errors = [{**e, "loc": ("body", *e["loc"])} for e in exc.errors(include_url=False)]
        raise RequestValidationError(errors) from exc
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc
    return {"updated_at": project.updated_at}


@router.get("/recent")
async def recent_projects(ctx: Ctx) -> list[dict[str, Any]]:
    return await asyncio.to_thread(ctx.projects.recent)


@router.post("/delete")
async def delete_project(body: ForgetRecent, ctx: Ctx) -> dict[str, bool]:
    try:
        await asyncio.to_thread(ctx.projects.delete_project, body.path)
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc
    return {"ok": True}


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


def lut_file_name(name: str, taken: set[str]) -> str:
    """A safe, free file name for a LUT: the original stem, then -2, -3..."""
    stem = Path(name).stem
    stem = (
        "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in stem).strip("_")[:60] or "lut"
    )
    candidate = f"{stem}.cube"
    index = 2
    while candidate.lower() in taken:
        candidate = f"{stem}-{index}.cube"
        index += 1
    return candidate


def _add_lut(directory: str, name: str, text: str) -> str:
    folder = project_dir(Path(directory).expanduser().resolve())
    if not (folder / PROJECT_FILE).is_file():
        raise HTTPException(404, "no project in this folder")
    try:
        parse_cube(text)
    except LutError as exc:
        raise HTTPException(422, f"not a usable LUT: {exc}") from exc
    target_dir = folder / LUT_DIR
    target_dir.mkdir(exist_ok=True)
    file_name = lut_file_name(name, {p.name.lower() for p in target_dir.iterdir()})
    (target_dir / file_name).write_text(text, encoding="utf-8")
    return f"{LUT_DIR}/{file_name}"


@router.post("/lut")
async def add_lut(body: AddLut, ctx: Ctx) -> dict[str, str]:
    """Adds a .cube LUT to the project's luts/ folder, after checking it parses."""
    path = await asyncio.to_thread(_add_lut, body.directory, body.name, body.text)
    return {"path": path}


def _media_file(directory: str, path: str) -> tuple[Path, Path]:
    try:
        return preview_media.project_file(directory, path)
    except PermissionError as exc:
        raise HTTPException(403, "path is outside the project") from exc
    except ValueError as exc:
        raise HTTPException(403, str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(404, "no such file") from exc


@router.get("/thumbnail")
async def media_thumbnail(
    directory: str, path: str, ctx: Ctx, kind: str = "image", at_us: int = 0, height: int = 72
) -> FileResponse:
    """A small cached frame of a picture or video for the timeline (JPEG)."""
    if kind not in ("image", "video"):
        raise HTTPException(400, "kind must be image or video")
    folder, source = _media_file(directory, path)
    try:
        out = await asyncio.to_thread(preview_media.thumbnail, folder, source, kind, at_us, height)
    except preview_media.MediaError as exc:
        raise HTTPException(422, str(exc)) from exc
    return FileResponse(out, media_type="image/jpeg")


@router.get("/waveform")
async def media_waveform(directory: str, path: str, ctx: Ctx) -> dict[str, Any]:
    """Cached peaks of an audio file: {rate: peaks per second, peaks: base64 bytes 0..255}."""
    folder, source = _media_file(directory, path)
    try:
        return await asyncio.to_thread(preview_media.waveform, folder, source)
    except preview_media.MediaError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/snapshots")
async def list_snapshots(directory: str, ctx: Ctx) -> list[dict[str, Any]]:
    return await asyncio.to_thread(ctx.projects.list_snapshots, Path(directory))


@router.post("/snapshots/restore", response_model=ProjectResponse)
async def restore_snapshot(body: SnapshotRef, ctx: Ctx) -> Response:
    try:
        project = await asyncio.to_thread(
            ctx.projects.restore_snapshot, Path(body.directory), body.name
        )
    except (ProjectStoreError, OSError, ValueError) as exc:
        raise _fail(exc) from exc
    return await _project_response(body.directory, project)


@router.get("/snapshots/project")
async def snapshot_project(directory: str, name: str, ctx: Ctx) -> Project:
    try:
        return await asyncio.to_thread(ctx.projects.read_snapshot, Path(directory), name)
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc


@router.post("/snapshots/label")
async def label_snapshot(body: LabelSnapshot, ctx: Ctx) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(
            ctx.projects.label_snapshot, Path(body.directory), body.name, body.label
        )
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc


@router.post("/snapshots/delete")
async def delete_snapshot(body: SnapshotRef, ctx: Ctx) -> dict[str, bool]:
    try:
        await asyncio.to_thread(ctx.projects.delete_snapshot, Path(body.directory), body.name)
    except (ProjectStoreError, OSError) as exc:
        raise _fail(exc) from exc
    return {"ok": True}


# -- graphics frames for the render (ADR 0018) ---------------------------------------------------


def _project_folder(directory: str) -> Path:
    folder = project_dir(Path(directory).expanduser().resolve())
    if not (folder / PROJECT_FILE).is_file():
        raise HTTPException(404, "no project in this folder")
    return folder


@router.post("/graphics/missing")
async def graphics_missing(body: GraphicsKeys, ctx: Ctx) -> dict[str, list[str]]:
    """The keys whose graphics frames the engine does not have yet."""
    folder = _project_folder(body.directory)
    try:
        return {"missing": graphics.missing(folder, body.keys)}
    except graphics.GraphicsError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.put("/graphics/frame")
async def graphics_frame(
    directory: str, key: str, index: int, request: Request, ctx: Ctx
) -> dict[str, bool]:
    """One picture (PNG) of a graphics clip's frames, drawn by the interface."""
    folder = _project_folder(directory)
    data = await request.body()
    try:
        await asyncio.to_thread(graphics.save_picture, folder, key, index, data)
    except graphics.GraphicsError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True}


@router.post("/graphics/commit")
async def graphics_commit(body: CommitGraphics, ctx: Ctx) -> dict[str, bool]:
    """Completes the frames of a key once all its pictures arrived."""
    folder = _project_folder(body.directory)
    try:
        await asyncio.to_thread(graphics.commit, folder, body.key, body.manifest)
    except graphics.GraphicsError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True}


# -- pictures sent as bytes: pasted or dropped without a path (ADR 0045) --------------------------


@router.put("/media/file")
async def media_file(directory: str, name: str, request: Request, ctx: Ctx) -> dict[str, str]:
    """Saves a picture into media/; returns its full path for `media.import`."""
    folder = _project_folder(directory)
    data = await request.body()
    try:
        path = await asyncio.to_thread(save_pasted, folder, name, data)
    except ImportFailed as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"path": str(path)}


# -- files of the YouTube package (ADR 0065) -----------------------------------------------------

PUBLISH_FOLDER = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
PUBLISH_NAME = re.compile(r"^[A-Za-z0-9_.-]{1,80}\.(txt|srt|png)$")
MAX_PUBLISH_FILE = 20_000_000


def save_publish_file(folder: Path, sub: str, name: str, data: bytes) -> Path:
    """Writes one file of the package into renders/<sub>/; the names are checked."""
    if not PUBLISH_FOLDER.match(sub) or not PUBLISH_NAME.match(name) or ".." in name:
        raise ValueError("bad folder or file name")
    if len(data) > MAX_PUBLISH_FILE:
        raise ValueError("the file is too large")
    target_dir = folder / RENDERS_DIR / sub
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / name
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(target)
    return target


@router.put("/publish/file")
async def publish_file(
    directory: str, folder: str, name: str, request: Request, ctx: Ctx
) -> dict[str, str]:
    """One file of the YouTube package (text or PNG), written by the interface."""
    project_folder = _project_folder(directory)
    data = await request.body()
    try:
        target = await asyncio.to_thread(save_publish_file, project_folder, folder, name, data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except OSError as exc:
        raise _fail(exc) from exc
    return {
        "path": target.relative_to(project_folder).as_posix(),
        "absolute_path": str(target.parent),
    }


# -- sounds of graphics for the render (ADR 0030) ------------------------------------------------


@router.post("/sounds/missing")
async def sounds_missing(body: GraphicsKeys, ctx: Ctx) -> dict[str, list[str]]:
    """The keys whose sound files of graphics the engine does not have yet."""
    folder = _project_folder(body.directory)
    try:
        return {"missing": sounds.missing(folder, body.keys)}
    except sounds.SoundError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.put("/sounds/file")
async def sounds_file(directory: str, key: str, request: Request, ctx: Ctx) -> dict[str, bool]:
    """One sound file (WAV) of a graphic, synthesized by the interface."""
    folder = _project_folder(directory)
    data = await request.body()
    try:
        await asyncio.to_thread(sounds.save, folder, key, data)
    except sounds.SoundError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True}
