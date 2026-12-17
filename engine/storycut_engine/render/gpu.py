"""Video decoding and scaling on the GPU (ADR 0121, path A).

Video clips of the export and video proxies were decoded and scaled by FFmpeg on the CPU.
With an NVIDIA GPU, FFmpeg decodes them with NVDEC (`-hwaccel cuda`) and scales them with
`scale_cuda` while the frames stay in video memory; only the small frame the compositor
needs comes back. Whether that works is found out once by running the same filters on a
few frames; when it does not (no NVIDIA GPU, old driver, an FFmpeg built without CUDA), the
CPU path is used as before, and the reason is logged. `STORYCUT_GPU_DECODE=0` turns it off.
"""

from __future__ import annotations

import functools
import logging
import os
import subprocess
from pathlib import Path

from ..proc import NO_WINDOW

log = logging.getLogger(__name__)

ENV_SWITCH = "STORYCUT_GPU_DECODE"


def scale_filter(width: int, height: int) -> str:
    """Scaling on the GPU to `width` x `height` (bicubic, as on the CPU), back to system memory."""
    return f"scale_cuda={width}:{height}:interp_algo=bicubic:format=nv12,hwdownload,format=nv12"


def decode_args() -> list[str]:
    """Input options that decode on the GPU and keep the frames there."""
    return ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]


def switched_off() -> bool:
    return os.environ.get(ENV_SWITCH, "").strip().lower() in ("0", "off", "false", "no")


@functools.cache
def gpu_decode_problem(ffmpeg: Path) -> str | None:
    """Why video cannot be decoded and scaled on the GPU, or None when it can.

    A few test frames go through the same upload and `scale_cuda` filters the export uses:
    lists of filters and hwaccels name CUDA even where it cannot run.
    """
    if switched_off():
        return f"turned off by {ENV_SWITCH}"
    cmd = [
        *(str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin"),
        *("-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu"),
        *("-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=0.2"),
        *("-vf", f"format=nv12,hwupload,{scale_filter(160, 90)},format=rgb24"),
        *("-f", "null", "-"),
    ]
    try:
        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=60, creationflags=NO_WINDOW
        )
    except (OSError, subprocess.SubprocessError) as exc:
        log.info("GPU decoding check failed to run: %s", exc)
        return str(exc)
    if result.returncode == 0:
        log.info("video is decoded and scaled on the GPU (CUDA)")
        return None
    log.info("GPU decoding is not available: %s", result.stderr.strip()[-800:])
    lines = [line.split("] ", 1)[-1] for line in result.stderr.splitlines() if line.strip()]
    return " ".join(lines[:2])[:300] or "CUDA does not work"


def gpu_decode(ffmpeg: Path) -> bool:
    return gpu_decode_problem(ffmpeg) is None
