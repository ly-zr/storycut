"""Shorts (ADR 0087): the tall frame in render presets, pictures, ranking and the script."""

from __future__ import annotations

import io

from PIL import Image

from storycut_engine.pipeline.images import STYLE_TAIL_TALL, GenerateParams
from storycut_engine.pipeline.media import SearchParams, score
from storycut_engine.pipeline.writing import (
    Narration,
    chapter_prompt,
    chapter_range,
    narration_block,
    target_words,
)
from storycut_engine.providers.image.cloudflare import to_frame
from storycut_engine.render.encode import PRESETS, oriented

from .test_media import candidate


def test_presets_turn_for_a_tall_frame() -> None:
    tall = oriented(PRESETS["youtube_1080p"], (1080, 1920))
    assert (tall.width, tall.height) == (1080, 1920)
    assert tall.id == "youtube_1080p" and tall.video_kbps == PRESETS["youtube_1080p"].video_kbps
    four_k = oriented(PRESETS["youtube_4k"], (1080, 1920))
    assert (four_k.width, four_k.height) == (2160, 3840)
    # A long video keeps the preset as it is.
    assert oriented(PRESETS["youtube_1080p"], (1920, 1080)) is PRESETS["youtube_1080p"]


def _png(w: int, h: int) -> bytes:
    out = io.BytesIO()
    picture = Image.new("RGB", (w, h), "black")
    # A white band in the middle columns: it must survive the tall cut.
    picture.paste((255, 255, 255), (w // 2 - 50, 0, w // 2 + 50, h))
    picture.save(out, format="PNG")
    return out.getvalue()


def test_a_square_picture_is_cut_to_a_tall_frame() -> None:
    framed = Image.open(io.BytesIO(to_frame(_png(1024, 1024), 768, 1344)))
    assert framed.size == (768, 1344)
    middle = framed.getpixel((384, 672))
    assert isinstance(middle, tuple) and middle[0] > 200
    wide = Image.open(io.BytesIO(to_frame(_png(1024, 1024), 1344, 768)))
    assert wide.size == (1344, 768)


def test_tall_pictures_rank_first_in_a_short() -> None:
    tall = candidate("tall", 1080, 1920)
    wide = candidate("wide", 1920, 1080)

    def value(c: object, vertical: bool) -> float:
        return score(c, query_index=0, source_index=0, preferred="image", vertical=vertical)  # type: ignore[arg-type]

    assert value(tall, True) > value(wide, True)
    assert value(wide, False) > value(tall, False)
    assert SearchParams(directory="d", scenes=[{"id": "a", "queries": ["x"]}]).vertical is False


def test_generate_params_take_the_tall_frame() -> None:
    params = GenerateParams(directory="d", scenes=[{"id": "a", "prompt": "a ship"}], vertical=True)
    assert params.vertical
    assert "9:16" in STYLE_TAIL_TALL


def test_a_short_script_is_counted_in_seconds() -> None:
    short = Narration(pace="fast", format="short", duration_s=40)
    assert target_words(short) == 110
    assert chapter_range(short) == (1, 1)
    block = narration_block(short)
    assert "- duration: 40 seconds (~110 words)" in block
    assert "loops" in block
    # A long video is unchanged.
    assert "- duration: 20 minutes" in narration_block(Narration())
    prompt, words = chapter_prompt(
        {
            "topic": {"title": "T"},
            "narration": short.model_dump(),
            "concept": {"title": "C", "chapters": [{"title": "One", "beats": []}]},
            "chapter_index": 0,
        }
    )
    assert words == 110
    assert "This is the whole Short" in prompt
