"""NASA Image and Video Library: space, aviation, Earth from orbit. API without a key.

One request per query. Every item lists its copies with their sizes; the "large" copy
(about 1920 px) is downloaded, the "thumb" one shown. NASA material is not protected by
copyright in the USA (NASA media usage guidelines); credit "NASA" is kept as attribution.
"""

from __future__ import annotations

from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, MediaKind, SearchRequest

API = "https://images-api.nasa.gov/search"
GUIDELINES = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
# Copies in the order they are preferred for download.
DOWNLOAD_COPIES = ("large", "medium", "orig")


def _copies(links: list[Any]) -> dict[str, dict[str, Any]]:
    """Copies of an item by name: 'large', 'thumb'... from '...~large.jpg'."""
    out: dict[str, dict[str, Any]] = {}
    for link in links:
        if not isinstance(link, dict) or link.get("render") != "image":
            continue
        href = str(link.get("href") or "")
        name = href.rsplit("~", 1)[-1].rsplit(".", 1)[0] if "~" in href else ""
        if name and href.lower().endswith((".jpg", ".jpeg", ".png")):
            out[name] = link
    return out


def nasa_candidate(item: dict[str, Any], rank: int) -> MediaCandidate | None:
    data = (item.get("data") or [None])[0]
    if not isinstance(data, dict) or data.get("media_type") != "image":
        return None
    nasa_id = str(data.get("nasa_id") or "")
    copies = _copies(item.get("links") or [])
    best = next((copies[name] for name in DOWNLOAD_COPIES if name in copies), None)
    if not nasa_id or best is None:
        return None
    width, height = int(best.get("width") or 0), int(best.get("height") or 0)
    if not width or not height:
        return None
    thumb = copies.get("thumb") or copies.get("small") or best
    title = str(data.get("title") or nasa_id)[:200]
    center = str(data.get("center") or "")
    photographer = str(data.get("photographer") or "")[:200]
    credit = f"NASA/{center}" if center else "NASA"
    author = f"{credit}, {photographer}" if photographer else credit
    page_url = f"https://images.nasa.gov/details/{nasa_id}"
    return MediaCandidate(
        id=f"nasa:{nasa_id}",
        provider="nasa",
        kind="image",
        title=title,
        page_url=page_url,
        thumb_url=str(thumb.get("href")),
        download_url=str(best.get("href")),
        width=width,
        height=height,
        author=author,
        license="PD",
        license_url=GUIDELINES,
        attribution=f'"{title}", {author}, via NASA Image and Video Library, {page_url}',
        rank=rank,
    )


class NasaProvider:
    info = ProviderInfo(
        id="nasa",
        category="media",
        mode="free_api",
        name="NASA Image and Video Library",
        license="nasa",
        needs_key=False,
        key_url=None,
    )
    kinds: tuple[MediaKind, ...] = ("image",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "image":
            return []
        try:
            response = await self._http.get(
                API,
                params={
                    "q": request.query,
                    "media_type": "image",
                    "page_size": str(min(50, request.limit)),
                },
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
            items = response.json().get("collection", {}).get("items", [])
        except (ValueError, AttributeError) as exc:
            raise ProviderError(self.info.id, "bad_response", "unexpected answer") from exc
        out: list[MediaCandidate] = []
        for item in items:
            candidate = nasa_candidate(item, len(out)) if isinstance(item, dict) else None
            if candidate:
                out.append(candidate)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="Apollo 11", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
