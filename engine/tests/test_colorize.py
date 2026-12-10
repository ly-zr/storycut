from __future__ import annotations

import asyncio
import io
import zipfile
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.pipeline import restore
from storycut_engine.providers.base import ProviderInfo
from storycut_engine.providers.colorize import ddcolor
from storycut_engine.providers.colorize.ddcolor import SIZE, colorize_array, model_input
from storycut_engine.providers.colorize.lab import (
    color_spread,
    gray_of,
    lab_to_rgb,
    rgb_to_lab,
)


def warm_model(gray: np.ndarray) -> np.ndarray:
    """A stand-in model: every place gets the same warm color."""
    assert gray.shape == (1, 3, SIZE, SIZE)
    # The model is given a gray picture.
    assert np.allclose(gray[0, 0], gray[0, 1], atol=0.01)
    assert np.allclose(gray[0, 1], gray[0, 2], atol=0.01)
    ab = np.empty((1, 2, SIZE, SIZE), dtype=np.float32)
    ab[0, 0], ab[0, 1] = 20.0, 30.0
    return ab


class FakeColorizer:
    info = ProviderInfo(
        id="fake_colorize",
        category="colorize",
        mode="local",
        name="Fake colorize",
        license="MIT",
        needs_key=False,
    )

    def __init__(self) -> None:
        self.calls = 0

    async def ensure(self, progress: Any = None, check_cancelled: Any = None) -> None:
        if progress:
            progress(1.0, "fake")

    def colorize(self, image: Image.Image) -> Image.Image:
        self.calls += 1
        pixels = np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0
        out = colorize_array(pixels, warm_model)
        return Image.fromarray((out * 255).round().astype(np.uint8))


class FakeCtx:
    def __init__(self, params: dict[str, Any]) -> None:
        self.params = params
        self.checkpoint = None
        self.values: list[float] = []

    def check_cancelled(self) -> None:
        pass

    def progress(self, value: float, message: str | None = None) -> None:
        self.values.append(value)


def gray_picture(width: int, height: int) -> np.ndarray:
    rng = np.random.default_rng(3)
    gray = rng.integers(0, 255, (height, width, 1), dtype=np.uint8)
    return np.repeat(gray, 3, axis=-1)


def color_picture(width: int, height: int) -> np.ndarray:
    out = np.zeros((height, width, 3), dtype=np.uint8)
    out[:, : width // 3] = (200, 40, 40)
    out[:, width // 3 : 2 * width // 3] = (40, 160, 60)
    out[:, 2 * width // 3 :] = (40, 60, 200)
    return out


def sepia_picture(width: int, height: int) -> np.ndarray:
    gray = gray_picture(width, height)[..., :1].astype(np.float32) / 255.0
    sepia = np.clip(gray * np.array([1.07, 0.74, 0.43]) + np.array([0.0, 0.05, 0.08]), 0, 1)
    return (sepia * 255).round().astype(np.uint8)


def save(pixels: np.ndarray) -> bytes:
    out = io.BytesIO()
    Image.fromarray(pixels).save(out, "PNG")
    return out.getvalue()


@pytest.fixture
def project(client: TestClient, tmp_path: Path) -> Path:
    folder = tmp_path / "proj"
    response = client.post("/api/projects/create", json={"directory": str(folder), "title": "T"})
    assert response.status_code == 200, response.text
    (folder / "media").mkdir(exist_ok=True)
    (folder / "media" / "gray.png").write_bytes(save(gray_picture(120, 90)))
    (folder / "media" / "sepia.png").write_bytes(save(sepia_picture(120, 90)))
    (folder / "media" / "color.png").write_bytes(save(color_picture(120, 90)))
    return folder


def run(handler: Any, project: Path, path: str) -> dict[str, Any]:
    ctx = FakeCtx({"directory": str(project), "path": path})
    result = asyncio.run(handler(ctx))
    assert ctx.values[-1] == pytest.approx(1.0)
    return result


# -- Lab -------------------------------------------------------------------------------------
def test_lab_goes_there_and_back() -> None:
    rng = np.random.default_rng(1)
    rgb = rng.random((20, 30, 3), dtype=np.float32)
    assert np.allclose(lab_to_rgb(rgb_to_lab(rgb)), rgb, atol=1e-3)
    white = rgb_to_lab(np.ones((1, 1, 3), dtype=np.float32))[0, 0]
    assert white == pytest.approx([100, 0, 0], abs=0.05)


def test_the_gray_picture_keeps_the_lightness() -> None:
    rgb = color_picture(30, 10).astype(np.float32) / 255.0
    lab = rgb_to_lab(rgb)
    gray = gray_of(lab)
    assert np.allclose(gray[..., 0], gray[..., 1], atol=1e-3)
    assert np.allclose(rgb_to_lab(gray)[..., 0], lab[..., 0], atol=0.05)


def test_the_spread_tells_color_from_toned_photos() -> None:
    def spread(pixels: np.ndarray) -> float:
        return color_spread(rgb_to_lab(pixels.astype(np.float32) / 255.0))

    assert spread(gray_picture(60, 40)) < 0.5
    assert spread(sepia_picture(60, 40)) < restore.COLORFUL / 2
    assert spread(color_picture(60, 40)) > restore.COLORFUL * 3


# -- the model's input and answer ------------------------------------------------------------
def test_colors_join_the_pictures_own_lightness() -> None:
    rgb = gray_picture(70, 50).astype(np.float32) / 255.0
    out = colorize_array(rgb, warm_model)
    assert out.shape == rgb.shape
    lab = rgb_to_lab(out)
    # Lightness stays where colors fit into sRGB; the colors are the model's.
    middle = (lab[..., 0] > 30) & (lab[..., 0] < 80)
    assert np.allclose(lab[..., 0][middle], rgb_to_lab(rgb)[..., 0][middle], atol=1.0)
    assert np.median(lab[..., 1][middle]) == pytest.approx(20, abs=2)
    assert np.median(lab[..., 2][middle]) == pytest.approx(30, abs=2)


def test_the_model_sees_a_256_square() -> None:
    lab = rgb_to_lab(color_picture(300, 100).astype(np.float32) / 255.0)
    x = model_input(lab)
    assert x.shape == (1, 3, SIZE, SIZE) and x.dtype == np.float32
    assert x.min() >= 0.0 and x.max() <= 1.0


# -- the job ---------------------------------------------------------------------------------
@pytest.mark.parametrize("path", ["media/gray.png", "media/sepia.png"])
def test_the_job_colors_a_picture_once(project: Path, path: str) -> None:
    model = FakeColorizer()
    handler = restore.make_colorize_handler({"fake": model})
    result = run(handler, project, path)
    assert result["needed"] is True and result["reused"] is False
    assert result["path"].startswith("media/colorized_") and result["path"].endswith(".jpg")
    assert (result["width"], result["height"]) == (120, 90)
    with Image.open(project / result["path"]) as made:
        assert made.size == (120, 90)
        assert restore.picture_spread(made) >= 0
        # Warm now: red above blue.
        pixels = np.asarray(made.convert("RGB"), dtype=np.float32)
        assert pixels[..., 0].mean() > pixels[..., 2].mean() + 10
    again = run(handler, project, path)
    assert again["reused"] is True and again["path"] == result["path"]
    assert model.calls == 1


def test_a_color_picture_is_left_alone(project: Path) -> None:
    model = FakeColorizer()
    result = run(restore.make_colorize_handler({"fake": model}), project, "media/color.png")
    assert result["needed"] is False
    assert result["spread"] > restore.COLORFUL
    assert "path" not in result
    assert model.calls == 0


def test_pictures_outside_the_project_are_refused(project: Path, tmp_path: Path) -> None:
    (tmp_path / "secret.png").write_bytes(save(gray_picture(20, 20)))
    handler = restore.make_colorize_handler({"fake": FakeColorizer()})
    with pytest.raises(ValueError, match="outside the project"):
        asyncio.run(handler(FakeCtx({"directory": str(project), "path": "../secret.png"})))


def test_the_job_is_registered(client: TestClient, project: Path) -> None:
    response = client.post(
        "/api/jobs",
        json={"kind": "image.colorize", "params": {"directory": str(project), "path": "x"}},
    )
    assert response.status_code == 200, response.text


# -- model files -----------------------------------------------------------------------------
def test_the_archive_is_unpacked_by_file_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ddcolor, "FILES", {"ddcolor.onnx": 100, "ddcolor.data": 300})
    archive = tmp_path / "pack.zip"
    with zipfile.ZipFile(archive, "w") as pack:
        pack.writestr("ddcolor-onnx-float/labels.txt", b"tench")
        for name, size in ddcolor.FILES.items():
            pack.writestr(f"ddcolor-onnx-float/ddcolor_onnx/{name}", b"x" * size)
    model = ddcolor.DDColor(None, tmp_path)  # type: ignore[arg-type]
    model._folder.mkdir(parents=True)
    assert set(model.missing()) == set(ddcolor.FILES)
    model._unpack(archive)
    assert model.missing() == []


def test_a_wrong_archive_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ddcolor, "FILES", {"ddcolor.onnx": 100, "ddcolor.data": 300})
    archive = tmp_path / "pack.zip"
    with zipfile.ZipFile(archive, "w") as pack:
        pack.writestr("ddcolor.onnx", b"x" * 100)
    model = ddcolor.DDColor(None, tmp_path)  # type: ignore[arg-type]
    model._folder.mkdir(parents=True)
    with pytest.raises(Exception, match=r"ddcolor\.data is not in the archive"):
        model._unpack(archive)
