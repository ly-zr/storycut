"""Graphics clips in the render: frames the interface drew, laid over the picture (ADR 0018).

Templates of motion graphics run in the interface (Canvas 2D); the same code draws the preview.
Before a render the interface draws every template frame and hands it to the engine: one PNG
per distinct frame (with alpha, cropped to what it covers) and a manifest, in
`cache/graphics/<key>/`. The key covers everything the frames depend on except where the clip
lies on the timeline, so the render only needs the clip's fade and opacity on top.

Template frame n shows template time n / fps; a timeline time is rounded to the nearest frame
(app/src/motion/graphics.ts `templateFrame`), the preview does the same.
"""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..project.schema import Clip, Project, Track
from .geometry import clip_end, clips_at, fade_at, source_time

GRAPHICS_DIR = "cache/graphics"
MANIFEST = "manifest.json"
KEY_RE = re.compile(r"^[0-9a-f]{24}$")
MAX_PICTURE_BYTES = 40_000_000
MAX_PICTURES = 20_000
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
MAX_CACHED = 48


class GraphicsError(Exception):
    pass


class GraphicsManifest(BaseModel):
    """What the interface drew for one key (app/src/motion/bake.ts)."""

    model_config = ConfigDict(extra="ignore")

    version: int = Field(ge=1)
    size: tuple[int, int]
    fps: int = Field(ge=1, le=120)
    first: int = Field(ge=0)
    frames: list[int] = Field(max_length=200_000)
    pictures: list[tuple[int, int, int, int]] = Field(max_length=MAX_PICTURES)
    # A seamless loop (atmosphere, ADR 0103): template frame n shows frames[n % loop].
    loop: int | None = Field(default=None, ge=1, le=200_000)

    @model_validator(mode="after")
    def _check(self) -> GraphicsManifest:
        w, h = self.size
        if not (2 <= w <= 8192 and 2 <= h <= 8192):
            raise ValueError("bad frame size")
        if not self.frames:
            raise ValueError("no frames")
        if self.loop is not None and (self.first != 0 or len(self.frames) != self.loop):
            raise ValueError("a loop starts at frame 0 and lists every frame of it")
        for index in self.frames:
            if index < -1 or index >= len(self.pictures):
                raise ValueError("a frame refers to a missing picture")
        for x, y, pw, ph in self.pictures:
            if x < 0 or y < 0 or pw < 1 or ph < 1 or x + pw > w or y + ph > h:
                raise ValueError("a picture lies outside the frame")
        return self


def check_key(key: str) -> str:
    if not KEY_RE.match(key):
        raise GraphicsError("bad graphics key")
    return key


def key_dir(folder: Path, key: str) -> Path:
    return folder / GRAPHICS_DIR / check_key(key)


def picture_file(folder: Path, key: str, index: int) -> Path:
    return key_dir(folder, key) / f"p{index}.png"


def missing(folder: Path, keys: list[str]) -> list[str]:
    """The keys whose frames are not complete."""
    return [k for k in keys if not (key_dir(folder, k) / MANIFEST).is_file()]


def save_picture(folder: Path, key: str, index: int, data: bytes) -> None:
    if not 0 <= index < MAX_PICTURES:
        raise GraphicsError("bad picture index")
    if len(data) > MAX_PICTURE_BYTES or not data.startswith(PNG_SIGNATURE):
        raise GraphicsError("not a PNG picture")
    target = picture_file(folder, key, index)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, target)


def commit(folder: Path, key: str, manifest: GraphicsManifest) -> None:
    """Completes a key: every picture must be there, with the size the manifest says."""
    base = key_dir(folder, key)
    for index, (_, _, pw, ph) in enumerate(manifest.pictures):
        path = base / f"p{index}.png"
        if not path.is_file():
            raise GraphicsError(f"picture {index} was not received")
        with Image.open(path) as image:
            if image.size != (pw, ph):
                raise GraphicsError(f"picture {index} has a wrong size")
    base.mkdir(parents=True, exist_ok=True)
    tmp = base / (MANIFEST + ".tmp")
    tmp.write_text(manifest.model_dump_json(), encoding="utf-8")
    os.replace(tmp, base / MANIFEST)


def load_manifest(folder: Path, key: str) -> GraphicsManifest | None:
    path = key_dir(folder, key) / MANIFEST
    if not path.is_file():
        return None
    return GraphicsManifest.model_validate(json.loads(path.read_text(encoding="utf-8")))


def keep_only(folder: Path, keys: set[str]) -> None:
    """Drops cached graphics that no clip uses any more."""
    root = folder / GRAPHICS_DIR
    if not root.is_dir():
        return
    for entry in root.iterdir():
        if entry.is_dir() and entry.name not in keys:
            shutil.rmtree(entry, ignore_errors=True)


# -- frames --------------------------------------------------------------------------------------


def js_round(value: float) -> int:
    return math.floor(value + 0.5)


def frame_range(clip: Clip, fps: int) -> tuple[int, int]:
    """First and last template frame of a clip (graphics.ts `frameRange`)."""
    first = js_round(clip.in_us * fps / 1e6)
    last = max(first, math.ceil(clip.out_us * fps / 1e6) - 1)
    return first, last


def template_frame(clip: Clip, t: int, fps: int) -> int:
    first, last = frame_range(clip, fps)
    n = js_round(source_time(clip, t) * fps / 1e6)
    return min(last, max(first, n))


def is_atmosphere_track(track: Track) -> bool:
    """The graphics track of atmosphere layers (ADR 0103)."""
    return track.kind == "graphics" and track.params.get("atmosphere") is True


def graphics_track(project: Project) -> Track | None:
    """The graphics track of templates: the first graphics track that is not atmosphere."""
    return next(
        (t for t in project.timeline.tracks if t.kind == "graphics" and not is_atmosphere_track(t)),
        None,
    )


def atmosphere_track(project: Project) -> Track | None:
    return next((t for t in project.timeline.tracks if is_atmosphere_track(t)), None)


def graphic_layers(project: Project) -> list[list[Clip]]:
    """Visible graphics clips by layer from the bottom (atmosphere first), each in start order."""
    layers: list[list[Clip]] = []
    for track in (atmosphere_track(project), graphics_track(project)):
        if track is None or track.hidden:
            continue
        clips = sorted((c for c in track.clips if c.template_id), key=lambda c: c.start_us)
        if clips:
            layers.append(clips)
    return layers


def graphic_clips(project: Project) -> list[Clip]:
    return [c for layer in graphic_layers(project) for c in layer]


class GraphicsRenderer:
    """Lays the baked frames of graphics clips over frames of the given size."""

    def __init__(
        self,
        folder: Path,
        layers: list[list[Clip]],
        keys: dict[str, str],
        manifests: dict[str, GraphicsManifest],
        fps: int,
    ) -> None:
        self.folder = folder
        self.layers = layers
        self.clips = [c for layer in layers for c in layer]
        self.keys = keys
        self.manifests = manifests
        self.fps = fps
        self._cache: OrderedDict[tuple[str, int], Image.Image] = OrderedDict()
        self._lock = threading.Lock()

    @classmethod
    def of(
        cls,
        project: Project,
        folder: Path,
        size: tuple[int, int],
        keys: dict[str, str],
        window: tuple[int, int] | None = None,
    ) -> GraphicsRenderer | None:
        """The renderer of a project's graphics (those in `window` when given).

        Fails when a clip's frames were not drawn.
        """
        layers = graphic_layers(project)
        if window is not None:
            layers = [
                [c for c in layer if c.start_us < window[1] and clip_end(c) > window[0]]
                for layer in layers
            ]
        layers = [layer for layer in layers if layer]
        clips = [c for layer in layers for c in layer]
        if not clips:
            return None
        fps = project.settings.fps
        manifests: dict[str, GraphicsManifest] = {}
        for clip in clips:
            key = keys.get(clip.id)
            manifest = load_manifest(folder, key) if key and KEY_RE.match(key) else None
            if manifest is None or tuple(manifest.size) != size or manifest.fps != fps:
                raise GraphicsError(
                    f"graphics clip {clip.id} was not prepared: start the render from the editor"
                )
            manifests[clip.id] = manifest
        return cls(folder, layers, keys, manifests, fps)

    def key(self, t0: int, t1: int) -> list[Any] | None:
        """What frames t0..t1 show of the graphics: for the cache key of a render part."""
        shown = [c for c in self.clips if c.start_us < t1 and clip_end(c) > t0]
        if not shown:
            return None
        return [[c.model_dump(mode="json"), self.keys[c.id]] for c in shown]

    def _picture(self, key: str, index: int) -> Image.Image:
        found = self._cache.get((key, index))
        if found is not None:
            self._cache.move_to_end((key, index))
            return found
        with Image.open(picture_file(self.folder, key, index)) as opened:
            image = opened.convert("RGBA")
        self._cache[(key, index)] = image
        while len(self._cache) > MAX_CACHED:
            self._cache.popitem(last=False)
        return image

    def draw(self, frame: Image.Image, t: int) -> Image.Image:
        """The frame with the graphics at `t` (a new image when there are any)."""
        out = frame
        shown = [c for layer in self.layers for c in clips_at(layer, t)]
        for clip in shown:
            alpha = fade_at(clip, t) * clip.opacity
            if alpha <= 0:
                continue
            manifest = self.manifests[clip.id]
            n = template_frame(clip, t, self.fps)
            n = n % manifest.loop if manifest.loop else n - manifest.first
            if not 0 <= n < len(manifest.frames):
                continue
            index = manifest.frames[n]
            if index < 0:
                continue
            x, y, _, _ = manifest.pictures[index]
            with self._lock:
                overlay = self._picture(self.keys[clip.id], index)
            if alpha < 1:
                overlay = overlay.copy()
                overlay.putalpha(overlay.getchannel("A").point(_alpha_lut(alpha)))
            if out is frame:
                out = frame.copy()
            region = (x, y, x + overlay.width, y + overlay.height)
            mixed = Image.alpha_composite(out.crop(region).convert("RGBA"), overlay)
            out.paste(mixed.convert("RGB"), (x, y))
        return out


def _alpha_lut(alpha: float) -> list[int]:
    return [round(v * alpha) for v in range(256)]
