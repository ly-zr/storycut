"""Who runs a job, and which providers have used up their limit (ADR 0092).

Two pieces shared by every provider chain:

* `report_worker` tells the running job which provider and model did the work, and which
  providers were passed over on the way ("Gemini — limit reached, done by Groq"). The job
  queue installs the reporter in a context variable, so a chain needs no job handle.
* `LimitMemory` remembers a provider whose limit ran out and skips it until the limit
  resets, instead of asking it again for every chapter.
"""

from __future__ import annotations

import re
import threading
import time
from collections.abc import Callable
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from typing import Any

from .base import ProviderError

Reporter = Callable[[str, list[dict[str, str]]], None]
_reporter: ContextVar[Reporter | None] = ContextVar("storycut_worker_reporter", default=None)

# A per-minute limit resets quickly; a daily one at midnight UTC (Gemini, Groq, OpenRouter).
SHORT_COOLDOWN_S = 60.0
_DAILY = re.compile(r"per.?day|daily|perday|/day|\bday\b|requests per day|RPD", re.IGNORECASE)
_RETRY = re.compile(
    r"retry(?:[ _-]?after|[ _-]?in|Delay)?\D{0,12}(\d+(?:\.\d+)?)\s*s", re.IGNORECASE
)


def worker_label(name: str, model: str = "") -> str:
    """'Gemini · gemini-2.5-flash', or the provider name alone."""
    return f"{name} · {model}" if model else name


def set_reporter(reporter: Reporter | None) -> Any:
    return _reporter.set(reporter)


def reset_reporter(token: Any) -> None:
    _reporter.reset(token)


def report_worker(label: str, passed: list[ProviderError] | None = None) -> None:
    """Records on the running job (if any) who did the work and who was passed over."""
    reporter = _reporter.get()
    if reporter is None:
        return
    # The real error text goes along for the job card's tooltip ("HTTP 402: You need a
    # subscription…"), so the user sees why a provider was passed over.
    fallbacks = [
        {"provider": e.provider, "kind": e.kind, "message": e.message[:300]} for e in passed or []
    ]
    reporter(label, fallbacks)


def reset_after(message: str, now: float | None = None) -> float:
    """Seconds until a limit named in a provider's error message resets."""
    now = time.time() if now is None else now
    if match := _RETRY.search(message):
        return max(1.0, float(match.group(1)))
    if _DAILY.search(message):
        moment = datetime.fromtimestamp(now, UTC)
        midnight = (moment + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        return midnight.timestamp() - now
    return SHORT_COOLDOWN_S


class LimitMemory:
    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self._clock = clock
        self._until: dict[str, float] = {}
        self._lock = threading.Lock()

    def note(self, error: ProviderError) -> None:
        """Remembers a provider whose limit ran out."""
        if error.kind != "quota":
            return
        now = self._clock()
        with self._lock:
            self._until[error.provider] = now + reset_after(error.message, now)

    def blocked(self, provider: str) -> ProviderError | None:
        """The remembered limit of a provider, while it lasts."""
        now = self._clock()
        with self._lock:
            until = self._until.get(provider)
            if until is None:
                return None
            if until <= now:
                del self._until[provider]
                return None
        left = until - now
        wait = f"{int(left // 60)} min" if left >= 60 else f"{int(left)} s"
        return ProviderError(provider, "quota", f"limit reached earlier, skipped for {wait}")

    def clear(self) -> None:
        with self._lock:
            self._until.clear()

    def state(self) -> dict[str, float]:
        now = self._clock()
        with self._lock:
            return {p: u for p, u in self._until.items() if u > now}


# One memory for the whole engine: every chain shares what it learned.
LIMITS = LimitMemory()
