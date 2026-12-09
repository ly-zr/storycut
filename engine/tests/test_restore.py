from __future__ import annotations

import asyncio
import io
import itertools
import zipfile
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.pipeline import restore
from storycut_engine.providers.base import ProviderInfo
from storycut_engine.providers.upscale import real_esrgan
from storycut_engine.providers.upscale.real_esrgan import (
    TILE,
    blend_weights,
    tile_starts,
    upscale_array,
)


def nearest4(tile: np.ndarray) -> np.ndarray:
    """A stand-in model: each pixel becomes a 4x4 block."""
    return tile.repeat(4, axis=2).repeat(4, axis=3)


class FakeUpscaler:
    info = ProviderInfo(
        id="fake_upscale",
        category="upscale",
        mode="local",
        name="Fake upscale",
        license="MIT",
        needs_key=False,
    )
    scale = 4

    def __init__(self) -> None:
        self.calls = 0

    async def ensure(self, progress: Any = None, check_cancelled: Any = None) -> None:
        pass

    def upscale(self, image: Image.Image, report: Any = None, stop: Any = None) -> Image.Image:
        self.calls += 1
        pixels = np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0
        out = upscale_array(pixels, nearest4, report, stop)
        return Image.fromarray((out * 255).round().astype(np.uint8))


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


def picture(width: int, height: int) -> bytes:
    rng = np.random.default_rng(2)
    out = io.BytesIO()
    Image.fromarray(rng.integers(0, 255, (height, width, 3), dtype=np.uint8)).save(out, "PNG")
    return out.getvalue()


@pytest.fixture
def project(client: TestClient, tmp_path: Path) -> Path:
    folder = tmp_path / "proj"
    response = client.post("/api/projects/create", json={"directory": str(folder), "title": "T"})
    assert response.status_code == 200, response.text
    (folder / "media").mkdir(exist_ok=True)
    (folder / "media" / "small.png").write_bytes(picture(200, 150))
    (folder / "media" / "large.png").write_bytes(picture(400, 300))
    return folder


def params(project: Path, **extra: Any) -> dict[str, Any]:
    return {
        "directory": str(project),
        "path": "media/small.png",
        "width": 320,
        "height": 180,
        **extra,
    }


def run(handler: Any, ctx: FakeCtx) -> dict[str, Any]:
    return asyncio.run(handler(ctx))


# -- tiles -----------------------------------------------------------------------------------
def test_tiles_cover_the_side_and_overlap() -> None:
    assert tile_starts(100) == [0]
    assert tile_starts(TILE) == [0]
    starts = tile_starts(300)
    assert starts[0] == 0 and starts[-1] + TILE == 300
    assert all(b - a <= TILE - 2 * real_esrgan.OVERLAP for a, b in itertools.pairwise(starts))


def test_blend_weights_fall_towards_the_edges() -> None:
    w = blend_weights(64, 16)
    assert w[32] == 1.0 and w[0] < w[8] < w[16]
    assert w.min() > 0


@pytest.mark.parametrize("size", [(37, 21), (128, 128), (300, 170), (129, 400)])
def test_tiles_blend_back_into_the_whole_picture(size: tuple[int, int]) -> None:
    width, height = size
    rng = np.random.default_rng(5)
    pixels = rng.random((height, width, 3), dtype=np.float32)
    values: list[float] = []
    out = upscale_array(pixels, nearest4, lambda v, _m: values.append(v))
    assert out.shape == (height * 4, width * 4, 3)
    assert np.allclose(out, pixels.repeat(4, axis=0).repeat(4, axis=1), atol=1e-5)
    assert values[-1] == 1.0


def test_tiles_stop_when_asked() -> None:
    pixels = np.zeros((300, 300, 3), dtype=np.float32)
    with pytest.raises(real_esrgan.UpscaleCancelledError):
        upscale_array(pixels, nearest4, stop=lambda: True)


# -- sizes -----------------------------------------------------------------------------------
def test_the_wanted_size_fills_the_frame_at_the_zoom() -> None:
    # 640x480 in a 1920x1080 frame: the width needs 3x, the height 2.25x.
    assert restore.wanted_factor((640, 480), (1920, 1080), 1.0) == pytest.approx(3.0)
    assert restore.wanted_factor((640, 480), (1920, 1080), 1.2) == pytest.approx(3.6)
    # At most what the model gives.
    assert restore.target_size((300, 200), 6.0, 4) == (1200, 800)
    assert restore.target_size((300, 200), 2.5, 4) == (750, 500)


# -- the job ---------------------------------------------------------------------------------
def test_the_job_makes_a_larger_picture_once(project: Path) -> None:
    model = FakeUpscaler()
    handler = restore.make_handler({"fake": model})
    ctx = FakeCtx(params(project, zoom=1.2))
    result = run(handler, ctx)
    assert result["needed"] is True and result["reused"] is False
    assert result["path"].startswith("media/upscaled_") and result["path"].endswith(".jpg")
    # 200x150 → frame 320x180 at zoom 1.2: 1.92x.
    assert (result["width"], result["height"]) == (384, 288)
    assert result["from"] == [200, 150]
    assert result["factor"] == pytest.approx(1.92)
    with Image.open(project / result["path"]) as made:
        assert made.size == (384, 288)
    assert ctx.values[-1] == pytest.approx(1.0)
    again = run(handler, FakeCtx(params(project, zoom=1.2)))
    assert again["reused"] is True and again["path"] == result["path"]
    assert model.calls == 1


def test_a_large_enough_picture_is_left_alone(project: Path) -> None:
    model = FakeUpscaler()
    result = run(
        restore.make_handler({"fake": model}), FakeCtx(params(project, path="media/large.png"))
    )
    assert result["needed"] is False
    assert "path" not in result
    assert model.calls == 0


def test_pictures_outside_the_project_are_refused(project: Path, tmp_path: Path) -> None:
    (tmp_path / "secret.png").write_bytes(picture(50, 50))
    handler = restore.make_handler({"fake": FakeUpscaler()})
    with pytest.raises(ValueError, match="outside the project"):
        run(handler, FakeCtx(params(project, path="../secret.png")))


# -- model files -----------------------------------------------------------------------------
def test_the_archive_is_unpacked_by_file_names(tmp_path: Path) -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, size in real_esrgan.FILES.items():
            archive.writestr(f"pack/inner/{name}", b"x" * size)
    model = real_esrgan.RealEsrgan(None, tmp_path)  # type: ignore[arg-type]
    assert set(model.missing()) == set(real_esrgan.FILES)
    model._unpack(buffer.getvalue())
    assert model.missing() == []
