"""The Metropolitan Museum of Art: paintings, engravings, armour, antiquities. API without a key.

The search returns object ids only, so each found object is read with its own request (at
most OBJECTS of them, concurrently). Only public-domain objects are asked for: their images
are Open Access, CC0. The API does not give pixel sizes: they stay 0 ("unknown") and are
measured when the file is downloaded.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest

API = "https://collectionapi.metmuseum.org/public/collection/v1.1"
CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
OBJECTS = 10


def met_candidate(obj: dict[str, Any], rank: int) -> MediaCandidate | None:
    image = str(obj.get("primaryImage") or "")
    if not obj.get("isPublicDomain") or not image:
        return None
    object_id = obj.get("objectID")
    title = str(obj.get("title") or "")[:200]
    date = str(obj.get("objectDate") or "")
    author = str(obj.get("artistDisplayName") or "")[:200]
    page_url = str(
        obj.get("objectURL") or f"https://www.metmuseum.org/art/collection/search/{object_id}"
    )
    shown = f"{title} ({date})" if date else title
    by = f" by {author}" if author else ""
    return MediaCandidate(
        id=f"met:{object_id}",
        provider="met",
        kind="image",
        title=shown,
        page_url=page_url,
        thumb_url=str(obj.get("primaryImageSmall") or image),
        download_url=image,
        width=0,
        height=0,
        author=author,
        license="CC0",
        license_url=CC0_URL,
        attribution=f'"{shown}"{by}, CC0, The Metropolitan Museum of Art, {page_url}',
        rank=rank,
    )


class MetProvider:
    info = ProviderInfo(
        id="met",
        category="media",
        mode="free_api",
        name="The Metropolitan Museum of Art",
        license="met",
        needs_key=False,
        key_url=None,
    )
    kinds: tuple[MediaKind, ...] = ("image",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def _get(self, path: str, params: dict[str, str] | None = None) -> Any:
        try:
            response = await self._http.get(
                f"{API}{path}", params=params, headers={"User-Agent": USER_AGENT}, timeout=30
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

    async def _object(self, object_id: int) -> dict[str, Any] | None:
        try:
            data = await self._get(f"/objects/{object_id}")
        except ProviderError:
            return None  # one missing object does not spoil the search
        return data if isinstance(data, dict) else None

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "image":
            return []
        found = await self._get(
            "/search",
            {
                "q": request.query,
                "hasImages": "true",
                "isPublicDomain": "true",
                "limit": str(min(OBJECTS, request.limit)),
            },
        )
        ids = [i for i in (found or {}).get("objectIDs") or [] if isinstance(i, int)]
        objects = await asyncio.gather(*(self._object(i) for i in ids[:OBJECTS]))
        out: list[MediaCandidate] = []
        for obj in objects:
            candidate = met_candidate(obj, len(out)) if obj else None
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="Socrates", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
