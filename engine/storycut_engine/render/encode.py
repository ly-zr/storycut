"""Export presets and video encoders: NVENC when it works, libx264 otherwise (docs/export.md)."""

from __future__ import annotations

import functools
import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from ..proc import NO_WINDOW

log = logging.getLogger(__name__)

Encoder = Literal["h264_nvenc", "libx264"]


@dataclass(frozen=True)
class Preset:
    id: str
    width: int
    height: int
    video_kbps: int
    max_kbps: int
    audio_kbps: int
    nvenc_preset: str
    x264_preset: str
    x264_crf: int


PRESETS: dict[str, Preset] = {
    # YouTube recommends ~8-12 Mbit/s for 1080p30; still pictures compress well.
    "youtube_1080p": Preset("youtube_1080p", 1920, 1080, 12_000, 18_000, 320, "p6", "medium", 18),
    "draft_720p": Preset("draft_720p", 1280, 720, 4_000, 6_000, 192, "p2", "veryfast", 24),
}


@functools.cache
def nvenc_problem(ffmpeg: Path) -> str | None:
    """Why NVENC cannot be used, or None when it works.

    Lists of encoders include NVENC even without an NVIDIA GPU or with too old a driver, so
    a few frames are encoded to find out.
    """
    try:
        result = subprocess.run(
            [
                *(str(ffmpeg), "-hide_banner", "-v", "error", "-f", "lavfi"),
                *("-i", "color=c=black:s=256x144:r=30:d=0.2"),
                *("-c:v", "h264_nvenc", "-f", "null", "-"),
            ],
            capture_output=True,
            text=True,
            timeout=60,
            creationflags=NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        log.info("NVENC check failed to run: %s", exc)
        return str(exc)
    if result.returncode == 0:
        return None
    log.info("NVENC is not available, using libx264: %s", result.stderr.strip()[-800:])
    # The first lines name the cause ("Driver does not support the required nvenc API
    # version", "No capable devices found"...); the rest is FFmpeg's generic follow-up.
    lines = [line.split("] ", 1)[-1] for line in result.stderr.splitlines() if line.strip()]
    return " ".join(lines[:2])[:300] or "NVENC does not work"


def pick_encoder(ffmpeg: Path, wanted: str = "auto") -> tuple[Encoder, str | None]:
    """The encoder to use and, when NVENC could not be used, why."""
    if wanted == "libx264":
        return "libx264", None
    problem = nvenc_problem(ffmpeg)
    if problem is None:
        return "h264_nvenc", None
    if wanted == "h264_nvenc":
        raise RuntimeError(f"NVENC was requested, but it does not work: {problem}")
    return "libx264", problem


def video_args(preset: Preset, encoder: Encoder, fps: int) -> list[str]:
    """Encoder options for RGB frames coming in on stdin; output is BT.709 yuv420p."""
    rate = [
        *("-b:v", f"{preset.video_kbps}k", "-maxrate", f"{preset.max_kbps}k"),
        *("-bufsize", f"{preset.max_kbps * 2}k"),
    ]
    if encoder == "h264_nvenc":
        codec = [
            *("-c:v", "h264_nvenc", "-preset", preset.nvenc_preset, "-tune", "hq"),
            *("-rc", "vbr", "-cq", "19", "-spatial-aq", "1", "-bf", "3"),
            *rate,
        ]
    else:
        # CRF keeps quality even; the cap keeps busy footage within YouTube's bitrate range.
        codec = [
            *("-c:v", "libx264", "-preset", preset.x264_preset, "-crf", str(preset.x264_crf)),
            *("-maxrate", f"{preset.max_kbps}k", "-bufsize", f"{preset.max_kbps * 2}k"),
        ]
    return [
        *codec,
        *("-profile:v", "high", "-g", str(fps * 2), "-pix_fmt", "yuv420p"),
        *("-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"),
        *("-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"),
        *("-color_range", "tv"),
    ]
