"""The Cleveland Museum of Art: paintings, prints, drawings, photos. Open Access API, no key.

One request per query. Only CC0 objects with an image are asked for. Every object lists its
copies with their pixel sizes: the "print" copy (up to about 3400 px) is downloaded, else
"web"; the "full" copy is a TIFF of tens of megabytes and is never used.

The image server does not answer cross-origin requests, so the web version has no such source.
"""

from __future__ import annotations

from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest

API = "https://openaccess-api.clevelandart.org/api/artworks/"
CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
# Copies in the order they are preferred for download.
DOWNLOAD_COPIES = ("print", "web")
LIMIT = 20


def _size(copy: dict[str, Any]) -> tuple[int, int]:
    try:
        return int(copy.get("width") or 0), int(copy.get("height") or 0)
    except (TypeError, ValueError):
        return 0, 0


def _author(obj: dict[str, Any]) -> str:
    """'Antoine-Jean Gros (French, 1771-1835)' -> 'Antoine-Jean Gros'."""
    for creator in obj.get("creators") or []:
        if isinstance(creator, dict) and creator.get("description"):
            return str(creator["description"]).split(" (", 1)[0].strip()[:200]
    return ""


def cleveland_candidate(obj: dict[str, Any], rank: int) -> MediaCandidate | None:
    if obj.get("share_license_status") != "CC0":
        return None
    images = obj.get("images") or {}
    if not isinstance(images, dict):
        return None
    copies = [images.get(name) for name in DOWNLOAD_COPIES]
    best = next((c for c in copies if isinstance(c, dict) and c.get("url") and all(_size(c))), None)
    if best is None:
        return None
    url = str(best["url"])
    if not url.lower().endswith((".jpg", ".jpeg", ".png")):
        return None
    width, height = _size(best)
    web = images.get("web")
    thumb = str(web["url"]) if isinstance(web, dict) and web.get("url") else url
    object_id = obj.get("id")
    accession = str(obj.get("accession_number") or object_id)
    title = str(obj.get("title") or accession)[:200]
    date = str(obj.get("creation_date") or "")
    shown = f"{title} ({date})" if date else title
    author = _author(obj)
    by = f" by {author}" if author else ""
    page_url = str(obj.get("url") or f"https://clevelandart.org/art/{accession}")
    return MediaCandidate(
        id=f"cleveland:{object_id}",
        provider="cleveland",
        kind="image",
        title=shown,
        page_url=page_url,
        thumb_url=thumb,
        download_url=url,
        width=width,
        height=height,
        author=author,
        license="CC0",
        license_url=CC0_URL,
        attribution=f'"{shown}"{by}, CC0, The Cleveland Museum of Art, {page_url}',
        rank=rank,
    )


class ClevelandProvider:
    info = ProviderInfo(
        id="cleveland",
        category="media",
        mode="free_api",
        name="The Cleveland Museum of Art",
        license="cleveland",
        needs_key=False,
        key_url=None,
    )
    kinds: tuple[MediaKind, ...] = ("image",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "image":
            return []
        params = {
            "q": request.query,
            "cc0": "1",
            "has_image": "1",
            "limit": str(min(LIMIT, request.limit)),
        }
        try:
            response = await self._http.get(
                API, params=params, headers={"User-Agent": USER_AGENT}, timeout=30
            )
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
        out: list[MediaCandidate] = []
        for obj in (data or {}).get("data") or []:
            candidate = cleveland_candidate(obj, len(out)) if isinstance(obj, dict) else None
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="Napoleon", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
