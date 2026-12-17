from __future__ import annotations

import asyncio
import io
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.pipeline import cinemagraph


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


def landscape(width: int = 320, height: int = 180) -> np.ndarray:
    """Pale blue sky with texture on top, brown ground below."""
    rng = np.random.default_rng(3)
    out = np.zeros((height, width, 3), dtype=np.float32)
    out[: height // 2] = (150, 190, 235)
    out[height // 2 :] = (110, 80, 50)
    out += rng.normal(0, 18, out.shape)
    return np.clip(out, 0, 255).astype(np.uint8)


def png(rgb: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, "PNG")
    return buf.getvalue()


def test_clouds_mask_is_the_sky() -> None:
    mask = cinemagraph.find_mask(landscape(), "clouds", None)
    assert mask[:60].mean() > 0.6
    assert mask[120:].mean() < 0.05


def test_fire_needs_fire() -> None:
    with pytest.raises(cinemagraph.NothingToAnimateError):
        cinemagraph.find_mask(landscape(), "fire", None)
    rgb = landscape()
    rgb[100:170, 100:200] = (255, 140, 20)
    mask = cinemagraph.find_mask(rgb, "fire", None)
    assert mask[120:150, 120:180].mean() > 0.7
    assert mask[:40].mean() < 0.05


def test_water_falls_back_to_the_lower_band() -> None:
    mask = cinemagraph.find_mask(np.full((180, 320, 3), (200, 40, 160), np.uint8), "water", None)
    assert mask[160:].mean() > 0.6 and mask[:80].mean() < 0.01


def test_area_limits_the_mask() -> None:
    mask = cinemagraph.find_mask(landscape(), "clouds", (0.5, 0.0, 1.0, 1.0))
    assert mask[:60, :120].mean() < 0.05
    assert mask[:60, 200:].mean() > 0.6


@pytest.mark.parametrize("kind", ["clouds", "water", "fire"])
def test_loop_is_seamless_and_moves(kind: str) -> None:
    rgb = landscape()
    rgb[100:170, 100:200] = (255, 140, 20)
    mask = cinemagraph.find_mask(rgb, kind, None)
    animator = cinemagraph.Animator(rgb, mask, kind, 1.0)
    start = animator.picture(0.0)
    assert np.abs(animator.picture(1.0) - start).max() < 1e-2
    middle = animator.picture(0.37)
    assert np.abs(middle - start)[mask > mask.max() / 2].mean() > 0.5
    # Outside the mask nothing changes.
    still = mask < 0.001
    assert np.abs(middle - start)[still].max() < 1e-3


def test_camera_always_moves() -> None:
    rgb = landscape()
    animator = cinemagraph.Animator(rgb, cinemagraph.find_mask(rgb, "clouds", None), "clouds", 1.0)
    a = np.asarray(animator.frame(0.0, 0.0), dtype=np.float32)
    b = np.asarray(animator.frame(0.0, 1.0), dtype=np.float32)
    assert np.abs(a - b)[120:].mean() > 1.0


def test_job_makes_and_reuses_a_clip(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "proj"
    response = client.post("/api/projects/create", json={"directory": str(folder), "title": "T"})
    assert response.status_code == 200, response.text
    (folder / "media").mkdir(exist_ok=True)
    (folder / "media" / "pic.png").write_bytes(png(landscape()))
    params = {
        "directory": str(folder),
        "path": "media/pic.png",
        "duration_us": 1_000_000,
        "width": 160,
        "height": 90,
        "fps": 10,
        "kind": "clouds",
    }
    handler = cinemagraph.make_handler()
    first = asyncio.run(handler(FakeCtx(params)))
    assert first["reused"] is False and first["frames"] == 10
    out = folder / first["path"]
    assert out.is_file() and out.stat().st_size > 0
    second = asyncio.run(handler(FakeCtx(params)))
    assert second["reused"] is True and second["path"] == first["path"]
