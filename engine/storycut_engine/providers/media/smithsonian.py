"""Smithsonian Open Access: museums of the Smithsonian Institution. Free api.data.gov key.

One search request: the query asks only for objects with CC0 images. Every object lists its
media with their full pixel sizes; the picture is downloaded from the image delivery service
scaled to at most MAX_SIDE pixels on its longer side (the full files run to 8000 px and tens
of megabytes). Both the API and the image service answer cross-origin requests.
"""

from __future__ import annotations

import re
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest, plain_text

API = "https://api.si.edu/openaccess/api/v1.0/search"
DELIVERY = "https://ids.si.edu/ids/deliveryService"
CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
ROWS = 20
MAX_SIDE = 2560
THUMB_SIDE = 400
# Labels of `freetext.name` entries that name the maker of an object (compared in lower case).
AUTHOR_LABELS = (
    "artist",
    "author",
    "creator",
    "maker",
    "print maker",
    "designer",
    "photographer",
    "photograph by",
    "engraver",
    "lithographer",
    "printer",
    "original artist",
    "written by",
    "manufacturer",
)
_IDS_ID = re.compile(r"^[\w.-]+$")


def _first_text(entries: Any, labels: tuple[str, ...] | None = None) -> str:
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, dict):
            continue
        if labels is None or str(entry.get("label") or "").strip().lower() in labels:
            text = str(entry.get("content") or "").strip()
            if text:
                return text
    return ""


def _name(text: str) -> str:
    """The maker's name without nationality and lifespan.

    'Allen Carter Redwood, American, 1844 - 1922' -> 'Allen Carter Redwood';
    'Luxton, J' -> 'Luxton, J'; 'Barbelle 1888-1957' -> 'Barbelle'.
    """
    parts = [p.strip() for p in re.sub(r"[\s,]*\d.*$", "", text).split(",")]
    parts = [p for p in parts if p]
    if not parts:
        return ""
    # 'First Last, Nationality': the first part is the whole name.
    name = parts[0] if " " in parts[0] or len(parts) == 1 else ", ".join(parts[:2])
    return name[:200]


def _int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def scaled(width: int, height: int, max_side: int = MAX_SIDE) -> tuple[int, int]:
    """Size of a picture delivered with `max`: the longer side at most max_side, never enlarged."""
    if not width or not height:
        return 0, 0
    factor = min(1.0, max_side / max(width, height))
    return round(width * factor), round(height * factor)


def smithsonian_candidate(row: dict[str, Any], rank: int) -> MediaCandidate | None:
    content = row.get("content") or {}
    if not isinstance(content, dict):
        return None
    described = content.get("descriptiveNonRepeating") or {}
    freetext = content.get("freetext") or {}
    if not isinstance(described, dict) or not isinstance(freetext, dict):
        return None
    media = (described.get("online_media") or {}).get("media") or []
    picture = next(
        (
            m
            for m in media
            if isinstance(m, dict)
            and m.get("type") == "Images"
            and (m.get("usage") or {}).get("access") == "CC0"
            and _IDS_ID.match(str(m.get("idsId") or ""))
        ),
        None,
    )
    if picture is None:
        return None
    ids_id = str(picture["idsId"])
    width, height = scaled(_int(picture.get("width")), _int(picture.get("height")))
    record_id = str(described.get("record_ID") or row.get("id") or ids_id)
    title = plain_text(str(row.get("title") or "")) or record_id
    title = title[:200]
    date = _first_text(freetext.get("date"))[:60]
    shown = f"{title} ({date})" if date and date not in title else title
    author = _name(_first_text(freetext.get("name"), AUTHOR_LABELS))
    museum = str(described.get("data_source") or "").strip()[:200]
    page_url = str(
        described.get("record_link") or f"https://collections.si.edu/search/detail/{row.get('url')}"
    )
    by = f" by {author}" if author else ""
    holder = f"{museum}, Smithsonian Institution" if museum else "Smithsonian Institution"
    return MediaCandidate(
        id=f"smithsonian:{record_id}",
        provider="smithsonian",
        kind="image",
        title=shown,
        page_url=page_url,
        thumb_url=f"{DELIVERY}?id={ids_id}&max={THUMB_SIDE}",
        download_url=f"{DELIVERY}?id={ids_id}&max={MAX_SIDE}",
        width=width,
        height=height,
        author=author,
        license="CC0",
        license_url=CC0_URL,
        attribution=f'"{shown}"{by}, CC0, {holder}, {page_url}',
        rank=rank,
    )


def search_query(query: str) -> str:
    return f'({query}) AND online_media_type:"Images" AND media_usage:"CC0"'


class SmithsonianProvider:
    info = ProviderInfo(
        id="smithsonian",
        category="media",
        mode="free_api",
        name="Smithsonian Open Access",
        license="smithsonian",
        needs_key=True,
        key_url="https://api.data.gov/signup/",
    )
    kinds: tuple[MediaKind, ...] = ("image",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "image":
            return []
        if not key:
            raise ProviderError(self.info.id, "no_key", "API key is not set")
        params = {
            "q": search_query(request.query),
            "rows": str(min(ROWS, request.limit)),
            "api_key": key,
        }
        try:
            response = await self._http.get(
                API, params=params, headers={"User-Agent": USER_AGENT}, timeout=30
            )
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", type(exc).__name__) from exc
        if response.status_code != 200:
            # The key travels in the URL; never let an echo of it reach the logs.
            text = response.text[:300].replace(key, "***")
            raise ProviderError(self.info.id, classify_status(response.status_code), text)
        try:
            data = response.json()
        except ValueError as exc:
            raise ProviderError(self.info.id, "bad_response", "not JSON") from exc
        found = data.get("response") if isinstance(data, dict) else None
        rows = found.get("rows") if isinstance(found, dict) else None
        out: list[MediaCandidate] = []
        for row in rows if isinstance(rows, list) else []:
            candidate = smithsonian_candidate(row, len(out)) if isinstance(row, dict) else None
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="Lincoln", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
