"""Engine settings, resolved from environment variables and CLI overrides."""

from __future__ import annotations

import os
import secrets
import sys
from dataclasses import dataclass, field
from pathlib import Path


def default_data_dir() -> Path:
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "StoryCut"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "StoryCut"
    base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "storycut"


@dataclass(frozen=True)
class Settings:
    token: str
    data_dir: Path
    log_dir: Path
    host: str = "127.0.0.1"
    port: int = 0
    ffmpeg_dir: Path | None = None
    token_generated: bool = False
    cpu_workers: int = 4
    allowed_origins: tuple[str, ...] = field(
        default=(
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "http://localhost:1420",
            "http://127.0.0.1:1420",
        )
    )

    @classmethod
    def from_env(cls, port: int | None = None) -> Settings:
        token = os.environ.get("STORYCUT_TOKEN", "")
        generated = not token
        if generated:
            token = secrets.token_urlsafe(32)
        data_dir = Path(os.environ.get("STORYCUT_DATA_DIR") or default_data_dir())
        log_dir = Path(os.environ.get("STORYCUT_LOG_DIR") or data_dir / "logs")
        ffmpeg_dir = os.environ.get("STORYCUT_FFMPEG_DIR")
        env_port = int(os.environ.get("STORYCUT_PORT", "0"))
        return cls(
            token=token,
            data_dir=data_dir,
            log_dir=log_dir,
            port=port if port is not None else env_port,
            ffmpeg_dir=Path(ffmpeg_dir) if ffmpeg_dir else None,
            token_generated=generated,
        )

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.log_dir.mkdir(parents=True, exist_ok=True)
