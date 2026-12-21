"""Pure parts of frame composition on the GPU (ADR 0122)."""

from __future__ import annotations

import numpy as np
import pytest

from storycut_engine.render import gpu_compose
from storycut_engine.render.geometry import Rect
from storycut_engine.render.gpu_compose import clamped_box, source_axis


def test_source_axis_maps_pixel_centers_like_pil_box() -> None:
    # Output 4 pixels over source span 10..30 of a 40-pixel picture.
    axis = source_axis(10, 20, 40, 4)
    centers = (axis + 1) * 40 / 2
    assert np.allclose(centers, [12.5, 17.5, 22.5, 27.5])


def test_source_axis_whole_picture_is_identity() -> None:
    axis = source_axis(0, 8, 8, 8)
    assert np.allclose(axis, (np.arange(8) + 0.5) * 2 / 8 - 1)


def test_clamped_box_keeps_window_inside_picture() -> None:
    assert clamped_box(Rect(-5, 2, 50, 10), 40, 20) == (0.0, 2.0, 40.0, 10.0)


def test_switch_turns_path_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(gpu_compose.ENV_SWITCH, "0")
    gpu_compose.gpu_compose_problem.cache_clear()
    try:
        assert "turned off" in (gpu_compose.gpu_compose_problem() or "")
        assert gpu_compose.gpu_compositor((64, 36)) is None
    finally:
        gpu_compose.gpu_compose_problem.cache_clear()
