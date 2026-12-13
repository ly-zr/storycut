"""A picture on a blurred background (ADR 0088), as app/src/lib/fit.ts draws it.

A Short cut from a long video shows its 16:9 pictures whole, across the width of the 9:16
frame, over a blurred and darkened copy of the same picture. A clip asks for it with
`params.fit = "blur"`. The clip frame is built first; from there on the clip goes through the
usual steps (filters, fade, placement, transitions).
"""

from __future__ import annotations

from PIL import Image, ImageFilter

from ..project.schema import Clip
from .geometry import Rect, clip_window

FIT_BLUR = "blur"
FIT_ASPECT = 16 / 9
FIT_BG_SCALE = 1 / 8
FIT_BG_SIGMA = 0.02
FIT_BG_DIM = 0.55


def is_blur_fit(clip: Clip) -> bool:
    return clip.params.get("fit") == FIT_BLUR


def fit_box(w: float, h: float) -> Rect:
    """Where the picture lands in a w x h frame: as wide as the frame, centred."""
    bh = min(h, w / FIT_ASPECT)
    bw = min(w, bh * FIT_ASPECT)
    return Rect((w - bw) / 2, (h - bh) / 2, bw, bh)


def fit_window(clip: Clip, t: int, src_w: float, src_h: float) -> Rect:
    return clip_window(clip, t, src_w, src_h, FIT_ASPECT)


def fit_background_window(clip: Clip, src_w: float, src_h: float, aspect: float) -> Rect:
    """The still, centred cover window of the frame."""
    return clip_window(
        clip.model_copy(update={"motion": None}), clip.start_us, src_w, src_h, aspect
    )


def fit_background_size(w: int, h: int) -> tuple[int, int]:
    return max(1, round(w * FIT_BG_SCALE)), max(1, round(h * FIT_BG_SCALE))


def _box(rect: Rect, image: Image.Image) -> tuple[float, float, float, float]:
    return (
        max(0.0, rect.x),
        max(0.0, rect.y),
        min(float(image.width), rect.x + rect.w),
        min(float(image.height), rect.y + rect.h),
    )


def fit_background(clip: Clip, image: Image.Image, size: tuple[int, int]) -> Image.Image:
    """The blurred, darkened background at the frame's size."""
    w, h = size
    sw, sh = fit_background_size(w, h)
    window = fit_background_window(clip, image.width, image.height, w / h)
    small = image.resize((sw, sh), Image.Resampling.BOX, box=_box(window, image))
    small = small.filter(ImageFilter.GaussianBlur(FIT_BG_SIGMA * h * FIT_BG_SCALE))
    big = small.resize((w, h), Image.Resampling.BILINEAR)
    table = [min(255, round(v * FIT_BG_DIM)) for v in range(256)] * 3
    return big.point(table)


def fit_frame(
    clip: Clip, t: int, image: Image.Image, size: tuple[int, int], background: Image.Image
) -> Image.Image:
    """The clip frame: the background with the picture's window in its box."""
    frame = background.copy()
    box = fit_box(*size)
    window = fit_window(clip, t, image.width, image.height)
    picture = image.resize(
        (max(1, round(box.w)), max(1, round(box.h))),
        Image.Resampling.BICUBIC,
        box=_box(window, image),
    )
    frame.paste(picture, (round(box.x), round(box.y)))
    return frame


def flat_clip(clip: Clip) -> Clip:
    """The clip drawn from its ready fit frame: no motion, no crop."""
    transform = clip.transform.model_copy(update={"crop": (0.0, 0.0, 0.0, 0.0)})
    return clip.model_copy(update={"motion": None, "transform": transform})
