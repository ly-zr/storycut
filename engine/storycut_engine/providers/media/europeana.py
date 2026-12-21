"""Europeana: pictures of European museums, libraries and archives. Free API key.

One search request: `reusability=open` keeps PD, CC0, CC BY and CC BY-SA items, and the
licence is checked again on every item from its rights URL. Only large pictures (over about
one megapixel) in JPEG or PNG are asked for. The file lies at the holding institution
(`edmIsShownBy`); its pixel size is not given, so it stays 0 ("unknown") and is measured when
the file is downloaded.
"""

from __future__ import annotations

import re
from typing import Any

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

SEARCH_API = "https://api.europeana.eu/record/v2/search.json"
ITEM_PAGE = "https://www.europeana.eu/item"
ROWS = 20
# Facet values of IMAGE_SIZE: small (<0.5 MP), medium (0.5-1 MP), large (1-4 MP), extra_large.
SIZES = ("large", "extra_large")
# Files the program reads; many institutions offer only TIFF masters, which are left out.
MIME_TYPES = ("image/jpeg", "image/png")


def _first(value: Any) -> str:
    """Europeana fields are lists: the first non-empty value that is not a link."""
    values = value if isinstance(value, list) else [value]
    for item in values:
        text = str(item or "").strip()
        if text and not text.startswith(("http://", "https://", "#")):
            return text
    return ""


def europeana_candidate(item: dict[str, Any], rank: int) -> MediaCandidate | None:
    record_id = str(item.get("id") or "")
    rights = item.get("rights") or []
    license_url = str(rights[0] if isinstance(rights, list) and rights else rights or "")
    license_name = license_from_url(license_url)
    shown_by = item.get("edmIsShownBy") or []
    download = str(shown_by[0] if isinstance(shown_by, list) and shown_by else "")
    if (
        not re.match(r"^/[\w-]+/[^\s]+$", record_id)
        or not download.startswith(("http://", "https://"))
        or not license_allowed(license_name)
    ):
        return None
    preview = item.get("edmPreview") or []
    thumb = str(preview[0] if isinstance(preview, list) and preview else "") or download
    title = (_first(item.get("title")) or record_id)[:200]
    year = _first(item.get("year"))[:4]
    if not re.match(r"\d{3,4}$", year):
        year = ""
    author = _first(item.get("dcCreator"))[:200]
    holder = _first(item.get("dataProvider"))[:200]
    shown = f"{title} ({year})" if year and year not in title else title
    page_url = f"{ITEM_PAGE}{record_id}"
    by = f" by {author}" if author else ""
    via = f"{holder} via Europeana" if holder else "Europeana"
    return MediaCandidate(
        id=f"europeana:{record_id.lstrip('/')}",
        provider="europeana",
        kind="image",
        title=shown,
        page_url=page_url,
        thumb_url=thumb,
        download_url=download,
        width=0,
        height=0,
        author=author,
        license=license_name,
        license_url=license_url,
        attribution=f'"{shown}"{by}, {license_name}, {via}, {page_url}',
        rank=rank,
    )


class EuropeanaProvider:
    info = ProviderInfo(
        id="europeana",
        category="media",
        mode="free_api",
        name="Europeana",
        license="europeana",
        needs_key=True,
        key_url="https://pro.europeana.eu/page/get-api",
    )
    kinds: tuple[MediaKind, ...] = ("image",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "image":
            return []
        if not key:
            raise ProviderError(self.info.id, "no_key", "API key is not set")
        params: list[tuple[str, str]] = [
            ("wskey", key),
            ("query", request.query),
            ("qf", "TYPE:IMAGE"),
            *(("qf", f"IMAGE_SIZE:{size}") for size in SIZES),
            *(("qf", f"MIME_TYPE:{mime}") for mime in MIME_TYPES),
            ("reusability", "open"),
            ("media", "true"),
            ("thumbnail", "true"),
            ("profile", "minimal"),
            ("rows", str(min(ROWS, request.limit))),
        ]
        try:
            response = await self._http.get(
                SEARCH_API, params=params, headers={"User-Agent": USER_AGENT}, timeout=30
            )
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", type(exc).__name__) from exc
        if response.status_code != 200:
            # The body echoes the key ("apikey"); never log it.
            text = response.text[:300].replace(key, "***")
            raise ProviderError(self.info.id, classify_status(response.status_code), text)
        try:
            data = response.json()
        except ValueError as exc:
            raise ProviderError(self.info.id, "bad_response", "not JSON") from exc
        items = data.get("items") if isinstance(data, dict) else None
        out: list[MediaCandidate] = []
        for item in items if isinstance(items, list) else []:
            candidate = europeana_candidate(item, len(out)) if isinstance(item, dict) else None
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="castle", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
