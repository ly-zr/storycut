"""Logging with rotation and secret masking."""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable
from logging.handlers import RotatingFileHandler
from pathlib import Path

_PATTERNS = [
    re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+"),
    re.compile(r"(?i)((?:token|api[_-]?key|key|secret|password)=)[^&\s\"']+"),
    re.compile(r"(?i)(\"(?:token|api_key|apikey|key|secret|password)\"\s*:\s*\")[^\"]+"),
    # Well-known API key formats (Google, Groq, Cerebras, OpenRouter/OpenAI), wherever they appear.
    re.compile(r"()\b(?:AIza[0-9A-Za-z_-]{30,}|gsk_[0-9A-Za-z]{20,}|csk-[0-9A-Za-z]{20,}|sk-[0-9A-Za-z_-]{20,})"),
]


def mask_secrets(text: str, secrets: Iterable[str] = ()) -> str:
    for secret in secrets:
        if secret and len(secret) >= 6:
            text = text.replace(secret, "***")
    for pattern in _PATTERNS:
        text = pattern.sub(r"\1***", text)
    return text


class SecretMaskFilter(logging.Filter):
    def __init__(self, secrets: Iterable[str] = ()) -> None:
        super().__init__()
        self._secrets = [s for s in secrets if s]

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # pragma: no cover - malformed log call
            return True
        record.msg = mask_secrets(message, self._secrets)
        record.args = ()
        return True


def setup_logging(log_dir: Path, secrets: Iterable[str] = (), level: int = logging.INFO) -> None:
    log_dir.mkdir(parents=True, exist_ok=True)
    mask = SecretMaskFilter(secrets)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s")

    file_handler = RotatingFileHandler(
        log_dir / "engine.log", maxBytes=5 * 1024 * 1024, backupCount=5, encoding="utf-8"
    )
    console_handler = logging.StreamHandler()  # stderr; stdout is reserved for the READY line
    for handler in (file_handler, console_handler):
        handler.setFormatter(fmt)
        handler.addFilter(mask)

    root = logging.getLogger()
    root.handlers.clear()
    root.setLevel(level)
    root.addHandler(file_handler)
    root.addHandler(console_handler)

    for name in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(name)
        logger.handlers.clear()
        logger.propagate = True
    # Access logs would contain WebSocket URLs with the token; keep them off.
    logging.getLogger("uvicorn.access").disabled = True
    # httpx logs every request URL at INFO; provider calls are logged by the engine itself.
    logging.getLogger("httpx").setLevel(logging.WARNING)
