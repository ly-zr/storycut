"""Creating, loading and saving projects; version snapshots; recent projects."""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from .migrations import migrate
from .schema import Language, Project

PROJECT_FILE = "project.storycut.json"
SUBDIRS = ("media", "generated", "proxies", "cache", "renders", ".storycut/history")
MAX_SNAPSHOTS = 50
MAX_RECENT = 20


class ProjectStoreError(Exception):
    pass


def _atomic_write(path: Path, text: str) -> None:
    tmp = path.with_name(f".{path.name}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def project_dir(path: Path) -> Path:
    """Accept either a project folder or the project file itself."""
    return path.parent if path.name == PROJECT_FILE else path


class ProjectStore:
    def __init__(self, data_dir: Path) -> None:
        self._recent_file = data_dir / "recent.json"
        self._lock = threading.Lock()

    # -- projects ---------------------------------------------------------------------------
    def create(self, directory: Path, title: str, language: Language) -> Project:
        directory = directory.expanduser().resolve()
        if directory.exists() and any(directory.iterdir()):
            raise ProjectStoreError(f"folder is not empty: {directory}")
        project = Project(title=title, language=language)
        for sub in SUBDIRS:
            (directory / sub).mkdir(parents=True, exist_ok=True)
        self.save(directory, project)
        self.touch_recent(directory, project.title)
        return project

    def load(self, path: Path) -> tuple[Path, Project]:
        directory = project_dir(path.expanduser().resolve())
        file = directory / PROJECT_FILE
        if not file.is_file():
            raise ProjectStoreError(f"no {PROJECT_FILE} in {directory}")
        try:
            data = json.loads(file.read_text(encoding="utf-8"))
            project = Project.model_validate(migrate(data))
        except (json.JSONDecodeError, ValidationError, ValueError) as exc:
            raise ProjectStoreError(f"cannot read project: {exc}") from exc
        for sub in SUBDIRS:
            (directory / sub).mkdir(parents=True, exist_ok=True)
        self.touch_recent(directory, project.title)
        return directory, project

    def save(self, directory: Path, project: Project, snapshot: bool = False) -> Project:
        directory = project_dir(directory.expanduser().resolve())
        if not directory.is_dir():
            raise ProjectStoreError(f"project folder does not exist: {directory}")
        project.updated_at = time.time()
        _atomic_write(directory / PROJECT_FILE, project.model_dump_json(indent=2))
        if snapshot:
            self.snapshot(directory)
        return project

    # -- snapshots --------------------------------------------------------------------------
    def _history(self, directory: Path) -> Path:
        path = project_dir(directory) / ".storycut" / "history"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def snapshot(self, directory: Path) -> str:
        src = project_dir(directory) / PROJECT_FILE
        name = datetime.now().strftime("%Y%m%d-%H%M%S-%f") + ".json"
        shutil.copy2(src, self._history(directory) / name)
        snapshots = sorted(self._history(directory).glob("*.json"))
        for old in snapshots[:-MAX_SNAPSHOTS]:
            old.unlink(missing_ok=True)
        return name

    def list_snapshots(self, directory: Path) -> list[dict[str, Any]]:
        result = []
        for path in sorted(self._history(directory).glob("*.json"), reverse=True):
            stat = path.stat()
            result.append({"name": path.name, "saved_at": stat.st_mtime, "size": stat.st_size})
        return result

    def restore_snapshot(self, directory: Path, name: str) -> Project:
        history = self._history(directory)
        source = (history / name).resolve()
        if source.parent != history.resolve() or not source.is_file():
            raise ProjectStoreError(f"no such snapshot: {name}")
        data = json.loads(source.read_text(encoding="utf-8"))
        project = Project.model_validate(migrate(data))
        self.snapshot(directory)  # keep the current state, so the restore can be undone
        return self.save(directory, project)

    # -- recent projects --------------------------------------------------------------------
    def _read_recent(self) -> list[dict[str, Any]]:
        try:
            data = json.loads(self._recent_file.read_text(encoding="utf-8"))
            return [r for r in data if isinstance(r, dict) and "path" in r]
        except (OSError, json.JSONDecodeError):
            return []

    def recent(self) -> list[dict[str, Any]]:
        with self._lock:
            items = self._read_recent()
        for item in items:
            item["exists"] = (Path(item["path"]) / PROJECT_FILE).is_file()
        return items

    def touch_recent(self, directory: Path, title: str) -> None:
        with self._lock:
            items = [r for r in self._read_recent() if r["path"] != str(directory)]
            items.insert(0, {"path": str(directory), "title": title, "opened_at": time.time()})
            self._recent_file.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write(self._recent_file, json.dumps(items[:MAX_RECENT], ensure_ascii=False))

    def forget_recent(self, directory: str) -> None:
        with self._lock:
            items = [r for r in self._read_recent() if r["path"] != directory]
            self._recent_file.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write(self._recent_file, json.dumps(items, ensure_ascii=False))
