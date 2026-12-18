"""Creating, loading and saving projects; version snapshots (ADR 0017); recent projects."""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from .history import (
    SnapshotRequest,
    ThinItem,
    clean_label,
    fingerprint,
    snapshots_to_delete,
    summarize,
)
from .migrations import migrate
from .schema import Language, Project

PROJECT_FILE = "project.storycut.json"
SUBDIRS = ("media", "generated", "proxies", "cache", "renders", ".storycut/history")
META_SUFFIX = ".meta"
NAME_FORMAT = "%Y%m%d-%H%M%S-%f"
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

    def save(
        self, directory: Path, project: Project, snapshot: SnapshotRequest | None = None
    ) -> Project:
        directory = project_dir(directory.expanduser().resolve())
        if not directory.is_dir():
            raise ProjectStoreError(f"project folder does not exist: {directory}")
        project.updated_at = time.time()
        # Compact: an hour's project is 7 MB instead of 16 MB indented, and every version
        # snapshot is a copy of the file.
        _atomic_write(directory / PROJECT_FILE, project.model_dump_json())
        if snapshot:
            self.snapshot(directory, snapshot)
        return project

    # -- snapshots --------------------------------------------------------------------------
    # A snapshot is a copy of the project file in .storycut/history/<time>.json with its
    # metadata (kind, reason, label, summary, hash) next to it in <time>.meta.
    def _history(self, directory: Path) -> Path:
        path = project_dir(directory) / ".storycut" / "history"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _snapshot_file(self, directory: Path, name: str) -> Path:
        history = self._history(directory)
        source = (history / name).resolve()
        if source.parent != history.resolve() or source.suffix != ".json" or not source.is_file():
            raise ProjectStoreError(f"no such snapshot: {name}")
        return source

    def _meta(self, file: Path) -> dict[str, Any]:
        """The metadata of a snapshot; built (and written) for snapshots from before ADR 0017."""
        meta_file = file.with_suffix(META_SUFFIX)
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            if isinstance(meta, dict) and "summary" in meta and "hash" in meta:
                return meta
        except (OSError, json.JSONDecodeError):
            pass
        try:
            data = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
        meta = {"kind": "manual", "reason": None, "label": "", "summary": summarize(data)}
        meta["hash"] = fingerprint(data)
        _atomic_write(meta_file, json.dumps(meta, ensure_ascii=False))
        return meta

    def _describe(self, file: Path, meta: dict[str, Any]) -> dict[str, Any]:
        stat = file.stat()
        kind = meta.get("kind", "manual")
        label = meta.get("label") or ""
        return {
            "name": file.name,
            "saved_at": meta.get("saved_at", stat.st_mtime),
            "size": stat.st_size,
            "kind": kind,
            "reason": meta.get("reason"),
            "label": label,
            "kept": kind == "manual" or bool(label),
            "summary": meta["summary"],
        }

    def snapshot(self, directory: Path, request: SnapshotRequest | None = None) -> str:
        request = request or SnapshotRequest()
        history = self._history(directory)
        text = (project_dir(directory) / PROJECT_FILE).read_text(encoding="utf-8")
        data = json.loads(text)
        digest = fingerprint(data)
        label = clean_label(request.label)
        files = sorted(history.glob("*.json"))
        if files:
            last = files[-1]
            meta = self._meta(last)
            if meta.get("hash") == digest:
                # Nothing changed since the last snapshot: a user's save only marks it theirs.
                if request.kind == "manual" or label:
                    if request.kind == "manual":
                        meta["kind"] = "manual"
                    meta["label"] = label or meta.get("label", "")
                    _atomic_write(
                        last.with_suffix(META_SUFFIX), json.dumps(meta, ensure_ascii=False)
                    )
                return last.name
        # Names sort in time order and grow strictly, even when the clock steps back.
        now = time.time()
        moment = datetime.fromtimestamp(now)
        if files:
            try:
                last_moment = datetime.strptime(files[-1].stem, NAME_FORMAT)
                moment = max(moment, last_moment + timedelta(microseconds=1))
            except ValueError:
                pass
        file = history / f"{moment.strftime(NAME_FORMAT)}.json"
        meta = {
            "kind": request.kind,
            "reason": request.reason,
            "label": label,
            "saved_at": now,
            "summary": summarize(data),
            "hash": digest,
        }
        _atomic_write(file, text)
        _atomic_write(file.with_suffix(META_SUFFIX), json.dumps(meta, ensure_ascii=False))
        self._thin(history, now)
        return file.name

    def _thin(self, history: Path, now: float) -> None:
        items = []
        for file in history.glob("*.json"):
            info = self._describe(file, self._meta(file))
            items.append(ThinItem(file.name, info["saved_at"], info["kept"]))
        for name in snapshots_to_delete(items, now):
            (history / name).unlink(missing_ok=True)
            (history / name).with_suffix(META_SUFFIX).unlink(missing_ok=True)

    def list_snapshots(self, directory: Path) -> list[dict[str, Any]]:
        history = self._history(directory)
        files = sorted(history.glob("*.json"), reverse=True)
        return [self._describe(file, self._meta(file)) for file in files]

    def read_snapshot(self, directory: Path, name: str) -> Project:
        source = self._snapshot_file(directory, name)
        try:
            data = json.loads(source.read_text(encoding="utf-8"))
            return Project.model_validate(migrate(data))
        except (json.JSONDecodeError, ValidationError, ValueError) as exc:
            raise ProjectStoreError(f"cannot read snapshot: {exc}") from exc

    def label_snapshot(self, directory: Path, name: str, label: str) -> dict[str, Any]:
        source = self._snapshot_file(directory, name)
        meta = self._meta(source)
        meta["label"] = clean_label(label)
        _atomic_write(source.with_suffix(META_SUFFIX), json.dumps(meta, ensure_ascii=False))
        return self._describe(source, meta)

    def delete_snapshot(self, directory: Path, name: str) -> None:
        source = self._snapshot_file(directory, name)
        source.unlink()
        source.with_suffix(META_SUFFIX).unlink(missing_ok=True)

    def restore_snapshot(self, directory: Path, name: str) -> Project:
        project = self.read_snapshot(directory, name)
        # Keep the current state, so the restore can be undone.
        self.snapshot(directory, SnapshotRequest(kind="restore"))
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

    def delete_project(self, directory: str) -> None:
        """Moves a project folder to the Recycle Bin and removes it from the recent list.

        Only a folder holding a project file is deleted, so a wrong path never sends
        an unrelated folder to the bin.
        """
        from send2trash import send2trash

        path = Path(directory)
        if path.is_dir():
            if not (path / PROJECT_FILE).is_file():
                raise ProjectStoreError(f"Not a project folder: {path}")
            send2trash(str(path))
        self.forget_recent(directory)

    def forget_recent(self, directory: str) -> None:
        with self._lock:
            items = [r for r in self._read_recent() if r["path"] != directory]
            self._recent_file.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write(self._recent_file, json.dumps(items, ensure_ascii=False))
