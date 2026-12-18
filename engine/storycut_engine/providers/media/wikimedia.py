"""Wikimedia Commons: paintings, engravings, maps, historical photos. API without a key.

One request per query: a full-text search over files (namespace 6) with image info, a scaled
copy up to 2560 px wide and license metadata. Files without a usable license are dropped.

Music (kind "audio") is searched the same way among audio files: public-domain recordings of
classical music (Musopen, military bands). Commons keeps an MP3 copy of every recording
(often FLAC of 100 MB and more), which is the one downloaded.
"""

from __future__ import annotations

import asyncio
import re
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import (
    USER_AGENT,
    MediaCandidate,
    MediaKind,
    SearchRequest,
    music_license_allowed,
    needs_attribution,
    normalize_license,
    plain_text,
)

API = "https://commons.wikimedia.org/w/api.php"
DOWNLOAD_WIDTH = 2560
THUMB_WIDTH = 330
IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp")
_THUMB_WIDTH = re.compile(rf"/{DOWNLOAD_WIDTH}px-")
AUDIO_EXT = (".mp3", ".ogg", ".oga")
# Shorter recordings are fragments, signals and spoken word, not a bed for a chapter.
MIN_MUSIC_S = 60
META_FILTER = "LicenseShortName|LicenseUrl|Artist|ObjectName|Credit"
# API error codes that mean "overloaded, ask again shortly" (search cluster busy, rate limit,
# replication lag, read-only maintenance). They are retried after these pauses (seconds).
BUSY_CODES = ("too-busy", "ratelimited", "maxlag", "readonly")
RETRY_DELAYS: tuple[float, ...] = (2.0, 5.0)


def is_busy(error: Any) -> bool:
    code = str(error.get("code", "")) if isinstance(error, dict) else str(error)
    return any(busy in code for busy in BUSY_CODES)


class WikimediaProvider:
    info = ProviderInfo(
        id="wikimedia",
        category="media",
        mode="free_api",
        name="Wikimedia Commons",
        license="wikimedia",
        needs_key=False,
        key_url=None,
    )
    kinds: tuple[MediaKind, ...] = ("image", "audio")

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def _query(self, params: dict[str, Any]) -> dict[str, Any]:
        for delay in RETRY_DELAYS:
            try:
                return await self._query_once(params)
            except ProviderError as exc:
                if exc.kind != "unavailable":
                    raise
            await asyncio.sleep(delay)
        return await self._query_once(params)

    async def _query_once(self, params: dict[str, Any]) -> dict[str, Any]:
        try:
            response = await self._http.get(
                API,
                params={"action": "query", "format": "json", "formatversion": "2", **params},
                headers={"User-Agent": USER_AGENT},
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
        if "error" in data:
            if is_busy(data["error"]):
                raise ProviderError(
                    self.info.id,
                    "unavailable",
                    "Commons search is overloaded right now, try again in a few minutes",
                )
            raise ProviderError(self.info.id, "bad_request", str(data["error"])[:300])
        return data

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind == "audio":
            return await self._search_audio(request)
        if request.kind != "image":
            return []
        data = await self._query(
            {
                "generator": "search",
                "gsrsearch": f"{request.query} filetype:bitmap",
                "gsrnamespace": "6",
                "gsrlimit": str(min(50, request.limit)),
                "prop": "imageinfo",
                "iiprop": "url|size|mime|extmetadata",
                "iiurlwidth": str(DOWNLOAD_WIDTH),
                "iiextmetadatafilter": META_FILTER,
            }
        )
        pages = sorted(data.get("query", {}).get("pages", []), key=lambda p: p.get("index", 0))
        out: list[MediaCandidate] = []
        for page in pages:
            candidate = self._candidate(page, len(out))
            if candidate:
                out.append(candidate)
        return out

    async def files(self, names: list[str], rank: int = 0) -> list[MediaCandidate]:
        """Pictures by their Commons file names (a Wikidata entity's own image, ADR 0093)."""
        if not names:
            return []
        data = await self._query(
            {
                "titles": "|".join(f"File:{n}" for n in names[:20]),
                "prop": "imageinfo",
                "iiprop": "url|size|mime|extmetadata",
                "iiurlwidth": str(DOWNLOAD_WIDTH),
                "iiextmetadatafilter": META_FILTER,
            }
        )
        out: list[MediaCandidate] = []
        for page in data.get("query", {}).get("pages", []):
            candidate = self._candidate(page, rank + len(out))
            if candidate:
                out.append(candidate)
        return out

    async def _search_audio(self, request: SearchRequest) -> list[MediaCandidate]:
        data = await self._query(
            {
                "generator": "search",
                "gsrsearch": f"{request.query} filetype:audio",
                "gsrnamespace": "6",
                "gsrlimit": str(min(50, request.limit)),
                # videoinfo is imageinfo plus the transcoded copies (derivatives).
                "prop": "videoinfo",
                "viprop": "url|size|mime|extmetadata|derivatives",
                "viextmetadatafilter": META_FILTER,
            }
        )
        pages = sorted(data.get("query", {}).get("pages", []), key=lambda p: p.get("index", 0))
        out: list[MediaCandidate] = []
        for page in pages:
            candidate = audio_candidate(page, len(out))
            if candidate:
                out.append(candidate)
        return out

    def _candidate(self, page: dict[str, Any], rank: int) -> MediaCandidate | None:
        info = (page.get("imageinfo") or [None])[0]
        if not info or not str(info.get("mime", "")).startswith("image/"):
            return None
        download = str(info.get("thumburl") or info.get("url") or "")
        if not download.lower().split("?")[0].endswith(IMAGE_EXT):
            return None
        width = int(info.get("thumbwidth") or info.get("width") or 0)
        height = int(info.get("thumbheight") or info.get("height") or 0)
        if not width or not height:
            return None
        thumb = (
            _THUMB_WIDTH.sub(f"/{THUMB_WIDTH}px-", download) if "/thumb/" in download else download
        )
        title, author, license_name, license_url, page_url, attribution = _described(page, info)
        return MediaCandidate(
            id=f"wikimedia:{page.get('pageid')}",
            provider=self.info.id,
            kind="image",
            title=title,
            page_url=page_url,
            thumb_url=thumb,
            download_url=download,
            width=width,
            height=height,
            author=author,
            license=license_name,
            license_url=license_url,
            attribution=attribution,
            rank=rank,
        )

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="Constantinople", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")


def _described(
    page: dict[str, Any], info: dict[str, Any]
) -> tuple[str, str, str, str | None, str, str]:
    """Title, author, license, license URL, page URL and attribution of a file."""
    meta = info.get("extmetadata") or {}

    def field(name: str) -> str:
        return plain_text((meta.get(name) or {}).get("value"))

    title = field("ObjectName") or str(page.get("title", "")).removeprefix("File:")
    title = re.sub(r"\.\w{3,4}$", "", title)
    author = field("Artist")[:200] or field("Credit")[:200]
    license_name = normalize_license(field("LicenseShortName"))
    license_url = field("LicenseUrl") or None
    page_url = str(info.get("descriptionurl") or "")
    attribution = ""
    if needs_attribution(license_name) or license_name in ("PD", "CC0"):
        by = f" by {author}" if author else ""
        attribution = f'"{title}"{by}, {license_name}, via Wikimedia Commons, {page_url}'
    return title, author, license_name, license_url, page_url, attribution


def _audio_file(info: dict[str, Any]) -> str:
    """The MP3 copy of a recording, else the original when it is MP3 or Ogg."""
    for derivative in info.get("derivatives") or []:
        if isinstance(derivative, dict) and str(derivative.get("type", "")).startswith(
            "audio/mpeg"
        ):
            return str(derivative.get("src") or "")
    original = str(info.get("url") or "")
    return original if original.lower().split("?")[0].endswith(AUDIO_EXT) else ""


def audio_candidate(page: dict[str, Any], rank: int) -> MediaCandidate | None:
    info = (page.get("videoinfo") or page.get("imageinfo") or [None])[0]
    if not info or not str(info.get("mime", "")).startswith(("audio/", "application/ogg")):
        return None
    download = _audio_file(info)
    seconds = float(info.get("duration") or 0)
    if not download or seconds < MIN_MUSIC_S:
        return None
    title, author, license_name, license_url, page_url, attribution = _described(page, info)
    if not music_license_allowed(license_name):
        return None
    return MediaCandidate(
        id=f"wikimedia:{page.get('pageid')}",
        provider="wikimedia",
        kind="audio",
        title=title,
        page_url=page_url,
        thumb_url="",
        download_url=download,
        width=0,
        height=0,
        duration_us=round(seconds * 1_000_000),
        author=author,
        license=license_name,
        license_url=license_url,
        attribution=attribution,
        rank=rank,
    )
