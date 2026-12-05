from __future__ import annotations

import json
from pathlib import Path

import pytest

from storycut_engine.logging_setup import mask_secrets
from storycut_engine.project import (
    PROJECT_FILE,
    SCHEMA_VERSION,
    ProjectStore,
    ProjectStoreError,
    ProjectTooNewError,
    migrate,
)
from storycut_engine.project.schema import Clip


def test_snapshots_restore_and_prune(tmp_path: Path) -> None:
    store = ProjectStore(tmp_path / "data")
    directory = tmp_path / "proj"
    project = store.create(directory, "v1", "en")
    first = store.snapshot(directory)
    project.title = "v2"
    store.save(directory, project)

    restored = store.restore_snapshot(directory, first)
    assert restored.title == "v1"
    # restoring keeps the replaced state as a new snapshot
    assert len(store.list_snapshots(directory)) == 2

    with pytest.raises(ProjectStoreError):
        store.restore_snapshot(directory, "../project.storycut.json")


def test_load_accepts_file_path_and_rejects_garbage(tmp_path: Path) -> None:
    store = ProjectStore(tmp_path / "data")
    directory = tmp_path / "proj"
    store.create(directory, "t", "de")
    loaded_dir, project = store.load(directory / PROJECT_FILE)
    assert loaded_dir == directory.resolve() and project.language == "de"

    (directory / PROJECT_FILE).write_text("{not json", encoding="utf-8")
    with pytest.raises(ProjectStoreError):
        store.load(directory)


def test_migrate_rejects_newer_schema() -> None:
    with pytest.raises(ProjectTooNewError):
        migrate({"schema_version": SCHEMA_VERSION + 1})


def test_clip_validation() -> None:
    clip = Clip(asset_id="a", start_us=0, in_us=1_000_000, out_us=3_000_000, speed=2.0)
    assert clip.duration_us == 1_000_000
    with pytest.raises(ValueError):
        Clip(asset_id="a", template_id="t", start_us=0, out_us=10)
    with pytest.raises(ValueError):
        Clip(asset_id="a", start_us=0, in_us=10, out_us=10)


def test_saved_file_is_plain_json(tmp_path: Path) -> None:
    store = ProjectStore(tmp_path / "data")
    store.create(tmp_path / "p", "Заголовок", "ru")
    data = json.loads((tmp_path / "p" / PROJECT_FILE).read_text(encoding="utf-8"))
    assert data["schema_version"] == SCHEMA_VERSION


def test_mask_secrets() -> None:
    text = 'Authorization: Bearer abc.def-ghi ws?token=xyz123 {"api_key": "sk-1"} mysecret42'
    masked = mask_secrets(text, ["mysecret42"])
    for secret in ("abc.def-ghi", "xyz123", "sk-1", "mysecret42"):
        assert secret not in masked
