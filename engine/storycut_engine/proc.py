"""Subprocess helpers."""

import subprocess
import sys

# Keep console windows from flashing on Windows when running helper tools.
NO_WINDOW: int = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0  # type: ignore[attr-defined]
