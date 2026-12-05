"""Versioned LLM prompt templates, shared with the web engine (app/src/web/pipeline).

A template is a Markdown file with `{{name}}` placeholders. Rendering is a plain
substitution, implemented identically in Python and TypeScript; every placeholder must
receive a value.
"""

from __future__ import annotations

import re
from functools import cache
from pathlib import Path

_DIR = Path(__file__).parent
_PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")


@cache
def template(name: str) -> str:
    return (_DIR / f"{name}.md").read_text("utf-8")


def render(name: str, **values: object) -> str:
    def substitute(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in values:
            raise KeyError(f"prompt {name}: no value for {{{{{key}}}}}")
        return str(values[key])

    return _PLACEHOLDER.sub(substitute, template(name)).strip()
