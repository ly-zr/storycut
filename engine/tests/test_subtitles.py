from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from storycut_engine.project.schema import Clip, Project, Track
from storycut_engine.render import export as export_module
from storycut_engine.render.compositor import MainTrackRenderer
from storycut_engine.render.export import ExportParams, export, plan_parts
from storycut_engine.render.subtitles import (
    FONT_DIR,
    FONT_FILES,
    SubtitleRenderer,
    layout_cue,
    normalize_style,
    spoken_index,
    to_srt,
)
from tests.test_render import FFMPEG, _project, needs_ffmpeg

PARITY = Path(__file__).parent / "fixtures" / "subtitle_parity.json"


def _parity() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(PARITY.read_text("utf-8"))
    return data


def fake_measure(text: str, px: int) -> float:
    """The test font of subtitles.test.ts: every character is half the size wide."""
    return len(text) * px * 0.5


def _cue(clip_id: str, start: int, end: int, text: str, words: list[Any] | None = None) -> Clip:
    return Clip(
        id=clip_id,
        template_id="subtitle",
        start_us=start,
        out_us=end - start,
        params={"text": text, "words": words or []},
    )


# -- parity with the TypeScript preview -------------------------------------------------------


def test_styles_match_the_preview() -> None:
    for case in _parity()["styles"]:
        assert asdict(normalize_style(case["raw"])) == case["style"]


def test_layouts_match_the_preview() -> None:
    for case in _parity()["layouts"]:
        style = normalize_style(case["style"])
        w, h = case["size"]
        got = layout_cue(case["text"], style, w, h, fake_measure)
        want = case["layout"]
        assert got is not None
        assert got.font_px == want["fontPx"]
        assert got.stroke == pytest.approx(want["stroke"])
        flat = [v for box in want["boxes"] for v in box]
        assert [v for box in got.boxes for v in box] == pytest.approx(flat)
        assert len(got.lines) == len(want["lines"])
        for line, expected in zip(got.lines, want["lines"], strict=True):
            assert line.text == expected["text"]
            assert line.baseline == expected["baseline"]
            assert line.x == pytest.approx(expected["x"])
            assert line.width == pytest.approx(expected["width"])
            assert [(p.text, p.x, p.width) for p in line.words] == [
                (p["text"], pytest.approx(p["x"]), pytest.approx(p["width"]))
                for p in expected["words"]
            ]


def test_srt_and_spoken_word_match_the_preview() -> None:
    data = _parity()
    project = Project(title="SRT")
    project.timeline.tracks = [Track.model_validate(t) for t in data["srt"]["tracks"]]
    assert to_srt(project) == data["srt"]["text"]
    for case in data["spoken"]:
        assert spoken_index(Clip.model_validate(case["clip"]), case["source_us"]) == case["index"]


def test_the_fonts_are_bundled() -> None:
    for name in FONT_FILES.values():
        assert (FONT_DIR / name).stat().st_size > 100_000
    assert (FONT_DIR / "OFL.txt").is_file()


# -- drawing ---------------------------------------------------------------------------------


def _bright(image: Image.Image, color: tuple[int, int, int]) -> int:
    pixels = np.asarray(image).astype(int)
    return int((np.abs(pixels - np.array(color)).sum(axis=2) < 40).sum())


def test_cues_are_drawn_with_style_highlight_and_fade() -> None:
    words = [
        {"text": "Москва", "start_us": 0, "end_us": 500_000},
        {"text": "основана", "start_us": 500_000, "end_us": 1_000_000},
    ]
    cue = _cue("c", 1_000_000, 3_000_000, "Москва основана", words)
    cue.fade_out_us = 1_000_000
    black = Image.new("RGB", (640, 360))
    style = normalize_style({"highlight": True, "highlight_color": "#ff0000"})
    renderer = SubtitleRenderer([cue], style, (640, 360))
    assert renderer.draw(black, 500_000) is black  # nothing on screen yet
    first = renderer.draw(black, 1_200_000)
    assert black.getbbox() is None  # the input frame is not changed
    box = first.getbbox()
    assert box is not None and box[1] > 360 * 0.7  # near the bottom
    assert _bright(first, (255, 255, 255)) > 200 and _bright(first, (255, 0, 0)) > 100
    # The first word is red at first, the second later.
    later = renderer.draw(black, 1_700_000)
    red_x = lambda im: np.argwhere(np.asarray(im)[:, :, 0] - np.asarray(im)[:, :, 1] > 150)[:, 1]  # noqa: E731
    assert red_x(later).mean() > red_x(first).mean()
    # Fading out: dimmer.
    assert np.asarray(renderer.draw(black, 2_800_000)).max() < 120
    # A plate and the top position.
    boxed = SubtitleRenderer([cue], normalize_style({"box": True, "box_color": "#0000ff",
                                                     "position": "top"}), (640, 360))  # fmt: skip
    framed = boxed.draw(black, 1_200_000)
    plate = np.argwhere(np.asarray(framed)[:, :, 2] > 100)
    assert plate.size and plate[:, 0].max() < 360 * 0.3


def test_hidden_or_empty_tracks_draw_nothing() -> None:
    project = Project(title="S")
    track = next(t for t in project.timeline.tracks if t.kind == "subtitles")
    assert SubtitleRenderer.of(project, (640, 360)) is None
    track.clips = [_cue("c", 0, 1_000_000, "Привет")]
    assert SubtitleRenderer.of(project, (640, 360)) is not None
    track.hidden = True
    assert SubtitleRenderer.of(project, (640, 360)) is None
    # SRT is written from the track even when it is not burned in.
    assert to_srt(project) == "1\n00:00:00,000 --> 00:00:01,000\nПривет\n\n"


def _add_subtitles(project: Project, folder: Path) -> None:
    from storycut_engine.project.store import PROJECT_FILE

    track = next(t for t in project.timeline.tracks if t.kind == "subtitles")
    track.clips = [
        _cue("s1", 200_000, 1_500_000, "Первая реплика"),
        _cue("s2", 2_600_000, 3_800_000, "Вторая"),
    ]
    track.params = {
        "style": {"preset": "boxed", "box": True, "box_color": "#00ff00", "box_opacity": 1}
    }
    (folder / PROJECT_FILE).write_text(project.model_dump_json(), encoding="utf-8")


@needs_ffmpeg
def test_frames_get_the_subtitles(tmp_path: Path) -> None:
    project = _project(tmp_path)
    _add_subtitles(project, tmp_path)
    assert FFMPEG is not None
    subtitles = SubtitleRenderer.of(project, (320, 180))
    clips = export_module.main_clips(project)
    renderer = MainTrackRenderer(
        tmp_path, clips, project.assets, (320, 180), 10, FFMPEG, subtitles=subtitles
    )
    frames = [np.frombuffer(f, np.uint8).reshape(180, 320, 3) for f in renderer.frames(0, 40)]
    green = [
        int(((f[:, :, 1] > 200) & (f[:, :, 0] < 60) & (f[:, :, 2] < 60)).sum()) for f in frames
    ]
    assert green[0] == 0 and green[5] > 100 and green[20] == 0 and green[30] > 50
    # A subtitle change re-renders only the parts it is in.
    preset = export_module.PRESETS["draft_720p"]
    cache = tmp_path / "cache"
    before = plan_parts(tmp_path, project, clips, preset, "libx264", 4_000_000, cache, subtitles)
    plain = plan_parts(tmp_path, project, clips, preset, "libx264", 4_000_000, cache)
    assert before[0].path != plain[0].path


@needs_ffmpeg
def test_export_writes_srt(tmp_path: Path) -> None:
    project = _project(tmp_path)
    _add_subtitles(project, tmp_path)
    params = ExportParams(directory=str(tmp_path), preset="draft_720p", encoder="libx264")
    result = export(tmp_path, params, None, lambda *_: None, lambda: False)
    assert result["subtitles_path"] == "renders/Render test/Render test_draft.srt"
    srt = (tmp_path / result["subtitles_path"]).read_bytes().decode("utf-8")
    assert srt.startswith("1\n00:00:00,200 --> 00:00:01,500\nПервая реплика\n\n2\n")


def test_every_subtitle_font_is_shipped() -> None:
    from storycut_engine.render.subtitles import FONT_DIR, FONT_FILES

    for name in FONT_FILES.values():
        assert (FONT_DIR / name).is_file(), name
