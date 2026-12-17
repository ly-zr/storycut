"""Locating the bundled (or system) FFmpeg."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

from .proc import NO_WINDOW


def _exe(name: str) -> str:
    return f"{name}.exe" if sys.platform == "win32" else name


def find_tool(name: str, ffmpeg_dir: Path | None) -> Path | None:
    if ffmpeg_dir is not None:
        candidate = ffmpeg_dir / _exe(name)
        if candidate.is_file():
            return candidate
    found = shutil.which(name)
    return Path(found) if found else None


def ffmpeg_info(ffmpeg_dir: Path | None) -> dict[str, object]:
    path = find_tool("ffmpeg", ffmpeg_dir)
    if path is None:
        return {"found": False}
    try:
        version = subprocess.run(
            [str(path), "-hide_banner", "-version"],
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=NO_WINDOW,
        ).stdout.splitlines()[0]
        encoders = subprocess.run(
            [str(path), "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=NO_WINDOW,
        ).stdout
    except (OSError, subprocess.SubprocessError, IndexError) as exc:
        return {"found": True, "path": str(path), "error": str(exc)}
    nvenc = [e for e in ("h264_nvenc", "hevc_nvenc", "av1_nvenc") if e in encoders]
    info: dict[str, object] = {
        "found": True, "path": str(path), "version": version, "nvenc_encoders": nvenc,
    }  # fmt: skip
    if nvenc:
        # Video read and scaled on the GPU in the export (ADR 0121); checked by running it.
        from .render.gpu import gpu_decode_problem

        note = gpu_decode_problem(path)
        info["gpu_decode"] = note is None
        if note:
            info["gpu_decode_note"] = note
        # Frames composed on the GPU through PyTorch (ADR 0122).
        from .render.gpu_compose import gpu_compose_problem

        compose = gpu_compose_problem()
        info["gpu_compose"] = compose is None
        if compose:
            info["gpu_compose_note"] = compose
    return info
