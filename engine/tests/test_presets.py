from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from storycut_engine.project.presets import safe_relative


def _project(client: TestClient, directory: Path) -> None:
    client.post("/api/projects/create", json={"directory": str(directory), "title": "Серия"})


def test_safe_relative_paths() -> None:
    assert safe_relative("luts/Film.cube") == "luts/Film.cube"
    assert safe_relative("media/ref/face.png") == "media/ref/face.png"
    for bad in ["../x", "luts/../x", "cache/a.png", "luts", "C:/luts/a", "luts\\a", "/luts/a", 3]:
        assert safe_relative(bad) is None


def test_preset_round_trip(client: TestClient, tmp_path: Path) -> None:
    source = tmp_path / "first"
    _project(client, source)
    (source / "luts").mkdir()
    (source / "luts" / "Film.cube").write_text("LUT_3D_SIZE 2\n", "utf-8")
    (source / "media" / "face.png").write_bytes(b"png")
    preset = {
        "id": "abc_1",
        "name": "  Империи  ",
        "narration": {"genre": "documentary"},
        "files": [
            "luts/Film.cube",
            "media/face.png",
            "media/lost.png",
            "../secret",
            "luts/Film.cube",
        ],
    }
    saved = client.post("/api/presets", json={"directory": str(source), "preset": preset})
    assert saved.status_code == 200
    body = saved.json()
    assert body["name"] == "Империи"
    assert body["files"] == ["luts/Film.cube", "media/face.png"]
    assert body["narration"] == {"genre": "documentary"}

    listed = client.get("/api/presets").json()
    assert [p["id"] for p in listed] == ["abc_1"]

    target = tmp_path / "second"
    _project(client, target)
    copied = client.post("/api/presets/abc_1/files", json={"directory": str(target)}).json()
    assert copied == {"files": ["luts/Film.cube", "media/face.png"]}
    assert (target / "luts" / "Film.cube").read_text("utf-8") == "LUT_3D_SIZE 2\n"
    assert (target / "media" / "face.png").read_bytes() == b"png"

    # Saving again replaces the preset; files left out are gone.
    client.post("/api/presets", json={"directory": str(source), "preset": {**preset, "files": []}})
    again = tmp_path / "third"
    _project(client, again)
    assert client.post("/api/presets/abc_1/files", json={"directory": str(again)}).json() == {
        "files": []
    }

    assert client.delete("/api/presets/abc_1").json() == {"ok": True}
    assert client.get("/api/presets").json() == []
    missing = client.post("/api/presets/abc_1/files", json={"directory": str(target)})
    assert missing.status_code == 404


def test_bad_presets_are_refused(client: TestClient, tmp_path: Path) -> None:
    source = tmp_path / "p"
    _project(client, source)
    bad_id = client.post(
        "/api/presets", json={"directory": str(source), "preset": {"id": "../x", "name": "a"}}
    )
    assert bad_id.status_code == 422
    no_name = client.post(
        "/api/presets", json={"directory": str(source), "preset": {"id": "a", "name": " "}}
    )
    assert no_name.status_code == 422
    no_project = client.post(
        "/api/presets", json={"directory": str(tmp_path), "preset": {"id": "a", "name": "a"}}
    )
    assert no_project.status_code == 404
    assert client.delete("/api/presets/..%2Fx").status_code in (404, 422)
