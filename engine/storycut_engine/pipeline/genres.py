"""Genre templates (docs/pipeline.md#шаблоны-жанров-и-пресеты-серии, ADR 0058).

A template is a JSON file in prompts/genres/<genre>.json, shared with the web engine
(app/src/lib/genres.ts). The engine uses the parts the LLM reads: the structure, opening and
ending of the script and the kind of music. The interface uses the rest (narration defaults,
theme of graphics, transitions, the long-shot limit of the pace map).
"""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path
from typing import Any

_DIR = Path(__file__).parent.parent / "prompts" / "genres"


@cache
def genres() -> dict[str, dict[str, Any]]:
    return {path.stem: json.loads(path.read_text("utf-8")) for path in sorted(_DIR.glob("*.json"))}


def genre(genre_id: str) -> dict[str, Any] | None:
    return genres().get(genre_id)


def script_lines(genre_id: str) -> list[str]:
    """Lines added to the narration block of the script prompts; none for an unknown genre."""
    g = genre(genre_id)
    if not g:
        return []
    lines = [
        f"- structure: {g['structure']}",
        f"- opening: {g['opening']}",
        f"- ending: {g['ending']}",
    ]
    if g.get("hook"):
        lines.append(f"- kind of hook: {g['hook']}")
    if g.get("turns"):
        lines.append(f"- rhythm of turns: {g['turns']}")
    return lines


def music_line(genre_id: str) -> str:
    """The genre's kind of music for the music plan prompt, ending with a newline, or ""."""
    g = genre(genre_id)
    return f"Music for this genre: {g['music']}.\n" if g else ""
