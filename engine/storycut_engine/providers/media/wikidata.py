"""Named things of a scene in Wikidata (ADR 0093): its own picture and its Commons category.

"A monument to Caesar" must show Caesar, not the Statue of Liberty from a stock site. The
storyboard names the people, monuments, buildings and events of a shot; for each the
search asks Wikidata for its image (P18) and its Commons category (P373), and Wikimedia
Commons for the files there. No key is needed.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any

import httpx

from .base import USER_AGENT

log = logging.getLogger(__name__)

API = "https://www.wikidata.org/w/api.php"
MAX_IMAGES = 3


@dataclass
class Entity:
    name: str
    qid: str = ""
    label: str = ""
    # Commons file names of its own pictures (P18), without "File:".
    images: list[str] = field(default_factory=list)
    # Its Commons category (P373), without "Category:".
    category: str = ""


def _values(claims: dict[str, Any], prop: str) -> list[str]:
    out: list[str] = []
    for claim in claims.get(prop, []):
        value = claim.get("mainsnak", {}).get("datavalue", {}).get("value")
        if isinstance(value, str) and value:
            out.append(value)
    return out


async def _get(http: httpx.AsyncClient, params: dict[str, str]) -> dict[str, Any] | None:
    try:
        response = await http.get(
            API, params={"format": "json", **params}, headers={"User-Agent": USER_AGENT}, timeout=20
        )
    except httpx.HTTPError as exc:
        log.warning("Wikidata did not answer: %s", type(exc).__name__)
        return None
    if response.status_code != 200:
        log.warning("Wikidata answered %s", response.status_code)
        return None
    try:
        data: dict[str, Any] = response.json()
    except ValueError:
        return None
    return data


async def lookup(http: httpx.AsyncClient, name: str) -> Entity:
    """The entity a name stands for, with its pictures; empty when Wikidata does not know it."""
    entity = Entity(name=name)
    found = await _get(
        http,
        {"action": "wbsearchentities", "search": name, "language": "en", "limit": "1"},
    )
    hits = (found or {}).get("search") or []
    if not hits:
        return entity
    entity.qid = str(hits[0].get("id", ""))
    entity.label = str(hits[0].get("label") or name)
    data = await _get(http, {"action": "wbgetentities", "ids": entity.qid, "props": "claims"})
    claims = ((data or {}).get("entities", {}).get(entity.qid) or {}).get("claims") or {}
    entity.images = _values(claims, "P18")[:MAX_IMAGES]
    categories = _values(claims, "P373")
    entity.category = categories[0] if categories else ""
    return entity


_WORD = re.compile(r"[^\W\d_]{4,}", re.UNICODE)
# Words that say nothing about which thing it is.
_COMMON_WORDS = (
    "the of and statue monument memorial battle church cathedral palace temple tower castle"
    " bridge house king queen emperor saint great"
)
_COMMON = frozenset(_COMMON_WORDS.split())


def name_words(entity: Entity) -> set[str]:
    """Words of an entity's names that a caption showing it would contain."""
    words: set[str] = set()
    for text in (entity.name, entity.label):
        words.update(w.lower() for w in _WORD.findall(text) if w.lower() not in _COMMON)
    return words


def names_it(text: str, entities: list[Entity]) -> bool:
    """Whether a caption names at least one of the entities."""
    found = {w.lower() for w in _WORD.findall(text)}
    return any(name_words(e) & found for e in entities if name_words(e))
