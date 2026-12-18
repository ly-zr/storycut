"""Pexels: modern photos and video clips. Free API key (200 requests/hour)."""

from __future__ import annotations

from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest

PHOTOS = "https://api.pexels.com/v1/search"
VIDEOS = "https://api.pexels.com/videos/search"
DOWNLOAD_WIDTH = 2560
# Video files: the largest one not wider than this (1080p is what the export needs).
MAX_VIDEO_WIDTH = 1920
LICENSE_URL = "https://www.pexels.com/license/"


def best_video_file(files: list[dict[str, Any]]) -> dict[str, Any] | None:
    mp4 = [
        f for f in files if f.get("file_type") == "video/mp4" and f.get("width") and f.get("link")
    ]
    fitting = [f for f in mp4 if int(f["width"]) <= MAX_VIDEO_WIDTH]
    if fitting:
        return max(fitting, key=lambda f: int(f["width"]))
    return min(mp4, key=lambda f: int(f["width"])) if mp4 else None


class PexelsProvider:
    info = ProviderInfo(
        id="pexels",
        category="media",
        mode="free_api",
        name="Pexels",
        license="pexels",
        needs_key=True,
        key_url="https://www.pexels.com/api/new/",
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
                params=params,
                headers={"Authorization": key, "User-Agent": USER_AGENT},
                timeout=30,
            )
        except httpx.HTTPError as exc:
            raise ProviderError(self.info.id, "unavailable", type(exc).__name__) from exc
        if response.status_code != 200:
            raise ProviderError(
                self.info.id, classify_status(response.status_code), response.text[:300]
            )
        try:
            data: dict[str, Any] = response.json()
        except ValueError as exc:
            raise ProviderError(self.info.id, "bad_response", "not JSON") from exc
        return data

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        params = {
            "query": request.query,
            "orientation": "landscape",
            "per_page": str(min(40, request.limit)),
        }
        if request.kind == "video":
            data = await self._get(VIDEOS, params, key)
            return [c for i, v in enumerate(data.get("videos", [])) if (c := self._video(v, i))]
        data = await self._get(PHOTOS, params, key)
        return [c for i, p in enumerate(data.get("photos", [])) if (c := self._photo(p, i))]

    def _photo(self, photo: dict[str, Any], rank: int) -> MediaCandidate | None:
        src = photo.get("src") or {}
        original = str(src.get("original") or "")
        width, height = int(photo.get("width") or 0), int(photo.get("height") or 0)
        if not original or not width or not height:
            return None
        scale = min(1.0, DOWNLOAD_WIDTH / width)
        author = str(photo.get("photographer") or "")
        page = str(photo.get("url") or "")
        return MediaCandidate(
            id=f"pexels:photo:{photo.get('id')}",
            provider=self.info.id,
            kind="image",
            title=str(photo.get("alt") or ""),
            page_url=page,
            thumb_url=str(src.get("medium") or src.get("small") or original),
            download_url=f"{original}?auto=compress&cs=tinysrgb&w={min(width, DOWNLOAD_WIDTH)}",
            width=round(width * scale),
            height=round(height * scale),
            author=author,
            license="Pexels",
            license_url=LICENSE_URL,
            attribution=f"Photo by {author} on Pexels, {page}" if author else f"Pexels, {page}",
            rank=rank,
        )

    def _video(self, video: dict[str, Any], rank: int) -> MediaCandidate | None:
        file = best_video_file(video.get("video_files") or [])
        if not file:
            return None
        author = str((video.get("user") or {}).get("name") or "")
        page = str(video.get("url") or "")
        return MediaCandidate(
            id=f"pexels:video:{video.get('id')}",
            provider=self.info.id,
            kind="video",
            title="",
            page_url=page,
            thumb_url=str(video.get("image") or ""),
            download_url=str(file["link"]),
            width=int(file.get("width") or 0),
            height=int(file.get("height") or 0),
            duration_us=int(video.get("duration") or 0) * 1_000_000,
            author=author,
            license="Pexels",
            license_url=LICENSE_URL,
            attribution=f"Video by {author} on Pexels, {page}" if author else f"Pexels, {page}",
            rank=rank,
        )

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="ocean", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
