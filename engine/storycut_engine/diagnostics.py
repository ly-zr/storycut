"""'Report for the developer': logs, system info and a redacted project in one zip."""

from __future__ import annotations

import json
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

from .logging_setup import mask_secrets
from .project.store import PROJECT_FILE, project_dir

# Project sections with the user's own writing; only their shape goes into the report.
_PRIVATE_SECTIONS = (
    "brief",
    "script",
    "facts",
    "publish",
    "pronunciation",
    "stress",
    "variants",
    "translation",
    "shorts",
    "reader_translations",
)


def redact(value: Any) -> Any:
    if isinstance(value, str):
        return f"<{len(value)} chars>"
    if isinstance(value, list):
        return [redact(v) for v in value]
    if isinstance(value, dict):
        return {k: redact(v) for k, v in value.items()}
    return value


def redact_project(data: dict[str, Any]) -> dict[str, Any]:
    out = dict(data)
    for key in _PRIVATE_SECTIONS:
        if key in out:
            out[key] = redact(out[key])
    if "title" in out:
        out["title"] = redact(out["title"])
    return out


def build_report(
    out_dir: Path,
    log_dirs: list[Path],
    system: dict[str, Any],
    secrets: list[str],
    project_path: Path | None = None,
    extra: dict[str, Any] | None = None,
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"storycut-report-{datetime.now():%Y%m%d-%H%M%S}.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("system.json", json.dumps(system, indent=2, ensure_ascii=False))
        if extra:
            zf.writestr("extra.json", json.dumps(extra, indent=2, ensure_ascii=False))
        for log_dir in log_dirs:
            if not log_dir.is_dir():
                continue
            for log_file in sorted(log_dir.glob("*.log*")):
                text = log_file.read_text(encoding="utf-8", errors="replace")
                zf.writestr(f"logs/{log_file.name}", mask_secrets(text, secrets))
        if project_path is not None:
            file = project_dir(project_path) / PROJECT_FILE
            if file.is_file():
                try:
                    data = json.loads(file.read_text(encoding="utf-8"))
                    zf.writestr(
                        "project.redacted.json",
                        json.dumps(redact_project(data), indent=2, ensure_ascii=False),
                    )
                except json.JSONDecodeError as exc:
                    zf.writestr("project.error.txt", f"project file is not valid JSON: {exc}")
    return path
