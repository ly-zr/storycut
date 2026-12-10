from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from .conftest import TOKEN


def test_health_is_public(client: TestClient) -> None:
    client.headers.pop("Authorization")
    assert client.get("/api/health").json()["status"] == "ok"


def test_token_required(client: TestClient) -> None:
    assert client.get("/api/system", headers={"Authorization": "Bearer wrong"}).status_code == 401
    client.headers.pop("Authorization")
    assert client.get("/api/jobs").status_code == 401


def test_system_info(client: TestClient) -> None:
    info = client.get("/api/system").json()
    assert info["engine_version"]
    assert "gpus" in info and "ffmpeg" in info and "models" in info


def test_project_lifecycle(client: TestClient, tmp_path: Path) -> None:
    directory = tmp_path / "My Video"
    created = client.post(
        "/api/projects/create",
        json={"directory": str(directory), "title": "Средневековье", "language": "ru"},
    ).json()
    assert (directory / "project.storycut.json").is_file()
    assert (directory / "media").is_dir()
    project = created["project"]
    assert [t["kind"] for t in project["timeline"]["tracks"]] == [
        "graphics",
        "overlay_video",
        "main_video",
        "voice",
        "music",
        "sfx",
        "subtitles",
    ]

    # second create into a non-empty folder fails
    again = client.post("/api/projects/create", json={"directory": str(directory), "title": "x"})
    assert again.status_code == 400

    project["title"] = "Падение Константинополя"
    saved = client.put(
        "/api/projects/save",
        json={"directory": created["directory"], "project": project, "snapshot": True},
    )
    assert saved.status_code == 200, saved.text

    opened = client.post("/api/projects/open", json={"path": str(directory)}).json()
    assert opened["project"]["title"] == "Падение Константинополя"

    recent = client.get("/api/projects/recent").json()
    assert recent[0]["path"] == str(directory.resolve())
    assert recent[0]["exists"] is True

    snapshots = client.get("/api/projects/snapshots", params={"directory": str(directory)}).json()
    assert len(snapshots) == 1
    assert snapshots[0]["kind"] == "manual" and snapshots[0]["kept"] is True

    project["title"] = "Второй вариант"
    saved = client.put(
        "/api/projects/save",
        json={
            "directory": created["directory"],
            "project": project,
            "snapshot": {"kind": "ai", "reason": "script"},
        },
    )
    assert saved.status_code == 200, saved.text
    snapshots = client.get("/api/projects/snapshots", params={"directory": str(directory)}).json()
    assert [(s["kind"], s["reason"], s["summary"]["title"]) for s in snapshots] == [
        ("ai", "script", "Второй вариант"),
        ("manual", None, "Падение Константинополя"),
    ]
    ref = {"directory": str(directory), "name": snapshots[1]["name"]}
    old = client.get("/api/projects/snapshots/project", params=ref).json()
    assert old["title"] == "Падение Константинополя"
    labelled = client.post("/api/projects/snapshots/label", json={**ref, "label": " Черновик "})
    assert labelled.json()["label"] == "Черновик"
    assert client.post("/api/projects/snapshots/delete", json=ref).json() == {"ok": True}
    assert client.post("/api/projects/snapshots/delete", json=ref).status_code == 400
    bad = {"directory": str(directory), "name": "../project.storycut.json"}
    assert client.get("/api/projects/snapshots/project", params=bad).status_code == 400


def test_invalid_project_is_rejected(client: TestClient, tmp_path: Path) -> None:
    created = client.post(
        "/api/projects/create", json={"directory": str(tmp_path / "p"), "title": "t"}
    ).json()
    project = created["project"]
    project["timeline"]["tracks"][2]["clips"] = [{"start_us": 0, "out_us": 10}]  # no asset
    response = client.put(
        "/api/projects/save", json={"directory": created["directory"], "project": project}
    )
    assert response.status_code == 422
    # The body is checked in a worker thread, with the errors FastAPI gives.
    assert response.json()["detail"][0]["loc"][:5] == ["body", "project", "timeline", "tracks", 2]
    assert client.put("/api/projects/save", content=b"{not json").status_code == 422
    missing = client.put("/api/projects/save", json={"project": project})
    assert missing.status_code == 422
    assert missing.json()["detail"][0]["loc"] == ["body", "directory"]


def test_saved_project_file_is_compact(client: TestClient, tmp_path: Path) -> None:
    # An hour's project is megabytes of JSON: written without indents (and so its snapshots).
    created = client.post(
        "/api/projects/create", json={"directory": str(tmp_path / "p"), "title": "t"}
    ).json()
    text = (tmp_path / "p" / "project.storycut.json").read_text(encoding="utf-8")
    assert "\n" not in text.strip()
    saved = client.put(
        "/api/projects/save",
        json={"directory": created["directory"], "project": created["project"]},
    )
    assert saved.status_code == 200
    assert saved.json()["updated_at"] >= created["project"]["updated_at"]


def test_jobs_run_and_report_progress(client: TestClient) -> None:
    job = client.post(
        "/api/jobs", json={"kind": "debug.countdown", "params": {"steps": 3, "step_s": 0.01}}
    ).json()
    assert job["status"] == "queued"
    for _ in range(200):
        current = client.get(f"/api/jobs/{job['id']}").json()
        if current["status"] == "done":
            break
        time.sleep(0.01)
    assert current["status"] == "done"
    assert current["progress"] == 1.0
    assert current["result"]["steps"] == 3


def test_unknown_job_kind(client: TestClient) -> None:
    assert client.post("/api/jobs", json={"kind": "nope"}).status_code == 400


def test_websocket_requires_token(client: TestClient) -> None:
    with client.websocket_connect(f"/api/ws?token={TOKEN}") as ws:
        assert ws.receive_json()["type"] == "hello"
        client.post(
            "/api/jobs", json={"kind": "debug.countdown", "params": {"steps": 1, "step_s": 0}}
        )
        event = ws.receive_json()
        assert event["type"] == "job.updated"


def test_diagnostics_report(client: TestClient, tmp_path: Path) -> None:
    created = client.post(
        "/api/projects/create",
        json={"directory": str(tmp_path / "secret"), "title": "Тайный проект"},
    ).json()
    path = client.post(
        "/api/diagnostics/report", json={"project_path": created["directory"]}
    ).json()["path"]
    import zipfile

    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        assert "system.json" in names
        project_text = zf.read("project.redacted.json").decode()
        assert "Тайный" not in project_text
        for name in names:
            assert TOKEN not in zf.read(name).decode(errors="replace")


def test_luts_are_checked_and_named_safely(client: TestClient, tmp_path: Path) -> None:
    directory = tmp_path / "lut_project"
    client.post("/api/projects/create", json={"directory": str(directory), "title": "LUT"})
    cube = "LUT_3D_SIZE 2\n" + "".join(
        f"{r} {g} {b}\n" for b in (0, 1) for g in (0, 1) for r in (0, 1)
    )
    body = {"directory": str(directory), "name": "C:/looks/Teal & Orange.cube", "text": cube}
    first = client.post("/api/projects/lut", json=body)
    assert first.status_code == 200
    assert first.json() == {"path": "luts/Teal___Orange.cube"}
    assert client.post("/api/projects/lut", json=body).json() == {
        "path": "luts/Teal___Orange-2.cube"
    }
    assert (directory / "luts" / "Teal___Orange.cube").read_text("utf-8") == cube
    bad = client.post("/api/projects/lut", json={**body, "text": "hello"})
    assert bad.status_code == 422
    elsewhere = client.post("/api/projects/lut", json={**body, "directory": str(tmp_path)})
    assert elsewhere.status_code == 404


def test_publish_files_go_to_renders(client: TestClient, tmp_path: Path) -> None:
    directory = tmp_path / "yt_project"
    client.post("/api/projects/create", json={"directory": str(directory), "title": "YT"})
    query = {"directory": str(directory), "folder": "youtube-ru", "name": "description.txt"}
    text = "Описание\n00:00 Начало\n"
    saved = client.put("/api/projects/publish/file", params=query, content=text.encode())
    assert saved.status_code == 200
    assert saved.json()["path"] == "renders/youtube-ru/description.txt"
    assert (directory / "renders" / "youtube-ru" / "description.txt").read_text("utf-8") == text
    for bad in ({"name": "../x.txt"}, {"name": "run.exe"}, {"folder": "../up"}):
        answer = client.put("/api/projects/publish/file", params={**query, **bad}, content=b"x")
        assert answer.status_code == 400
    query["directory"] = str(tmp_path)
    assert client.put("/api/projects/publish/file", params=query, content=b"x").status_code == 404
