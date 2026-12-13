"""Export presets and video encoders: NVENC when it works, x264/x265 otherwise (docs/export.md).

H.264 for 720p-1440p, HEVC for 4K (YouTube takes both; HEVC halves the bitrate at the same
quality), ProRes 422 HQ with PCM sound in .mov for the master copy (ADR 0067).
"""

from __future__ import annotations

import dataclasses
import functools
import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from ..proc import NO_WINDOW

log = logging.getLogger(__name__)

Encoder = Literal["h264_nvenc", "libx264", "hevc_nvenc", "libx265", "prores_ks"]
Codec = Literal["h264", "hevc", "prores"]

# The NVENC encoder and the CPU one of each delivery codec.
NVENC: dict[Codec, Encoder] = {"h264": "h264_nvenc", "hevc": "hevc_nvenc"}
CPU: dict[Codec, Encoder] = {"h264": "libx264", "hevc": "libx265", "prores": "prores_ks"}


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
    codec: Codec = "h264"
    # File name ending after the video's name ("" for the default preset).
    suffix: str = ""

    @property
    def container(self) -> str:
        """The file extension: ProRes and PCM sound go into QuickTime."""
        return "mov" if self.codec == "prores" else "mp4"

    @property
    def pcm(self) -> bool:
        """The sound is kept as 24-bit PCM instead of AAC."""
        return self.codec == "prores"


PRESETS: dict[str, Preset] = {
    # YouTube recommends ~8-12 Mbit/s for 1080p30; still pictures compress well.
    "youtube_1080p": Preset("youtube_1080p", 1920, 1080, 12_000, 18_000, 320, "p6", "medium", 18),
    # ~16-24 Mbit/s for 1440p: YouTube gives 1440p and 4K uploads its better VP9/AV1 streams.
    "youtube_1440p": Preset(
        "youtube_1440p", 2560, 1440, 24_000, 36_000, 320, "p6", "medium", 18, suffix="_1440p"
    ),
    # x265 "fast" keeps a 4K render on a laptop CPU within a few hours for an hour of video.
    "youtube_4k": Preset(
        "youtube_4k", 3840, 2160, 45_000, 68_000, 320, "p6", "fast", 20, "hevc", "_4k"
    ),
    # ProRes 422 HQ is intra-frame and ~220 Mbit/s at 1080p30: no rate settings apply.
    "master": Preset("master", 1920, 1080, 0, 0, 0, "", "", 0, "prores", "_master"),
    "draft_720p": Preset(
        "draft_720p", 1280, 720, 4_000, 6_000, 192, "p2", "veryfast", 24, suffix="_draft"
    ),
}


def oriented(preset: Preset, resolution: tuple[int, int]) -> Preset:
    """The preset turned to the project's frame: a Short (9:16) gets a tall frame (ADR 0087)."""
    width, height = resolution
    if height <= width:
        return preset
    return dataclasses.replace(
        preset, width=min(preset.width, preset.height), height=max(preset.width, preset.height)
    )


@functools.cache
def nvenc_problem(ffmpeg: Path, encoder: Encoder = "h264_nvenc") -> str | None:
    """Why NVENC cannot be used, or None when it works.

    Lists of encoders include NVENC even without an NVIDIA GPU or with too old a driver, so
    a few frames are encoded to find out.
    """
    try:
        result = subprocess.run(
            [
                *(str(ffmpeg), "-hide_banner", "-v", "error", "-f", "lavfi"),
                *("-i", "color=c=black:s=256x144:r=30:d=0.2"),
                *("-c:v", encoder, "-f", "null", "-"),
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
    log.info("%s is not available: %s", encoder, result.stderr.strip()[-800:])
    # The first lines name the cause ("Driver does not support the required nvenc API
    # version", "No capable devices found"...); the rest is FFmpeg's generic follow-up.
    lines = [line.split("] ", 1)[-1] for line in result.stderr.splitlines() if line.strip()]
    return " ".join(lines[:2])[:300] or "NVENC does not work"


def pick_encoder(
    ffmpeg: Path, wanted: str = "auto", codec: Codec = "h264"
) -> tuple[Encoder, str | None]:
    """The encoder of `codec` to use and, when NVENC could not be used, why.

    `wanted` is "auto", "h264_nvenc" (NVENC only) or "libx264" (the CPU only), whatever the
    codec: the names come from the time when the export had only H.264.
    """
    nvenc = NVENC.get(codec)
    if wanted == "libx264" or nvenc is None:
        return CPU[codec], None
    problem = nvenc_problem(ffmpeg, nvenc)
    if problem is None:
        return nvenc, None
    if wanted == "h264_nvenc":
        raise RuntimeError(f"NVENC was requested, but it does not work: {problem}")
    return CPU[codec], problem


def is_nvenc(encoder: Encoder) -> bool:
    return encoder.endswith("_nvenc")


def video_args(preset: Preset, encoder: Encoder, fps: int) -> list[str]:
    """Encoder options for RGB frames coming in on stdin; output is BT.709, limited range."""
    color = [
        *("-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"),
        *("-color_range", "tv"),
    ]
    if encoder == "prores_ks":
        # Profile 3 is 422 HQ; 10-bit 4:2:2 keeps gradients of skies and vignettes clean.
        return [
            *("-c:v", "prores_ks", "-profile:v", "3", "-vendor", "apl0"),
            *("-pix_fmt", "yuv422p10le"),
            *("-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le"),
            *color,
        ]
    rate = [
        *("-b:v", f"{preset.video_kbps}k", "-maxrate", f"{preset.max_kbps}k"),
        *("-bufsize", f"{preset.max_kbps * 2}k"),
    ]
    cap = ["-maxrate", f"{preset.max_kbps}k", "-bufsize", f"{preset.max_kbps * 2}k"]
    if encoder in ("h264_nvenc", "hevc_nvenc"):
        codec = [
            *("-c:v", encoder, "-preset", preset.nvenc_preset, "-tune", "hq"),
            *("-rc", "vbr", "-cq", "19" if encoder == "h264_nvenc" else "21"),
            *("-spatial-aq", "1", "-bf", "3"),
            *rate,
        ]
    elif encoder == "libx265":
        codec = [
            *("-c:v", "libx265", "-preset", preset.x264_preset, "-crf", str(preset.x264_crf)),
            *cap,
            *("-x265-params", "log-level=error"),
        ]
    else:
        # CRF keeps quality even; the cap keeps busy footage within YouTube's bitrate range.
        codec = [
            *("-c:v", "libx264", "-preset", preset.x264_preset, "-crf", str(preset.x264_crf)),
            *cap,
        ]
    if preset.codec == "hevc":
        # hvc1 is the tag players (and YouTube's ingest) expect for HEVC in MP4.
        profile = ["-profile:v", "main", "-tag:v", "hvc1"]
    else:
        profile = ["-profile:v", "high"]
    return [
        *codec,
        *profile,
        *("-g", str(fps * 2), "-pix_fmt", "yuv420p"),
        *("-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"),
        *color,
    ]
