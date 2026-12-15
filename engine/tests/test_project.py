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
from storycut_engine.project.history import (
    DAILY_FOR_S,
    HOURLY_FOR_S,
    KEEP_RECENT,
    MAX_AUTO,
    SnapshotRequest,
    ThinItem,
    snapshots_to_delete,
    summarize,
)
from storycut_engine.project.schema import Clip

VERSION_PARITY = Path(__file__).parent / "fixtures" / "version_parity.json"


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
    listed = store.list_snapshots(directory)
    assert [(s["kind"], s["summary"]["title"]) for s in listed] == [
        ("restore", "v2"),
        ("manual", "v1"),
    ]

    with pytest.raises(ProjectStoreError):
        store.restore_snapshot(directory, "../project.storycut.json")
    with pytest.raises(ProjectStoreError):
        store.read_snapshot(directory, "nope.json")


def test_snapshots_skip_identical_states_and_keep_labels(tmp_path: Path) -> None:
    store = ProjectStore(tmp_path / "data")
    directory = tmp_path / "proj"
    project = store.create(directory, "same", "ru")
    store.save(directory, project, SnapshotRequest(kind="auto"))
    store.save(directory, project, SnapshotRequest(kind="auto"))
    listed = store.list_snapshots(directory)
    assert len(listed) == 1 and listed[0]["kept"] is False

    store.save(directory, project, SnapshotRequest(kind="manual", label="  Draft "))
    listed = store.list_snapshots(directory)
    assert [(s["kind"], s["label"], s["kept"]) for s in listed] == [("manual", "Draft", True)]

    project.title = "changed"
    store.save(directory, project, SnapshotRequest(kind="ai", reason="assembly"))
    newest = store.list_snapshots(directory)[0]
    assert (newest["kind"], newest["reason"], newest["kept"]) == ("ai", "assembly", False)
    assert store.label_snapshot(directory, newest["name"], "Keep me")["kept"] is True
    assert store.read_snapshot(directory, newest["name"]).title == "changed"
    store.delete_snapshot(directory, newest["name"])
    assert len(store.list_snapshots(directory)) == 1
    history = directory / ".storycut" / "history"
    assert sorted(p.suffix for p in history.iterdir()) == [".json", ".meta"]


def test_snapshots_from_before_metadata_are_described(tmp_path: Path) -> None:
    store = ProjectStore(tmp_path / "data")
    directory = tmp_path / "proj"
    store.create(directory, "old", "de")
    history = directory / ".storycut" / "history"
    (history / "20250101-120000-000000.json").write_text(
        (directory / PROJECT_FILE).read_text(encoding="utf-8"), encoding="utf-8"
    )
    [old] = store.list_snapshots(directory)
    assert (old["kind"], old["kept"], old["summary"]["title"]) == ("manual", True, "old")
    assert (history / "20250101-120000-000000.meta").is_file()


def test_old_automatic_snapshots_are_thinned(tmp_path: Path) -> None:
    store = ProjectStore(tmp_path / "data")
    directory = tmp_path / "proj"
    project = store.create(directory, "t", "en")
    for i in range(KEEP_RECENT + 5):
        project.title = f"t{i}"
        store.save(directory, project, SnapshotRequest(kind="auto"))
    # All made within a second: the newest KEEP_RECENT stay, the rest share their hour.
    assert len(store.list_snapshots(directory)) == KEEP_RECENT


def test_version_summary_and_thinning_match_typescript() -> None:
    data = json.loads(VERSION_PARITY.read_text("utf-8"))
    assert data["constants"] == {
        "KEEP_RECENT": KEEP_RECENT,
        "HOURLY_FOR_S": HOURLY_FOR_S,
        "DAILY_FOR_S": DAILY_FOR_S,
        "MAX_AUTO": MAX_AUTO,
    }
    assert summarize(data["summary"]["project"]) == data["summary"]["expected"]
    assert summarize({"script": {"chapters": "x"}, "timeline": {"tracks": [None]}})["clips"] == 0
    for case in data["thinning"]:
        items = [ThinItem(i["name"], i["saved_at"], i["kept"]) for i in case["items"]]
        assert sorted(snapshots_to_delete(items, case["now"])) == case["delete"]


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


def test_delete_project_sends_folder_to_trash(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import send2trash

    trashed: list[str] = []
    monkeypatch.setattr(send2trash, "send2trash", trashed.append)
    store = ProjectStore(tmp_path / "data")
    directory = tmp_path / "proj"
    store.create(directory, "t", "en")
    store.delete_project(str(directory))
    assert trashed == [str(directory)]
    assert store.recent() == []


def test_delete_project_refuses_non_project_folder(tmp_path: Path) -> None:
    from storycut_engine.project.store import ProjectStoreError

    store = ProjectStore(tmp_path / "data")
    (tmp_path / "other").mkdir()
    with pytest.raises(ProjectStoreError):
        store.delete_project(str(tmp_path / "other"))
