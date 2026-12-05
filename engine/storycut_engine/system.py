"""System information: OS, CPU, RAM, GPU."""

from __future__ import annotations

import platform
import subprocess
import sys
from pathlib import Path
from typing import Any

import psutil

from . import __version__
from .ffmpeg import ffmpeg_info
from .proc import NO_WINDOW

# VRAM kept free for the display, the desktop compositor and CUDA context overhead.
VRAM_RESERVE_MB = 800


def detect_gpus() -> list[dict[str, Any]]:
    try:
        out = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.used,driver_version",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    if out.returncode != 0:
        return []
    gpus = []
    for line in out.stdout.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) != 4:
            continue
        name, total, used, driver = parts
        try:
            gpus.append(
                {
                    "vendor": "nvidia",
                    "name": name,
                    "vram_total_mb": int(float(total)),
                    "vram_used_mb": int(float(used)),
                    "driver": driver,
                }
            )
        except ValueError:
            continue
    return gpus


def vram_budget_mb(gpus: list[dict[str, Any]]) -> int:
    if not gpus:
        return 0
    return max(0, gpus[0]["vram_total_mb"] - VRAM_RESERVE_MB)


def system_info(ffmpeg_dir: Path | None) -> dict[str, Any]:
    vm = psutil.virtual_memory()
    gpus = detect_gpus()
    return {
        "engine_version": __version__,
        "os": f"{platform.system()} {platform.release()} ({platform.version()})",
        "machine": platform.machine(),
        "python": sys.version.split()[0],
        "cpu": platform.processor() or platform.machine(),
        "cpu_cores": psutil.cpu_count(logical=False),
        "cpu_threads": psutil.cpu_count(logical=True),
        "ram_total_mb": vm.total // (1024 * 1024),
        "ram_available_mb": vm.available // (1024 * 1024),
        "gpus": gpus,
        "vram_budget_mb": vram_budget_mb(gpus),
        "ffmpeg": ffmpeg_info(ffmpeg_dir),
    }
