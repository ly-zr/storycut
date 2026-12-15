from __future__ import annotations

import time
import uuid
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field


class JobStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"

    @property
    def terminal(self) -> bool:
        return self in (JobStatus.DONE, JobStatus.FAILED, JobStatus.CANCELLED)


class JobPool(StrEnum):
    GPU = "gpu"  # strictly one job at a time: VRAM is the bottleneck
    CPU = "cpu"  # downloads, FFmpeg, online APIs


def _now() -> float:
    return time.time()


class Job(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex)
    kind: str
    pool: JobPool = JobPool.CPU
    project_id: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    status: JobStatus = JobStatus.QUEUED
    progress: float = 0.0
    message: str = ""
    depends_on: list[str] = Field(default_factory=list)
    result: dict[str, Any] | None = None
    error: str | None = None
    # Who did the work ("Gemini · gemini-2.5-flash") and who was passed over (ADR 0092).
    worker: str = ""
    fallbacks: list[dict[str, str]] = Field(default_factory=list)
    checkpoint: dict[str, Any] | None = None
    created_at: float = Field(default_factory=_now)
    updated_at: float = Field(default_factory=_now)
