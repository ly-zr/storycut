from __future__ import annotations

import asyncio
import io
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.pipeline import parallax
from storycut_engine.providers.base import ProviderInfo
from storycut_engine.providers.depth.depth_anything import model_input, normalized_depth


class FakeDepth:
    """Nearness grows from the top of the picture (far) to the bottom (near)."""

    info = ProviderInfo(
        id="fake_depth",
        category="depth",
        mode="local",
        name="Fake depth",
        license="MIT",
        needs_key=False,
    )

    def __init__(self) -> None:
        self.calls = 0
        self.ensured = 0

    async def ensure(self, progress: Any = None, check_cancelled: Any = None) -> None:
        self.ensured += 1

    def estimate(self, image: Image.Image) -> np.ndarray:
        self.calls += 1
        h = 40
        w = max(1, round(h * image.width / image.height))
        return np.linspace(0, 1, h, dtype=np.float32)[:, None].repeat(w, axis=1)


class FakeCtx:
    def __init__(self, params: dict[str, Any]) -> None:
        self.params = params
        self.checkpoint = None
        self.cancelled = False
        self.values: list[float] = []

    def check_cancelled(self) -> None:
        if self.cancelled:
            raise RuntimeError("cancelled")

    def progress(self, value: float, message: str | None = None) -> None:
        self.values.append(value)


def picture(width: int = 320, height: int = 200) -> bytes:
    rng = np.random.default_rng(1)
    pixels = rng.integers(0, 255, (height, width, 3), dtype=np.uint8)
    out = io.BytesIO()
    Image.fromarray(pixels).save(out, "PNG")
    return out.getvalue()


@pytest.fixture
def project(client: TestClient, tmp_path: Path) -> Path:
    folder = tmp_path / "proj"
    response = client.post("/api/projects/create", json={"directory": str(folder), "title": "T"})
    assert response.status_code == 200, response.text
    (folder / "media").mkdir(exist_ok=True)
    (folder / "media" / "pic.png").write_bytes(picture())
    return folder


def run(handler: Any, ctx: FakeCtx) -> dict[str, Any]:
    return asyncio.run(handler(ctx))


# -- geometry --------------------------------------------------------------------------------
def test_crop_box_keeps_the_frame_shape_around_the_centre() -> None:
    # A tall picture: full width, a band of the height around the centre.
    left, top, right, bottom = parallax.crop_box((1000, 2000), 16 / 9, (0.5, 0.3))
    assert (left, right) == (0.0, 1.0)
    assert (bottom - top) * 2000 == pytest.approx(1000 * 9 / 16)
    assert (top + bottom) / 2 == pytest.approx(0.3)
    # A wide picture, the centre near the edge: the box stays inside.
    left, top, right, bottom = parallax.crop_box((4000, 1000), 16 / 9, (0.98, 0.5))
    assert (top, bottom) == (0.0, 1.0)
    assert right == pytest.approx(1.0)
    assert (right - left) * 4000 == pytest.approx(1000 * 16 / 9)


@pytest.mark.parametrize(
    "pattern", ["zoom_in", "zoom_out", "pan_left", "pan_right", "pan_up", "pan_down", "drift"]
)
def test_near_layers_move_more_and_the_far_plate_stays_inside(pattern: str) -> None:
    width, height = 1920, 1080
    stage = parallax.stage_size(width, height)

    def travel(nearness: float) -> float:
        a = parallax.layer_motion(pattern, 1.5, nearness, 0.0, width, height)
        b = parallax.layer_motion(pattern, 1.5, nearness, 1.0, width, height)
        return abs(a[0] - b[0]) * width + abs(a[1] - b[1]) + abs(a[2] - b[2])

    assert travel(1.0) > travel(0.0) > 0
    for t in (0.0, 0.5, 1.0):
        scale, dx, dy = parallax.layer_motion(pattern, 1.5, 0.0, t, width, height)
        assert scale >= 1.0
        left, top, right, bottom = parallax.source_box(scale, dx, dy, width, height, stage, 0)
        assert left >= 0 and top >= 0
        assert right <= stage[0] + 1e-6 and bottom <= stage[1] + 1e-6


def test_zoom_out_is_zoom_in_backwards() -> None:
    for t in (0.0, 0.3, 1.0):
        a = parallax.layer_motion("zoom_in", 1.0, 0.7, t, 1920, 1080)
        b = parallax.layer_motion("zoom_out", 1.0, 0.7, 1.0 - t, 1920, 1080)
        assert a == pytest.approx(b)


def test_pans_go_the_way_ken_burns_goes() -> None:
    # The view travels left: the picture moves right over the clip.
    start = parallax.layer_motion("pan_left", 1.0, 0.5, 0.0, 1920, 1080)
    end = parallax.layer_motion("pan_left", 1.0, 0.5, 1.0, 1920, 1080)
    assert end[1] > start[1]
    start = parallax.layer_motion("pan_up", 1.0, 0.5, 0.0, 1920, 1080)
    end = parallax.layer_motion("pan_up", 1.0, 0.5, 1.0, 1920, 1080)
    assert end[2] > start[2]


# -- layers ----------------------------------------------------------------------------------
def test_fill_holes_takes_the_colour_around() -> None:
    rgb = np.zeros((33, 47, 3), dtype=np.float32)
    rgb[...] = (200, 100, 50)
    known = np.ones((33, 47), dtype=np.float32)
    known[10:25, 12:30] = 0
    rgb[10:25, 12:30] = 0
    filled = parallax.fill_holes(rgb, known)
    assert np.allclose(filled, (200, 100, 50), atol=1e-3)


def test_plate_keeps_the_soft_edge_and_fills_the_core() -> None:
    rgb = np.zeros((40, 40, 3), dtype=np.float32)
    rgb[:, :20] = 50
    rgb[:, 20:] = 250
    cover = np.zeros((40, 40), dtype=np.float32)
    cover[:, 20:] = 1.0
    cover[:, 18:20] = 0.5
    out = parallax.plate(rgb, cover, blur=1)
    # The soft edge keeps the picture; the covered part takes the background's colour.
    assert np.allclose(out[:, :20], rgb[:, :20])
    assert np.allclose(out[:, 30:], 50, atol=2)
    # Nothing covered: the picture as it is.
    assert parallax.plate(rgb, np.zeros_like(cover), blur=1) is rgb


def test_layers_split_by_depth_far_to_near() -> None:
    depth = np.linspace(0, 1, 90, dtype=np.float32)[:, None].repeat(160, axis=1)
    image = Image.fromarray(np.full((90, 160, 3), 128, dtype=np.uint8))
    layers = parallax.build_layers(image, depth, 3, (176, 99), 10)
    assert len(layers) == 3
    nearness = [layer.nearness for layer in layers]
    assert nearness == sorted(nearness)
    assert layers[0].image.mode == "RGB"
    assert all(layer.image.mode == "RGBA" for layer in layers[1:])
    alpha = np.asarray(layers[2].image)[..., 3]
    # The nearest layer covers the bottom of the picture, not the top.
    assert alpha[-15, 80] == 255 and alpha[15, 80] == 0


def test_a_still_frame_is_the_middle_of_the_picture() -> None:
    rng = np.random.default_rng(3)
    pixels = rng.integers(0, 255, (99, 176, 3), dtype=np.uint8)
    image = Image.fromarray(pixels)
    depth = np.linspace(0, 1, 99, dtype=np.float32)[:, None].repeat(176, axis=1)
    width, height = 160, 90
    stage = parallax.stage_size(width, height)
    layers = parallax.build_layers(image, depth, 3, stage, 8)
    frame = parallax.render_frame(layers, "drift", 1.0, 0.0, width, height, stage, 8)
    left, top = (stage[0] - width) // 2, (stage[1] - height) // 2
    expected = image.resize(stage, Image.Resampling.LANCZOS).crop(
        (left, top, left + width, top + height)
    )
    diff = np.abs(np.asarray(frame, np.float32) - np.asarray(expected, np.float32))
    # Aligned layers add up to the picture (bilinear sampling at half-pixel offsets aside).
    assert diff.mean() < 25


# -- depth model -----------------------------------------------------------------------------
def test_model_input_is_a_multiple_of_the_patch_size() -> None:
    x = model_input(Image.new("RGB", (1000, 600)))
    assert x.shape[:2] == (1, 3)
    assert x.shape[2] == 518 and x.shape[3] % 14 == 0
    panorama = model_input(Image.new("RGB", (5000, 500)))
    assert panorama.shape[3] <= 1036


def test_depth_is_scaled_to_zero_one() -> None:
    raw = np.linspace(3, 9, 1000, dtype=np.float32).reshape(20, 50)
    out = normalized_depth(raw)
    assert out.min() == 0.0 and out.max() == 1.0
    assert np.all(normalized_depth(np.full((4, 4), 2.0, np.float32)) == 0.5)


# -- the job ---------------------------------------------------------------------------------
def params(project: Path, **extra: Any) -> dict[str, Any]:
    return {
        "directory": str(project),
        "path": "media/pic.png",
        "duration_us": 600_000,
        "width": 128,
        "height": 72,
        "fps": 10,
        "pattern": "pan_right",
        **extra,
    }


def test_the_job_makes_a_clip_once(project: Path) -> None:
    import av

    depth = FakeDepth()
    handler = parallax.make_handler({"fake_depth": depth})
    ctx = FakeCtx(params(project))
    result = run(handler, ctx)
    assert result["reused"] is False
    assert result["path"].startswith("media/parallax_") and result["path"].endswith(".mp4")
    assert (result["width"], result["height"], result["frames"]) == (128, 72, 6)
    assert result["duration_us"] == 600_000
    assert result["model"] == "Fake depth"
    with av.open(str(project / result["path"])) as container:
        frames = list(container.decode(video=0))
    assert len(frames) == 6
    assert (frames[0].width, frames[0].height) == (128, 72)
    assert ctx.values[-1] == pytest.approx(1.0)
    assert depth.calls == 1 and list((project / "cache" / "depth").glob("*.npy"))

    # The same request: the same file, nothing made again.
    again = run(handler, FakeCtx(params(project)))
    assert again["reused"] is True and again["path"] == result["path"]
    # Another motion: a new clip, but the depth comes from the cache.
    other = run(handler, FakeCtx(params(project, pattern="zoom_in", strength="high")))
    assert other["path"] != result["path"]
    assert depth.calls == 1


def test_the_video_covers_the_whole_clip() -> None:
    assert parallax.frame_count(600_000, 10) == 6
    assert parallax.frame_count(610_000, 10) == 7
    assert parallax.frame_count(5_000_000, 30) == 150
    assert parallax.frame_count(1, 30) == 1


def test_odd_sizes_are_made_even(project: Path) -> None:
    result = run(parallax.make_handler({"d": FakeDepth()}), FakeCtx(params(project, width=129)))
    assert result["width"] == 128


def test_pictures_outside_the_project_are_refused(project: Path, tmp_path: Path) -> None:
    (tmp_path / "secret.png").write_bytes(picture())
    handler = parallax.make_handler({"d": FakeDepth()})
    with pytest.raises(ValueError, match="outside the project"):
        run(handler, FakeCtx(params(project, path="../secret.png")))
    with pytest.raises(ValueError, match="no picture"):
        run(handler, FakeCtx(params(project, path="media/none.png")))
