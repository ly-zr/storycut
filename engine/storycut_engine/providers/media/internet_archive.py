"""Internet Archive: uploaded photo collections, scans, posters, and films (newsreels,
Prelinger Archives: public domain). API without a key.

The search (advancedsearch) asks only for image items whose licence URL is public domain,
CC0, CC BY or CC BY-SA; the licence is checked again on every item. Each found item is read
with its own metadata request (at most ITEMS of them, concurrently) to pick its original
picture file. Pixel sizes are not given: they stay 0 ("unknown") and are measured when the
file is downloaded.
"""

from __future__ import annotations

import asyncio
import re
from typing import Any
from urllib.parse import quote

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import (
    USER_AGENT,
    MediaCandidate,
    MediaKind,
    SearchRequest,
    license_allowed,
    license_from_url,
)

SEARCH_API = "https://archive.org/advancedsearch.php"
METADATA_API = "https://archive.org/metadata"
ITEMS = 10
# Smaller originals are icons and thumbnails rather than pictures for a 1080p frame.
MIN_FILE_BYTES = 40_000
LICENSE_QUERY = "(licenseurl:*publicdomain* OR licenseurl:*\\/by\\/* OR licenseurl:*\\/by-sa\\/*)"


def _text(value: Any) -> str:
    """Metadata fields may be lists: the first value is used."""
    if isinstance(value, list):
        value = value[0] if value else ""
    return str(value or "")


def _picture(files: list[Any]) -> dict[str, Any] | None:
    """The largest original JPEG or PNG of an item."""
    best: dict[str, Any] | None = None
    for file in files:
        if not isinstance(file, dict) or file.get("source") != "original":
            continue
        name = str(file.get("name") or "")
        if name.startswith("__ia_") or not name.lower().endswith((".jpg", ".jpeg", ".png")):
            continue
        size_text = str(file.get("size") or "")
        size = int(size_text) if size_text.isdigit() else 0
        if size < MIN_FILE_BYTES:
            continue
        if best is None or size > int(best["size"]):
            best = {"name": name, "size": size}
    return best


# Film files, best first: an original MP4, then the Archive's own H.264 copies.
VIDEO_FORMATS = ("mpeg4", "h.264", "h.264 ia", "512kb mpeg4")


def _seconds(value: Any) -> float | None:
    """A file length: "754.32" or "12:34" / "1:02:03"."""
    text = str(value or "").strip()
    try:
        if ":" in text:
            total = 0.0
            for part in text.split(":"):
                total = total * 60 + float(part)
            return total
        return float(text) if text else None
    except ValueError:
        return None


def _film(files: list[Any]) -> dict[str, Any] | None:
    """The best MP4 file of a film item, with its length when the Archive gives one."""
    best: tuple[int, dict[str, Any]] | None = None
    for file in files:
        if not isinstance(file, dict):
            continue
        name = str(file.get("name") or "")
        fmt = str(file.get("format") or "").lower()
        if name.startswith("__ia_") or not name.lower().endswith(".mp4"):
            continue
        rank = VIDEO_FORMATS.index(fmt) if fmt in VIDEO_FORMATS else len(VIDEO_FORMATS)
        if file.get("source") == "original":
            rank = -1
        if best is None or rank < best[0]:
            seconds = _seconds(file.get("length"))
            best = (rank, {"name": name, "seconds": seconds})
    return best[1] if best else None


def archive_candidate(
    item: dict[str, Any], rank: int, kind: MediaKind = "image"
) -> MediaCandidate | None:
    meta = item.get("metadata")
    if not isinstance(meta, dict):
        return None
    identifier = _text(meta.get("identifier"))
    license_url = _text(meta.get("licenseurl"))
    license_name = license_from_url(license_url)
    files = item.get("files") or []
    picture = _picture(files) if kind == "image" else _film(files)
    if not identifier or picture is None or not license_allowed(license_name):
        return None
    title = (_text(meta.get("title")) or identifier)[:200]
    date = _text(meta.get("date"))[:10]
    if not re.match(r"\d{3,4}(-\d\d){0,2}$", date):
        date = ""  # "n/a", "1892%", "c1900?" and the like are left out
    author = _text(meta.get("creator"))[:200]
    shown = f"{title} ({date})" if date and date not in title else title
    page_url = f"https://archive.org/details/{identifier}"
    by = f" by {author}" if author else ""
    return MediaCandidate(
        id=f"internet_archive:{identifier}",
        provider="internet_archive",
        kind=kind,
        title=shown,
        page_url=page_url,
        thumb_url=f"https://archive.org/services/img/{identifier}",
        download_url=f"https://archive.org/download/{identifier}/{quote(picture['name'])}",
        width=0,
        height=0,
        duration_us=round(picture["seconds"] * 1e6) if picture.get("seconds") else None,
        author=author,
        license=license_name,
        license_url=license_url,
        attribution=f'"{shown}"{by}, {license_name}, via Internet Archive, {page_url}',
        rank=rank,
    )


class InternetArchiveProvider:
    info = ProviderInfo(
        id="internet_archive",
        category="media",
        mode="free_api",
        name="Internet Archive",
        license="internet_archive",
        needs_key=False,
        key_url=None,
    )
    kinds: tuple[MediaKind, ...] = ("image", "video")

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def _get(self, url: str, params: dict[str, str] | None = None) -> Any:
        try:
            response = await self._http.get(
                url, params=params, headers={"User-Agent": USER_AGENT}, timeout=30
            )
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", type(exc).__name__) from exc
        if response.status_code != 200:
            raise ProviderError(
                self.info.id, classify_status(response.status_code), response.text[:300]
            )
        try:
            return response.json()
        except ValueError as exc:
            raise ProviderError(self.info.id, "bad_response", "not JSON") from exc

    async def _item(self, identifier: str) -> dict[str, Any] | None:
        try:
            data = await self._get(f"{METADATA_API}/{quote(identifier)}")
        except ProviderError:
            return None  # one missing item does not spoil the search
        return data if isinstance(data, dict) else None

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind not in ("image", "video"):
            return []
        mediatype = "image" if request.kind == "image" else "movies"
        found = await self._get(
            SEARCH_API,
            {
                "q": f"({request.query}) AND mediatype:{mediatype} AND {LICENSE_QUERY}",
                "fl[]": "identifier",
                "rows": str(min(ITEMS, request.limit)),
                "output": "json",
            },
        )
        docs = ((found or {}).get("response") or {}).get("docs") or []
        ids = [str(d["identifier"]) for d in docs if isinstance(d, dict) and d.get("identifier")]
        items = await asyncio.gather(*(self._item(i) for i in ids[:ITEMS]))
        out: list[MediaCandidate] = []
        for item in items:
            candidate = archive_candidate(item, len(out), request.kind) if item else None  # type: ignore[arg-type]
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="castle", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
