"""SQLite persistence for jobs, so the queue survives restarts."""

from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path

from .models import Job, JobStatus


class JobStore:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS jobs ("
            " id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at REAL NOT NULL,"
            " data TEXT NOT NULL)"
        )
        self._conn.execute("CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status)")

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def upsert(self, job: Job) -> None:
        job.updated_at = time.time()
        with self._lock:
            self._conn.execute(
                "INSERT INTO jobs(id, status, created_at, data) VALUES(?,?,?,?)"
                " ON CONFLICT(id) DO UPDATE SET status=excluded.status, data=excluded.data",
                (job.id, job.status.value, job.created_at, job.model_dump_json()),
            )

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            row = self._conn.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
        return Job.model_validate_json(row[0]) if row else None

    def list(self, limit: int = 200, statuses: list[JobStatus] | None = None) -> list[Job]:
        query = "SELECT data FROM jobs"
        args: list[object] = []
        if statuses:
            query += f" WHERE status IN ({','.join('?' * len(statuses))})"
            args.extend(s.value for s in statuses)
        query += " ORDER BY created_at DESC LIMIT ?"
        args.append(limit)
        with self._lock:
            rows = self._conn.execute(query, args).fetchall()
        return [Job.model_validate_json(r[0]) for r in rows]

    def pending(self) -> list[Job]:
        """Unfinished jobs in creation order; interrupted 'running' jobs come back as queued."""
        jobs = self.list(limit=100_000, statuses=[JobStatus.QUEUED, JobStatus.RUNNING])
        jobs.sort(key=lambda j: j.created_at)
        for job in jobs:
            if job.status == JobStatus.RUNNING:
                job.status = JobStatus.QUEUED
                job.message = "resumed after restart"
                self.upsert(job)
        return jobs

    def delete_finished(self, older_than_s: float) -> int:
        cutoff = time.time() - older_than_s
        terminal = (JobStatus.DONE.value, JobStatus.FAILED.value, JobStatus.CANCELLED.value)
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM jobs WHERE status IN (?,?,?) AND created_at < ?", (*terminal, cutoff)
            )
        return cur.rowcount
