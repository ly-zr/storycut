"""Graphics frames drawn by the interface and laid over the render (ADR 0018)."""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.project.schema import Clip, Project
from storycut_engine.render.graphics import (
    GraphicsError,
    GraphicsManifest,
    GraphicsRenderer,
    commit,
    frame_range,
    keep_only,
    missing,
    save_picture,
    template_frame,
)

KEY = "0123456789abcdef01234567"


def png(size: tuple[int, int], color: tuple[int, int, int, int]) -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", size, color).save(out, "PNG")
    return out.getvalue()


def graphic(**over: object) -> Clip:
    data: dict[str, object] = {
        "id": "g1",
        "template_id": "big_date",
        "start_us": 1_000_000,
        "in_us": 0,
        "out_us": 100_000,  # 3 frames at 30 fps
        "params": {"date": "1453"},
    }
    data.update(over)
    return Clip.model_validate(data)


def project_with(clip: Clip) -> Project:
    project = Project(title="g")
    track = next(t for t in project.timeline.tracks if t.kind == "graphics")
    track.clips.append(clip)
    return project


def manifest(**over: object) -> GraphicsManifest:
    data: dict[str, object] = {
        "version": 1,
        "size": (8, 6),
        "fps": 30,
        "first": 0,
        "frames": [-1, 0, 1],
        "pictures": [(2, 1, 3, 2), (0, 0, 8, 6)],
    }
    data.update(over)
    return GraphicsManifest.model_validate(data)


def bake(folder: Path) -> None:
    save_picture(folder, KEY, 0, png((3, 2), (255, 0, 0, 255)))
    save_picture(folder, KEY, 1, png((8, 6), (0, 0, 255, 128)))
    commit(folder, KEY, manifest())


def test_template_frames_match_the_interface() -> None:
    # The same cases as motion.test.ts "rounds timeline time to template frames".
    clip = graphic(start_us=10_000_000, in_us=1_000_000, out_us=3_000_000)
    assert frame_range(clip, 30) == (30, 89)
    assert template_frame(clip, 10_000_000, 30) == 30
    assert template_frame(clip, 10_020_000, 30) == 31
    assert template_frame(clip, 12_999_999, 30) == 89
    moved = clip.model_copy(update={"start_us": 4_321_000})
    assert template_frame(moved, 4_821_000, 30) == template_frame(clip, 10_500_000, 30)


def test_frames_are_committed_only_when_complete(tmp_path: Path) -> None:
    assert missing(tmp_path, [KEY]) == [KEY]
    save_picture(tmp_path, KEY, 0, png((3, 2), (255, 0, 0, 255)))
    with pytest.raises(GraphicsError, match="picture 1"):
        commit(tmp_path, KEY, manifest())
    save_picture(tmp_path, KEY, 1, png((4, 4), (0, 0, 0, 255)))
    with pytest.raises(GraphicsError, match="wrong size"):
        commit(tmp_path, KEY, manifest())
    save_picture(tmp_path, KEY, 1, png((8, 6), (0, 0, 255, 128)))
    commit(tmp_path, KEY, manifest())
    assert missing(tmp_path, [KEY]) == []
    with pytest.raises(GraphicsError):
        save_picture(tmp_path, "../evil", 0, png((1, 1), (0, 0, 0, 0)))
    with pytest.raises(GraphicsError):
        save_picture(tmp_path, KEY, 2, b"not a png")
    with pytest.raises(ValueError):
        manifest(frames=[5])
    with pytest.raises(ValueError):
        manifest(pictures=[(6, 0, 3, 2), (0, 0, 8, 6)])
    keep_only(tmp_path, set())
    assert missing(tmp_path, [KEY]) == [KEY]


def test_the_render_lays_frames_with_fade_and_opacity(tmp_path: Path) -> None:
    bake(tmp_path)
    clip = graphic(opacity=0.5)
    renderer = GraphicsRenderer.of(project_with(clip), tmp_path, (8, 6), {"g1": KEY})
    assert renderer is not None
    black = Image.new("RGB", (8, 6))
    # Frame 0 is empty, frame 1 a red patch at (2, 1), frame 2 a half-transparent blue frame.
    assert renderer.draw(black, 1_000_000) is black
    second = renderer.draw(black, 1_000_000 + 33_334)
    assert second.getpixel((2, 1)) == (128, 0, 0)
    assert second.getpixel((0, 0)) == (0, 0, 0)
    third = renderer.draw(black, 1_000_000 + 66_667)
    assert third.getpixel((0, 0)) == (0, 0, 64)
    # Outside the clip nothing is drawn.
    assert renderer.draw(black, 2_000_000) is black
    key = renderer.key(0, 1_050_000)
    assert key is not None and key[0][1] == KEY
    assert renderer.key(2_000_000, 3_000_000) is None


def test_a_render_without_prepared_frames_fails_clearly(tmp_path: Path) -> None:
    clip = graphic()
    with pytest.raises(GraphicsError, match="not prepared"):
        GraphicsRenderer.of(project_with(clip), tmp_path, (8, 6), {})
    bake(tmp_path)
    with pytest.raises(GraphicsError, match="not prepared"):
        GraphicsRenderer.of(project_with(clip), tmp_path, (16, 12), {"g1": KEY})
    # A window without the clip needs nothing.
    assert (
        GraphicsRenderer.of(project_with(clip), tmp_path, (8, 6), {}, (5_000_000, 6_000_000))
        is None
    )
    hidden = project_with(clip)
    next(t for t in hidden.timeline.tracks if t.kind == "graphics").hidden = True
    assert GraphicsRenderer.of(hidden, tmp_path, (8, 6), {}) is None


def test_the_api_takes_frames_from_the_interface(client: TestClient, tmp_path: Path) -> None:
    directory = tmp_path / "graphics_project"
    client.post("/api/projects/create", json={"directory": str(directory), "title": "G"})
    ask = client.post(
        "/api/projects/graphics/missing", json={"directory": str(directory), "keys": [KEY]}
    )
    assert ask.json() == {"missing": [KEY]}
    for index, data in enumerate([png((3, 2), (255, 0, 0, 255)), png((8, 6), (0, 0, 0, 9))]):
        put = client.put(
            "/api/projects/graphics/frame",
            params={"directory": str(directory), "key": KEY, "index": index},
            content=data,
            headers={"Content-Type": "image/png"},
        )
        assert put.status_code == 200
    bad = client.put(
        "/api/projects/graphics/frame",
        params={"directory": str(directory), "key": "zz", "index": 0},
        content=b"x",
    )
    assert bad.status_code == 400
    done = client.post(
        "/api/projects/graphics/commit",
        json={"directory": str(directory), "key": KEY, "manifest": manifest().model_dump()},
    )
    assert done.status_code == 200
    ask = client.post(
        "/api/projects/graphics/missing", json={"directory": str(directory), "keys": [KEY]}
    )
    assert ask.json() == {"missing": []}
    elsewhere = client.post(
        "/api/projects/graphics/missing", json={"directory": str(tmp_path), "keys": [KEY]}
    )
    assert elsewhere.status_code == 404


def test_an_atmosphere_loop_repeats_under_the_graphics(tmp_path: Path) -> None:
    # ADR 0103: an atmosphere layer is a loop of frames on its own track, drawn under graphics.
    loop_key = "abcdef0123456789abcdef01"
    save_picture(tmp_path, loop_key, 0, png((8, 6), (0, 255, 0, 255)))
    save_picture(tmp_path, loop_key, 1, png((8, 6), (255, 255, 0, 255)))
    loop = manifest(frames=[0, 1], pictures=[(0, 0, 8, 6), (0, 0, 8, 6)], loop=2)
    commit(tmp_path, loop_key, loop)
    with pytest.raises(ValueError, match="loop"):
        manifest(loop=2)
    bake(tmp_path)
    project = project_with(graphic())
    atmosphere = project.timeline.tracks[0].model_copy(
        update={"id": "track_atmosphere", "params": {"atmosphere": True}, "clips": []}
    )
    # Listed before the graphics track, it is still drawn under it.
    project.timeline.tracks.insert(0, atmosphere)
    atmosphere.clips.append(
        graphic(id="a1", template_id="atmo_dust", start_us=0, out_us=10_000_000, params={})
    )
    renderer = GraphicsRenderer.of(project, tmp_path, (8, 6), {"g1": KEY, "a1": loop_key})
    assert renderer is not None
    black = Image.new("RGB", (8, 6))
    assert renderer.draw(black, 0).getpixel((0, 0)) == (0, 255, 0)
    assert renderer.draw(black, 33_334).getpixel((0, 0)) == (255, 255, 0)
    # Frame 61 of the clip is frame 1 of the loop.
    assert renderer.draw(black, 61 * 33_334).getpixel((0, 0)) == (255, 255, 0)
    # The red patch of the graphic lies over the loop.
    over = renderer.draw(black, 1_000_000 + 33_334)
    assert over.getpixel((2, 1)) == (255, 0, 0)
    assert over.getpixel((7, 5)) == (255, 255, 0)
