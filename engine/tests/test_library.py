from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.pipeline import library as lib
from tests.test_preview_media import _video, _wav


def _project(client: TestClient, tmp_path: Path) -> Path:
    directory = tmp_path / "proj"
    client.post("/api/projects/create", json={"directory": str(directory), "title": "t"})
    return directory


def _wait(client: TestClient, job_id: str) -> dict[str, Any]:
    for _ in range(400):
        job = client.get(f"/api/jobs/{job_id}").json()
        if job["status"] in ("done", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_safe_stem_and_kind() -> None:
    assert lib.safe_stem("Карта 1812 (копия).PNG") == "1812"
    assert lib.safe_stem("...") == "file"
    assert lib.safe_stem("my photo.jpeg") == "my_photo"
    assert lib.kind_of(Path("a.JPG")) == "image"
    assert lib.kind_of(Path("a.mkv")) == "video"
    assert lib.kind_of(Path("a.flac")) == "audio"
    assert lib.kind_of(Path("a.exe")) is None


def test_import_picture_reuses_same_file(tmp_path: Path) -> None:
    folder = tmp_path / "proj"
    folder.mkdir()
    source = tmp_path / "Old map.png"
    Image.new("RGB", (300, 200), "red").save(source)
    first = lib.import_file(folder, source)
    assert first == {
        "name": "Old map.png",
        "path": "media/own_Old_map.png",
        "kind": "image",
        "width": 300,
        "height": 200,
        "duration_us": None,
    }
    # The same file again is not copied twice.
    assert lib.import_file(folder, source)["path"] == "media/own_Old_map.png"
    # Another file with the same name gets its own.
    other = tmp_path / "other" / "Old map.png"
    other.parent.mkdir()
    Image.new("RGB", (300, 200), "blue").save(other)
    assert lib.import_file(folder, other)["path"] == "media/own_Old_map-2.png"
    assert sorted(p.name for p in (folder / "media").iterdir()) == [
        "own_Old_map-2.png",
        "own_Old_map.png",
    ]


def test_import_picture_size_follows_exif_rotation(tmp_path: Path) -> None:
    folder = tmp_path / "proj"
    folder.mkdir()
    source = tmp_path / "phone.jpg"
    exif = Image.Exif()
    exif[0x0112] = 6  # rotated 90°: shown portrait
    Image.new("RGB", (400, 300)).save(source, exif=exif)
    item = lib.import_file(folder, source)
    assert (item["width"], item["height"]) == (300, 400)


def test_import_video_and_sound(tmp_path: Path) -> None:
    folder = tmp_path / "proj"
    folder.mkdir()
    clip = tmp_path / "clip.avi"
    _video(clip, frames=30, fps=10)
    item = lib.import_file(folder, clip)
    assert item["kind"] == "video"
    assert (item["width"], item["height"]) == (320, 240)
    assert item["duration_us"] == pytest.approx(3_000_000, abs=150_000)
    sound = tmp_path / "rain.wav"
    _wav(sound, 2.0)
    item = lib.import_file(folder, sound)
    assert item["kind"] == "audio"
    assert item["width"] is None
    assert item["duration_us"] == pytest.approx(2_000_000, abs=50_000)


def test_import_refuses_bad_files(tmp_path: Path) -> None:
    folder = tmp_path / "proj"
    folder.mkdir()
    with pytest.raises(lib.ImportFailed, match="unsupported"):
        (tmp_path / "x.exe").write_bytes(b"MZ")
        lib.import_file(folder, tmp_path / "x.exe")
    with pytest.raises(lib.ImportFailed, match="no such file"):
        lib.import_file(folder, tmp_path / "missing.png")
    (tmp_path / "broken.png").write_bytes(b"not a picture")
    with pytest.raises(lib.ImportFailed, match="picture"):
        lib.import_file(folder, tmp_path / "broken.png")
    (tmp_path / "empty.mp3").write_bytes(b"")
    with pytest.raises(lib.ImportFailed, match="empty"):
        lib.import_file(folder, tmp_path / "empty.mp3")
    assert not (folder / "media").exists() or not any((folder / "media").iterdir())


def test_file_already_in_media_is_used_as_is(tmp_path: Path) -> None:
    folder = tmp_path / "proj"
    (folder / "media").mkdir(parents=True)
    Image.new("RGB", (100, 80)).save(folder / "media" / "picked.jpg")
    item = lib.import_file(folder, folder / "media" / "picked.jpg")
    assert item["path"] == "media/picked.jpg"
    assert len(list((folder / "media").iterdir())) == 1


def test_import_job(client: TestClient, tmp_path: Path) -> None:
    directory = _project(client, tmp_path)
    picture = tmp_path / "a.webp"
    Image.new("RGB", (640, 360)).save(picture)
    params = {"directory": str(directory), "files": [str(picture), str(tmp_path / "nope.png")]}
    job = client.post("/api/jobs", json={"kind": "media.import", "params": params}).json()
    done = _wait(client, job["id"])
    assert done["status"] == "done", done
    items = done["result"]["items"]
    assert items[0]["path"] == "media/own_a.webp"
    assert items[0]["width"] == 640
    assert items[1] == {"name": "nope.png", "error": "no such file"}
    assert (directory / "media" / "own_a.webp").is_file()


def test_pasted_picture_is_saved_then_imported(client: TestClient, tmp_path: Path) -> None:
    import io

    directory = _project(client, tmp_path)
    buffer = io.BytesIO()
    Image.new("RGB", (1344, 768)).save(buffer, "PNG")
    query = {"directory": str(directory), "name": "pasted-1.png"}
    first = client.put("/api/projects/media/file", params=query, content=buffer.getvalue())
    assert first.status_code == 200, first.text
    again = client.put("/api/projects/media/file", params=query, content=buffer.getvalue())
    assert again.json() == first.json()
    path = Path(first.json()["path"])
    assert path.parent == (directory / "media").resolve() and path.name.startswith("own_pasted-1_")
    params = {"directory": str(directory), "files": [str(path)]}
    job = client.post("/api/jobs", json={"kind": "media.import", "params": params}).json()
    item = _wait(client, job["id"])["result"]["items"][0]
    assert item["path"] == f"media/{path.name}" and item["width"] == 1344
    bad = client.put("/api/projects/media/file", params={**query, "name": "x.exe"}, content=b"1")
    assert bad.status_code == 400


def test_file_types_match_the_interface() -> None:
    """The web engine and the file pickers use app/src/lib/library.ts: the same list."""
    source = Path(__file__).parents[2] / "app" / "src" / "lib" / "library.ts"
    if not source.is_file():
        pytest.skip("the app sources are not here")
    text = source.read_text("utf-8")
    block = text[text.index("IMPORT_TYPES") : text.index("};", text.index("IMPORT_TYPES"))]
    found: dict[str, str] = {}
    for kind in ("image", "video", "audio"):
        line = next(x for x in block.splitlines() if x.strip().startswith(f"{kind}:"))
        for ext in line.split("[", 1)[1].split("]", 1)[0].split(","):
            found[f".{ext.strip().strip(chr(34))}"] = kind
    assert found == lib.KIND_OF_EXTENSION
