"""Subtitles burned into the frames, drawn the way the preview draws them (ADR 0016).

A port of the style, layout and drawing of app/src/lib/subtitles.ts: the same fonts (PT Sans
and PT Serif Bold, files in fonts/ — the app has copies of the same files), the same line
positions, plates, outline and karaoke highlight. Line breaks are part of the cue's text, so
only the letters themselves are set by different engines (FreeType here, the browser there).
What both compute is checked against tests/fixtures/subtitle_parity.json.
"""

from __future__ import annotations

import math
import re
import threading
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from ..project.schema import Clip, Project, Track
from .geometry import clip_end, clips_at, fade_at, source_time

SUBTITLE_TEMPLATE = "subtitle"
FONT_DIR = Path(__file__).parent / "fonts"
FONT_FILES = {
    "sans": "PTSans-Bold.ttf",
    "serif": "PTSerif-Bold.ttf",
    "roboto": "Roboto-Bold.ttf",
    "montserrat": "Montserrat-Bold.ttf",
    "noto": "NotoSans-Bold.ttf",
    "opensans": "OpenSans-Bold.ttf",
}

SAFE_WIDTH = 0.9
LINE_HEIGHT = 1.25
BOX_PAD_X = 0.4
BOX_PAD_Y = 0.15
BASELINE = 0.35
MAX_CACHED = 24

Measure = Callable[[str, int], float]


def js_round(value: float) -> int:
    """Math.round of JavaScript (halves go up), which the layout uses."""
    return math.floor(value + 0.5)


@dataclass(frozen=True)
class SubtitleStyle:
    preset: str = "classic"
    font: str = "sans"
    size: float = 0.055
    color: str = "#ffffff"
    outline: float = 0.08
    outline_color: str = "#000000"
    box: bool = False
    box_color: str = "#000000"
    box_opacity: float = 0.6
    position: str = "bottom"
    margin: float = 0.07
    highlight: bool = False
    highlight_color: str = "#ffd23f"
    uppercase: bool = False
    max_chars: int = 42


DEFAULT_STYLE = SubtitleStyle()
PRESETS = ("classic", "boxed", "yellow", "karaoke", "documentary", "bold", "shorts")
LIMITS: dict[str, tuple[float, float]] = {
    "size": (0.02, 0.12),
    "outline": (0.0, 0.25),
    "box_opacity": (0.0, 1.0),
    "margin": (0.0, 0.4),
    "max_chars": (16, 80),
}
_COLOR = re.compile(r"^#[0-9a-f]{6}$")


def normalize_style(raw: Any) -> SubtitleStyle:
    """A valid style from whatever the project holds (subtitles.ts `normalizeStyle`)."""
    o: dict[str, Any] = raw if isinstance(raw, dict) else {}

    def num(key: str) -> float:
        v = o.get(key)
        lo, hi = LIMITS[key]
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
            return float(min(hi, max(lo, v)))
        return float(getattr(DEFAULT_STYLE, key))

    def color(key: str) -> str:
        v = o.get(key)
        v = v.lower() if isinstance(v, str) else ""
        return v if _COLOR.match(v) else str(getattr(DEFAULT_STYLE, key))

    def flag(key: str) -> bool:
        v = o.get(key)
        return v if isinstance(v, bool) else bool(getattr(DEFAULT_STYLE, key))

    preset = o.get("preset")
    position = o.get("position")
    return SubtitleStyle(
        preset=preset if isinstance(preset, str) and (preset in PRESETS or preset == "custom")
        else DEFAULT_STYLE.preset,
        font=str(o.get("font")) if o.get("font") in FONT_FILES else "sans",
        size=num("size"),
        color=color("color"),
        outline=num("outline"),
        outline_color=color("outline_color"),
        box=flag("box"),
        box_color=color("box_color"),
        box_opacity=num("box_opacity"),
        position=position if position in ("top", "middle") else "bottom",
        margin=num("margin"),
        highlight=flag("highlight"),
        highlight_color=color("highlight_color"),
        uppercase=flag("uppercase"),
        max_chars=js_round(num("max_chars")),
    )  # fmt: skip


def style_dict(style: SubtitleStyle) -> dict[str, Any]:
    return asdict(style)


# -- text ------------------------------------------------------------------------------------


def words_of(text: str) -> list[str]:
    return text.split()


def lines_of(text: str) -> list[str]:
    lines = (" ".join(line.split()) for line in text.split("\n"))
    return [line for line in lines if line]


@dataclass(frozen=True)
class Word:
    text: str
    start_us: int
    end_us: int


def subtitle_params(clip: Clip) -> tuple[str, list[Word]]:
    text = clip.params.get("text")
    raw = clip.params.get("words")
    words: list[Word] = []
    if isinstance(raw, list):
        for w in raw:
            if not isinstance(w, dict):
                continue
            t, s, e = w.get("text"), w.get("start_us"), w.get("end_us")
            if isinstance(t, str) and isinstance(s, (int, float)) and isinstance(e, (int, float)):
                words.append(Word(t, int(s), int(e)))
    return (text if isinstance(text, str) else ""), words


def is_subtitle(clip: Clip) -> bool:
    return clip.template_id == SUBTITLE_TEMPLATE


def spoken_index(clip: Clip, source_us: float) -> int:
    """Index of the word being spoken (subtitles.ts `spokenIndex`); -1 before the first."""
    text, words = subtitle_params(clip)
    if not words or len(words) != len(words_of(text)):
        return -1
    found = -1
    for i, w in enumerate(words):
        if w.start_us <= source_us:
            found = i
    return found


# -- layout ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class PlacedWord:
    text: str
    x: float
    width: float


@dataclass(frozen=True)
class LineLayout:
    text: str
    x: float
    baseline: int
    width: float
    words: list[PlacedWord]


@dataclass(frozen=True)
class CueLayout:
    font_px: int
    stroke: float
    lines: list[LineLayout]
    boxes: list[tuple[float, int, float, int]]


def _shown(text: str, style: SubtitleStyle) -> str:
    return text.upper() if style.uppercase else text


def layout_cue(
    text: str, style: SubtitleStyle, w: int, h: int, measure: Measure
) -> CueLayout | None:
    """Where the lines of a cue go on a w-by-h frame (subtitles.ts `layoutCue`)."""
    lines = lines_of(_shown(text, style))
    if not lines:
        return None
    font_px = js_round(style.size * h)
    pad_share = 2 * BOX_PAD_X if style.box else 0.0
    widest = max(measure(line, font_px) for line in lines)
    need = widest + pad_share * font_px
    if need > w * SAFE_WIDTH:
        font_px = max(8, math.floor(font_px * w * SAFE_WIDTH / need))
    line_h = js_round(font_px * LINE_HEIGHT)
    pad_x = js_round(font_px * BOX_PAD_X) if style.box else 0
    pad_y = js_round(font_px * BOX_PAD_Y) if style.box else 0
    block_h = len(lines) * line_h + 2 * pad_y
    if style.position == "top":
        top = js_round(style.margin * h)
    elif style.position == "middle":
        top = js_round((h - block_h) / 2)
    else:
        top = h - js_round(style.margin * h) - block_h
    out: list[LineLayout] = []
    boxes: list[tuple[float, int, float, int]] = []
    for i, line in enumerate(lines):
        width = measure(line, font_px)
        x = (w - width) / 2
        line_top = top + pad_y + i * line_h
        placed: list[PlacedWord] = []
        prefix = ""
        for j, word in enumerate(words_of(line)):
            at = x + (measure(prefix + " ", font_px) if j else 0.0)
            prefix = f"{prefix} {word}" if j else word
            placed.append(PlacedWord(word, at, measure(word, font_px)))
        baseline = line_top + js_round(line_h / 2 + font_px * BASELINE)
        out.append(LineLayout(line, x, baseline, width, placed))
        if style.box:
            y0 = line_top - (pad_y if i == 0 else 0)
            y1 = line_top + line_h + (pad_y if i == len(lines) - 1 else 0)
            boxes.append((x - pad_x, y0, width + 2 * pad_x, y1 - y0))
    return CueLayout(font_px, style.outline * font_px, out, boxes)


# -- SRT -------------------------------------------------------------------------------------


def _srt_time(us: int) -> str:
    ms = js_round(us / 1000)
    return f"{ms // 3_600_000:02d}:{ms // 60_000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def subtitle_track(project: Project) -> Track | None:
    return next((t for t in project.timeline.tracks if t.kind == "subtitles"), None)


def to_srt(project: Project) -> str:
    """The subtitles track as SRT (subtitles.ts `toSrt`)."""
    track = subtitle_track(project)
    clips = sorted((c for c in (track.clips if track else []) if is_subtitle(c)),
                   key=lambda c: c.start_us)  # fmt: skip
    parts: list[str] = []
    for clip in clips:
        lines = lines_of(subtitle_params(clip)[0])
        if not lines:
            continue
        n = len(parts) + 1
        times = f"{_srt_time(clip.start_us)} --> {_srt_time(clip_end(clip))}"
        parts.append(f"{n}\n{times}\n" + "\n".join(lines) + "\n\n")
    return "".join(parts)


# -- drawing ---------------------------------------------------------------------------------


def _alpha_lut(alpha: float) -> list[int]:
    return [js_round(v * alpha) for v in range(256)]


def _rgb(color: str) -> tuple[int, int, int]:
    return int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)


class SubtitleRenderer:
    """Draws the cues of the subtitles track over frames of the given size."""

    def __init__(self, clips: list[Clip], style: SubtitleStyle, size: tuple[int, int]) -> None:
        self.clips = sorted((c for c in clips if is_subtitle(c)), key=lambda c: c.start_us)
        self.style = style
        self.w, self.h = size
        self._fonts: dict[int, ImageFont.FreeTypeFont] = {}
        self._cache: OrderedDict[tuple[str, str, int], tuple[tuple[int, int], Image.Image]]
        self._cache = OrderedDict()
        self._lock = threading.Lock()

    @classmethod
    def of(cls, project: Project, size: tuple[int, int]) -> SubtitleRenderer | None:
        """The renderer of a project's subtitles, or None when there is nothing to burn in."""
        track = subtitle_track(project)
        if track is None or track.hidden:
            return None
        renderer = cls(track.clips, normalize_style(track.params.get("style")), size)
        return renderer if renderer.clips else None

    def key(self, t0: int, t1: int) -> dict[str, Any] | None:
        """What the frames t0..t1 show of the subtitles: for the cache key of a render part."""
        shown = [c for c in self.clips if c.start_us < t1 and clip_end(c) > t0]
        if not shown:
            return None
        return {
            "style": style_dict(self.style),
            "clips": [c.model_dump(mode="json") for c in shown],
            "fonts": FONT_FILES[self.style.font],
        }

    def font(self, px: int) -> ImageFont.FreeTypeFont:
        found = self._fonts.get(px)
        if found is None:
            found = ImageFont.truetype(str(FONT_DIR / FONT_FILES[self.style.font]), px)
            self._fonts[px] = found
        return found

    def measure(self, text: str, px: int) -> float:
        return float(self.font(px).getlength(text))

    def _overlay(self, clip: Clip, highlight: int) -> tuple[tuple[int, int], Image.Image] | None:
        """The cue drawn on transparency, cropped to what it covers."""
        text = subtitle_params(clip)[0]
        key = (clip.id, text, highlight)
        found = self._cache.get(key)
        if found is not None:
            self._cache.move_to_end(key)
            return found
        style = self.style
        layout = layout_cue(text, style, self.w, self.h, self.measure)
        if layout is None:
            return None
        image = Image.new("RGBA", (self.w, self.h), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image, "RGBA")
        if layout.boxes:
            fill = (*_rgb(style.box_color), js_round(style.box_opacity * 255))
            for x, y, bw, bh in layout.boxes:
                draw.rectangle((x, y, x + bw - 1, y + bh - 1), fill=fill)
        font = self.font(layout.font_px)
        index = 0
        for line in layout.lines:
            draw.text(
                (line.x, line.baseline), line.text, font=font, anchor="ls",
                fill=(*_rgb(style.color), 255),
                stroke_width=layout.stroke, stroke_fill=(*_rgb(style.outline_color), 255),
            )  # fmt: skip
            for word in line.words:
                if style.highlight and index == highlight:
                    draw.text((word.x, line.baseline), word.text, font=font, anchor="ls",
                              fill=(*_rgb(style.highlight_color), 255))  # fmt: skip
                index += 1
        box = image.getbbox()
        if box is None:
            return None
        entry = ((box[0], box[1]), image.crop(box))
        self._cache[key] = entry
        while len(self._cache) > MAX_CACHED:
            self._cache.popitem(last=False)
        return entry

    def draw(self, frame: Image.Image, t: int) -> Image.Image:
        """The frame with the subtitles at `t` (a new image when there are any)."""
        active = [c for c in clips_at(self.clips, t) if is_subtitle(c)]
        if not active:
            return frame
        out = frame
        for clip in active:
            alpha = fade_at(clip, t) * clip.opacity
            if alpha <= 0:
                continue
            highlight = spoken_index(clip, source_time(clip, t)) if self.style.highlight else -1
            with self._lock:
                entry = self._overlay(clip, highlight)
            if entry is None:
                continue
            (x, y), overlay = entry
            if alpha < 1:
                overlay = overlay.copy()
                overlay.putalpha(overlay.getchannel("A").point(_alpha_lut(alpha)))
            if out is frame:
                out = frame.copy()
            region = (x, y, x + overlay.width, y + overlay.height)
            mixed = Image.alpha_composite(out.crop(region).convert("RGBA"), overlay)
            out.paste(mixed.convert("RGB"), (x, y))
        return out
