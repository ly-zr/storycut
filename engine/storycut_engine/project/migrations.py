"""Project file migrations. Add `MIGRATIONS[n] = fn` to upgrade version n to n + 1."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from .schema import SCHEMA_VERSION

RawProject = dict[str, Any]

MIGRATIONS: dict[int, Callable[[RawProject], RawProject]] = {}


class ProjectTooNewError(ValueError):
    pass


def migrate(data: RawProject) -> RawProject:
    version = int(data.get("schema_version", 1))
    if version > SCHEMA_VERSION:
        raise ProjectTooNewError(
            f"project schema v{version} is newer than supported v{SCHEMA_VERSION}; update StoryCut"
        )
    while version < SCHEMA_VERSION:
        data = MIGRATIONS[version](data)
        version += 1
        data["schema_version"] = version
    return data
