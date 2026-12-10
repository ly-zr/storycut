"""Series presets (ADR 0059): kept by the engine apart from projects."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..project.presets import PresetError, PresetStore
from ..project.store import PROJECT_FILE, project_dir
from .app_deps import Ctx

router = APIRouter(prefix="/presets", tags=["presets"])


class SavePreset(BaseModel):
    directory: str
    preset: dict[str, Any]


class ApplyPreset(BaseModel):
    directory: str


def _store(ctx: Ctx) -> PresetStore:
    return PresetStore(ctx.settings.data_dir)


def _project_folder(directory: str) -> Path:
    folder = project_dir(Path(directory).expanduser().resolve())
    if not (folder / PROJECT_FILE).is_file():
        raise HTTPException(404, "no project in this folder")
    return folder


@router.get("")
async def list_presets(ctx: Ctx) -> list[dict[str, Any]]:
    return await asyncio.to_thread(_store(ctx).list)


@router.post("")
async def save_preset(body: SavePreset, ctx: Ctx) -> dict[str, Any]:
    folder = _project_folder(body.directory)
    try:
        return await asyncio.to_thread(_store(ctx).save, folder, body.preset)
    except PresetError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.delete("/{preset_id}")
async def delete_preset(preset_id: str, ctx: Ctx) -> dict[str, bool]:
    try:
        await asyncio.to_thread(_store(ctx).delete, preset_id)
    except PresetError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"ok": True}


@router.post("/{preset_id}/files")
async def copy_preset_files(preset_id: str, body: ApplyPreset, ctx: Ctx) -> dict[str, list[str]]:
    """Copies the preset's files (LUTs, reference pictures) into a project."""
    folder = _project_folder(body.directory)
    try:
        files = await asyncio.to_thread(_store(ctx).copy_files, preset_id, folder)
    except PresetError as exc:
        raise HTTPException(404, str(exc)) from exc
    return {"files": files}
