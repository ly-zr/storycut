"""Shared engine state handed to every request."""

from __future__ import annotations

from dataclasses import dataclass

from ..config import Settings
from ..events import EventBus
from ..jobs import JobQueue, JobStore
from ..jobs.builtin import register_builtin
from ..models import ModelManager
from ..project import ProjectStore
from ..system import detect_gpus, vram_budget_mb


@dataclass
class EngineContext:
    settings: Settings
    bus: EventBus
    jobs: JobQueue
    projects: ProjectStore
    models: ModelManager

    @classmethod
    def build(cls, settings: Settings) -> EngineContext:
        settings.ensure_dirs()
        bus = EventBus()
        queue = JobQueue(JobStore(settings.data_dir / "jobs.db"), bus, settings.cpu_workers)
        register_builtin(queue)
        return cls(
            settings=settings,
            bus=bus,
            jobs=queue,
            projects=ProjectStore(settings.data_dir),
            models=ModelManager(vram_budget_mb(detect_gpus())),
        )
