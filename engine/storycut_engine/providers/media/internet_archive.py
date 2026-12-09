"""Internet Archive: uploaded photo collections, scans, posters. API without a key.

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
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest, license_allowed

SEARCH_API = "https://archive.org/advancedsearch.php"
METADATA_API = "https://archive.org/metadata"
ITEMS = 10
# Smaller originals are icons and thumbnails rather than pictures for a 1080p frame.
MIN_FILE_BYTES = 40_000
LICENSE_QUERY = "(licenseurl:*publicdomain* OR licenseurl:*\\/by\\/* OR licenseurl:*\\/by-sa\\/*)"
_CC_URL = re.compile(r"creativecommons\.org/licenses/([a-z-]+)/([\d.]+)", re.IGNORECASE)


def license_from_url(url: str) -> str:
    """'…/licenses/by-sa/2.0/' → 'CC-BY-SA-2.0', '…/publicdomain/zero/1.0/' → 'CC0'."""
    lower = url.lower()
    if "creativecommons.org/publicdomain/zero" in lower:
        return "CC0"
    if "creativecommons.org/publicdomain/mark" in lower:
        return "PD"
    match = _CC_URL.search(lower)
    if match:
        return "-".join(["CC", *match.group(1).upper().split("-"), match.group(2)])
    return "unknown"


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


def archive_candidate(item: dict[str, Any], rank: int) -> MediaCandidate | None:
    meta = item.get("metadata")
    if not isinstance(meta, dict):
        return None
    identifier = _text(meta.get("identifier"))
    license_url = _text(meta.get("licenseurl"))
    license_name = license_from_url(license_url)
    picture = _picture(item.get("files") or [])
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
        kind="image",
        title=shown,
        page_url=page_url,
        thumb_url=f"https://archive.org/services/img/{identifier}",
        download_url=f"https://archive.org/download/{identifier}/{quote(picture['name'])}",
        width=0,
        height=0,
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
    kinds: tuple[MediaKind, ...] = ("image",)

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
        if request.kind != "image":
            return []
        found = await self._get(
            SEARCH_API,
            {
                "q": f"({request.query}) AND mediatype:image AND {LICENSE_QUERY}",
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
            candidate = archive_candidate(item, len(out)) if item else None
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="castle", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
