"""Incompetech: about 1,400 pieces of music by Kevin MacLeod under CC BY 4.0. No key.

The whole catalogue is one JSON file (pieces.json) with the mood ("feel"), instruments, genre
and length of every piece; it is read once a day and searched locally. A query is a list of
words: a piece scores for every word found in its mood (most), genre, instruments and text;
a word with a leading "-" rules a piece out ("-synths"). A piece must share at least one mood
with the query. The site sends no CORS headers, so
the web version cannot use it (docs/media-sources.md).
"""

from __future__ import annotations

import re
import time
from typing import Any
from urllib.parse import quote

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest

BASE = "https://incompetech.com/music/royalty-free"
CATALOG = f"{BASE}/pieces.json"
FILES = f"{BASE}/mp3-royaltyfree/"
LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/"
CATALOG_TTL_S = 24 * 3600
# Genre ids of the catalogue (genre.json); they rarely change.
GENRES: dict[str, str] = {
    "2": "African",
    "3": "Blues",
    "4": "Classical",
    "5": "Contemporary",
    "6": "Disco",
    "7": "Electronica",
    "8": "Funk",
    "9": "Holiday",
    "10": "Horror",
    "11": "Jazz",
    "12": "Latin",
    "13": "Modern",
    "14": "Musical",
    "15": "Polka",
    "16": "Pop",
    "18": "Reggae",
    "19": "Rock",
    "20": "Silent Film Score",
    "21": "Ska",
    "22": "Soundtrack",
    "23": "Stings",
    "24": "Unclassifiable",
    "25": "World",
    "26": "Urban",
}
# Short pieces are stings and jingles, not a bed for a chapter.
MIN_LENGTH_S = 60
# Weights of a query word found in each field.
WEIGHTS = (("feel", 3.0), ("genre", 2.0), ("instruments", 1.5), ("text", 0.5))
_WORD = re.compile(r"[a-z0-9]+")


def _words(text: str) -> set[str]:
    return set(_WORD.findall(text.lower()))


def length_s(text: str) -> int:
    """'00:05:07' → 307; anything else → 0."""
    parts = str(text or "").split(":")
    if not parts or not all(p.strip().isdigit() for p in parts):
        return 0
    total = 0
    for part in parts:
        total = total * 60 + int(part)
    return total


def _fields(piece: dict[str, Any]) -> dict[str, set[str]]:
    return {
        "feel": _words(str(piece.get("feel") or "")),
        "genre": _words(GENRES.get(str(piece.get("genre") or ""), "")),
        "instruments": _words(str(piece.get("instruments") or "")),
        "text": _words(f"{piece.get('title') or ''} {piece.get('description') or ''}"),
    }


def _stem(word: str) -> str:
    """Plural and singular of instruments meet: 'strings' / 'string', 'drums' / 'drum'."""
    return word[:-1] if len(word) > 3 and word.endswith("s") else word


def match(piece: dict[str, Any], want: list[str], avoid: list[str]) -> float:
    """How well a piece answers the query words; 0 when it shares no mood or is ruled out."""
    fields = {name: {_stem(w) for w in words} for name, words in _fields(piece).items()}
    every = set().union(*fields.values())
    if any(_stem(word) in every for word in avoid):
        return 0.0
    # A piece must share a mood with the query: instruments alone do not make it fit.
    if not any(_stem(word) in fields["feel"] for word in want):
        return 0.0
    value = 0.0
    for word in want:
        stem = _stem(word)
        value += max((weight for name, weight in WEIGHTS if stem in fields[name]), default=0.0)
    return value


def parse_query(query: str) -> tuple[list[str], list[str]]:
    want: list[str] = []
    avoid: list[str] = []
    for token in query.lower().split():
        target = avoid if token.startswith("-") else want
        target.extend(_WORD.findall(token))
    return want, avoid


def candidate(piece: dict[str, Any], rank: int) -> MediaCandidate | None:
    filename = str(piece.get("filename") or "")
    title = " ".join(str(piece.get("title") or "").split())
    seconds = length_s(str(piece.get("length") or ""))
    if not filename.lower().endswith(".mp3") or not title or seconds < MIN_LENGTH_S:
        return None
    isrc = str(piece.get("isrc") or "")
    page = f"{BASE}/index.html?isrc={isrc}" if isrc else f"{BASE}/music.html"
    feel = [f.strip() for f in str(piece.get("feel") or "").split(",") if f.strip()]
    instruments = [i.strip() for i in str(piece.get("instruments") or "").split(",") if i.strip()]
    genre = GENRES.get(str(piece.get("genre") or ""))
    return MediaCandidate(
        id=f"incompetech:{piece.get('uuid') or isrc or filename}",
        provider="incompetech",
        kind="audio",
        title=title,
        page_url=page,
        thumb_url="",
        download_url=FILES + quote(filename),
        width=0,
        height=0,
        duration_us=seconds * 1_000_000,
        author="Kevin MacLeod",
        license="CC-BY-4.0",
        license_url=LICENSE_URL,
        attribution=(
            f'"{title}" Kevin MacLeod (incompetech.com), '
            f"Licensed under Creative Commons: By Attribution 4.0, {LICENSE_URL}"
        ),
        rank=rank,
        tags=[*feel, *([genre] if genre else []), *instruments][:10],
    )


class IncompetechProvider:
    info = ProviderInfo(
        id="incompetech",
        category="media",
        mode="free_api",
        name="Incompetech (Kevin MacLeod)",
        license="CC-BY-4.0",
        needs_key=False,
        key_url=None,
    )
    kinds: tuple[MediaKind, ...] = ("audio",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http
        self._catalog: list[dict[str, Any]] = []
        self._loaded_at = 0.0

    async def catalog(self) -> list[dict[str, Any]]:
        if self._catalog and time.time() - self._loaded_at < CATALOG_TTL_S:
            return self._catalog
        try:
            response = await self._http.get(CATALOG, headers={"User-Agent": USER_AGENT}, timeout=60)
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", type(exc).__name__) from exc
        if response.status_code != 200:
            raise ProviderError(
                self.info.id, classify_status(response.status_code), response.text[:300]
            )
        try:
            data = response.json()
        except ValueError as exc:
            raise ProviderError(self.info.id, "bad_response", "not JSON") from exc
        if not isinstance(data, list):
            raise ProviderError(self.info.id, "bad_response", "the catalogue is not a list")
        self._catalog = [p for p in data if isinstance(p, dict)]
        self._loaded_at = time.time()
        return self._catalog

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "audio":
            return []
        want, avoid = parse_query(request.query)
        if not want:
            return []
        scored: list[tuple[float, int, dict[str, Any]]] = []
        for index, piece in enumerate(await self.catalog()):
            value = match(piece, want, avoid)
            if value > 0:
                scored.append((value, index, piece))
        # Best match first; among equals, the catalogue order (newest first).
        scored.sort(key=lambda item: (-item[0], item[1]))
        out: list[MediaCandidate] = []
        for _, _, piece in scored:
            found = candidate(piece, len(out))
            if found:
                out.append(found)
            if len(out) >= request.limit:
                break
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="epic", kind="audio", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
