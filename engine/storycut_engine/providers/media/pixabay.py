"""Pixabay: photos, illustrations and video clips. Free API key.

The API gives images up to 1280 px wide (larger sizes need approval by Pixabay); search
results must be cached for 24 hours, which the search cache does (pipeline/media.py).
"""

from __future__ import annotations

from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest

PHOTOS = "https://pixabay.com/api/"
VIDEOS = "https://pixabay.com/api/videos/"
LICENSE_URL = "https://pixabay.com/service/license-summary/"
VIDEO_SIZES = ("large", "medium", "small", "tiny")
MAX_VIDEO_WIDTH = 1920


class PixabayProvider:
    info = ProviderInfo(
        id="pixabay",
        category="media",
        mode="free_api",
        name="Pixabay",
        license="pixabay",
        needs_key=True,
        key_url="https://pixabay.com/api/docs/",
    )
    kinds: tuple[MediaKind, ...] = ("image", "video")

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def _get(self, url: str, params: dict[str, str], key: str | None) -> dict[str, Any]:
        if not key:
            raise ProviderError(self.info.id, "no_key", "API key is not set")
        try:
            response = await self._http.get(
                url,
                params={"key": key, **params},
                headers={"User-Agent": USER_AGENT},
                timeout=30,
            )
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", type(exc).__name__) from exc
        if response.status_code != 200:
            # The body may echo the request; never log the key.
            text = response.text[:300].replace(key, "***")
            raise ProviderError(self.info.id, classify_status(response.status_code), text)
        try:
            data: dict[str, Any] = response.json()
        except ValueError as exc:
            raise ProviderError(self.info.id, "bad_response", "not JSON") from exc
        return data

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        params = {
            "q": request.query[:100],
            "safesearch": "true",
            "per_page": str(max(3, min(200, request.limit))),
        }
        if request.kind == "video":
            data = await self._get(VIDEOS, params, key)
            hits = data.get("hits", [])
            return [c for i, hit in enumerate(hits) if (c := self._video(hit, i))]
        data = await self._get(PHOTOS, {**params, "orientation": "horizontal"}, key)
        return [c for i, hit in enumerate(data.get("hits", [])) if (c := self._photo(hit, i))]

    @staticmethod
    def _attribution(kind: str, author: str, page: str) -> str:
        return f"{kind} by {author} on Pixabay, {page}" if author else f"Pixabay, {page}"

    def _photo(self, hit: dict[str, Any], rank: int) -> MediaCandidate | None:
        url = str(hit.get("largeImageURL") or "")
        width, height = int(hit.get("imageWidth") or 0), int(hit.get("imageHeight") or 0)
        if not url or not width or not height:
            return None
        scale = min(1.0, 1280 / width)
        author = str(hit.get("user") or "")
        page = str(hit.get("pageURL") or "")
        return MediaCandidate(
            id=f"pixabay:photo:{hit.get('id')}",
            provider=self.info.id,
            kind="image",
            title=str(hit.get("tags") or ""),
            page_url=page,
            thumb_url=str(hit.get("webformatURL") or hit.get("previewURL") or url),
            download_url=url,
            width=round(width * scale),
            height=round(height * scale),
            author=author,
            license="Pixabay",
            license_url=LICENSE_URL,
            attribution=self._attribution("Image", author, page),
            rank=rank,
        )

    def _video(self, hit: dict[str, Any], rank: int) -> MediaCandidate | None:
        videos = hit.get("videos") or {}
        files = [videos[s] for s in VIDEO_SIZES if (videos.get(s) or {}).get("url")]
        fitting = [f for f in files if 0 < int(f.get("width") or 0) <= MAX_VIDEO_WIDTH]
        file = fitting[0] if fitting else (files[-1] if files else None)
        if not file:
            return None
        author = str(hit.get("user") or "")
        page = str(hit.get("pageURL") or "")
        return MediaCandidate(
            id=f"pixabay:video:{hit.get('id')}",
            provider=self.info.id,
            kind="video",
            title=str(hit.get("tags") or ""),
            page_url=page,
            thumb_url=str(file.get("thumbnail") or ""),
            download_url=str(file["url"]),
            width=int(file.get("width") or 0),
            height=int(file.get("height") or 0),
            duration_us=int(hit.get("duration") or 0) * 1_000_000,
            author=author,
            license="Pixabay",
            license_url=LICENSE_URL,
            attribution=self._attribution("Video", author, page),
            rank=rank,
        )

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="castle", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
