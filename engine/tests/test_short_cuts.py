"""Shorts cut from a long video (ADR 0088): the moments the AI picks and the blurred background."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from storycut_engine.ffmpeg import find_tool
from storycut_engine.pipeline.shorts import PickAnswer, checked_picks, clock, pick_prompt, tenths
from storycut_engine.project.schema import Asset, AssetOrigin, Clip
from storycut_engine.render.compositor import MainTrackRenderer
from storycut_engine.render.fit import FIT_BG_DIM, fit_box

FFMPEG = find_tool("ffmpeg", None)


def test_times_are_written_the_same_way_in_both_engines() -> None:
    assert clock(0) == "0:00"
    assert clock(61_999_999) == "1:01"
    assert tenths(6_649_999) == "6.6"
    assert tenths(6_650_000) == "6.7"


def test_prompt_lists_scenes_and_the_parts_already_taken() -> None:
    prompt = pick_prompt(
        {
            "language": "en",
            "title": "Film",
            "count": 2,
            "max_s": 30,
            "scenes": [{"text": "One  two.", "start_us": 0, "end_us": 6_000_000}],
            "taken": [{"start_us": 60_000_000, "end_us": 90_000_000}],
        }
    )
    assert "1. [0:00, 6.0 s] One two." in prompt
    assert "15–30 seconds" in prompt
    assert "Shorts already, choose other ones: 1:00–1:30." in prompt


def test_picks_are_checked_against_the_scenes() -> None:
    answer = PickAnswer.model_validate(
        {
            "shorts": [
                {"first": 3, "last": 1, "title": " A  b ", "hashtags": "#war history #war"},
                {"first": 0, "last": 2},
                {"first": 2, "last": 9},
                {"first": 2, "last": 2, "hashtags": [{"x": 1}, "two words"]},
            ]
        }
    )
    picks = checked_picks(answer, scene_count=5, count=5)
    assert [(p["first"], p["last"]) for p in picks] == [(0, 2), (1, 1)]
    assert picks[0]["title"] == "A b"
    assert picks[0]["hashtags"] == ["war", "history"]
    assert picks[1]["hashtags"] == ["twowords"]
    with pytest.raises(ValueError):
        checked_picks(PickAnswer.model_validate({"shorts": [{"first": 7, "last": 8}]}), 5, 3)


def test_fit_box_spans_the_width() -> None:
    box = fit_box(1080, 1920)
    assert (box.x, box.w) == (0, 1080)
    assert box.h == pytest.approx(607.5)
    assert box.y == pytest.approx((1920 - 607.5) / 2)


@pytest.mark.skipif(FFMPEG is None, reason="needs FFmpeg")
def test_wide_picture_sits_on_its_blurred_background(tmp_path: Path) -> None:
    assert FFMPEG is not None
    (tmp_path / "media").mkdir()
    picture = Image.new("RGB", (1600, 900), (200, 40, 40))
    picture.paste((40, 40, 200), (0, 0, 400, 900))  # blue left quarter
    picture.save(tmp_path / "media" / "wide.png")
    asset = Asset(
        id="a",
        kind="image",
        path="media/wide.png",
        width=1600,
        height=900,
        origin=AssetOrigin(type="user"),
    )
    clip = Clip(id="c", asset_id="a", start_us=0, out_us=2_000_000, params={"fit": "blur"})
    w, h = 180, 320
    renderer = MainTrackRenderer(tmp_path, [clip], {"a": asset}, (w, h), 10, FFMPEG)
    frame = np.frombuffer(next(iter(renderer.frames(0, 1))), np.uint8).reshape(h, w, 3).astype(int)
    box = fit_box(w, h)
    middle = round(box.y + box.h / 2)
    # The whole picture across the width: its blue quarter on the left, red on the right.
    assert frame[middle, 5, 2] > 150 and frame[middle, 5, 0] < 80
    assert frame[middle, w - 5, 0] > 150
    # Above and below: the centre of the picture (red), blurred and darker.
    top = frame[10, w // 2]
    assert top[0] < 200 * FIT_BG_DIM + 10 and top[0] > 200 * FIT_BG_DIM - 30
    assert top[0] > top[2]
