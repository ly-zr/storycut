"""Series presets (docs/pipeline.md#шаблоны-жанров-и-пресеты-серии, ADR 0059).

A preset is saved from a finished project so the next video of a series starts with the same
voice, style bible, look, transitions, music and subtitles. The interface builds the preset
(app/src/lib/seriesPreset.ts) and applies it to a new project; the engine only keeps it apart
from projects, in `<data dir>/presets/<id>/`, together with the project files it needs (LUTs,
reference pictures of characters), and copies those files into a new project.
"""

from __future__ import annotations

import json
import re
import shutil
import time
from pathlib import Path
from typing import Any

PRESET_FILE = "preset.json"
FILES_DIR = "files"
# Only these folders of a project hold files a preset can carry.
FILE_DIRS = ("luts", "media")
MAX_FILES = 50
MAX_FILE_BYTES = 100_000_000
MAX_NAME = 100
_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class PresetError(ValueError):
    """A preset that cannot be saved, or one that does not exist."""


def safe_relative(path: object) -> str | None:
    """A project file path a preset may carry ("luts/Film.cube"), or None."""
    if not isinstance(path, str) or "\\" in path or ":" in path:
        return None
    parts = path.split("/")
    if len(parts) < 2 or parts[0] not in FILE_DIRS or any(p in ("", ".", "..") for p in parts):
        return None
    return path


def check_id(preset_id: object) -> str:
    if not isinstance(preset_id, str) or not _ID.match(preset_id):
        raise PresetError("bad preset id")
    return preset_id


class PresetStore:
    def __init__(self, data_dir: Path) -> None:
        self.root = data_dir / "presets"

    def _folder(self, preset_id: str) -> Path:
        return self.root / check_id(preset_id)

    def list(self) -> list[dict[str, Any]]:
        """Every readable preset, the newest first. A broken one is skipped, not fatal."""
        if not self.root.is_dir():
            return []
        presets: list[dict[str, Any]] = []
        for folder in self.root.iterdir():
            if not folder.is_dir() or not _ID.match(folder.name):
                continue
            try:
                data = json.loads((folder / PRESET_FILE).read_text("utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(data, dict) and data.get("id") == folder.name:
                presets.append(data)
        return sorted(presets, key=lambda p: -float(p.get("saved_at") or 0))

    def save(self, project_folder: Path, preset: dict[str, Any]) -> dict[str, Any]:
        """Saves (or replaces) a preset and copies the project files it lists."""
        preset_id = check_id(preset.get("id"))
        name = preset.get("name")
        if not isinstance(name, str) or not name.strip():
            raise PresetError("a preset needs a name")
        files: list[str] = []
        sources: list[Path] = []
        raw_files = preset.get("files")
        for item in raw_files if isinstance(raw_files, list) else []:
            rel = safe_relative(item)
            if rel is None or rel in files:
                continue
            source = (project_folder / rel).resolve()
            # A file the project lost is left out rather than failing the whole preset.
            if not source.is_relative_to(project_folder) or not source.is_file():
                continue
            if source.stat().st_size > MAX_FILE_BYTES:
                continue
            files.append(rel)
            sources.append(source)
            if len(files) >= MAX_FILES:
                break
        saved = {
            **preset,
            "name": name.strip()[:MAX_NAME],
            "files": files,
            "saved_at": time.time(),
        }
        self.root.mkdir(parents=True, exist_ok=True)
        staging = self.root / f".{preset_id}.saving"
        shutil.rmtree(staging, ignore_errors=True)
        try:
            for rel, source in zip(files, sources, strict=True):
                target = staging / FILES_DIR / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            staging.mkdir(parents=True, exist_ok=True)
            (staging / PRESET_FILE).write_text(
                json.dumps(saved, ensure_ascii=False, indent=2), "utf-8"
            )
            folder = self._folder(preset_id)
            shutil.rmtree(folder, ignore_errors=True)
            staging.rename(folder)
        finally:
            shutil.rmtree(staging, ignore_errors=True)
        return saved

    def delete(self, preset_id: str) -> None:
        shutil.rmtree(self._folder(preset_id), ignore_errors=True)

    def copy_files(self, preset_id: str, project_folder: Path) -> list[str]:
        """Copies the preset's files into a project; files the project has are kept."""
        folder = self._folder(preset_id)
        try:
            data = json.loads((folder / PRESET_FILE).read_text("utf-8"))
        except (OSError, ValueError) as exc:
            raise PresetError("no such preset") from exc
        copied: list[str] = []
        for item in data.get("files") or []:
            rel = safe_relative(item)
            source = folder / FILES_DIR / rel if rel else None
            if rel is None or source is None or not source.is_file():
                continue
            target = project_folder / rel
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            copied.append(rel)
        return copied
