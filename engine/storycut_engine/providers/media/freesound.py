"""Freesound: sound effects and ambience recordings. Free API key (ADR 0036).

Only the "sound" kind is served, so music searches never reach it. Every sound has its own
license; CC0 and CC BY are kept, CC BY-NC and Sampling+ are dropped (the videos are
monetized). The file downloaded is the high-quality MP3 preview (128 kbit/s), which the API
gives without OAuth. The key goes in the Authorization header, never in the URL. The API
answers cross-origin requests, so the web version has the same source.
"""

from __future__ import annotations

import re
from typing import Any

import httpx

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status
from .base import USER_AGENT, MediaCandidate, SearchKind, SearchRequest, sound_license_allowed

SEARCH = "https://freesound.org/apiv2/search/text/"
FIELDS = "id,name,username,license,duration,previews,url,tags,avg_rating,num_ratings,images"
MAX_PAGE = 50
_VERSION = re.compile(r"/(\d+(?:\.\d+)?)/?$")


def freesound_license(value: str) -> str:
    """The license of a sound, as a URL or a name, normalized: CC0, CC-BY-4.0, CC-BY-NC-3.0…"""
    text = " ".join(str(value or "").split())
    lower = text.lower()
    if "publicdomain/zero" in lower or lower.startswith(("creative commons 0", "cc0")):
        return "CC0"
    if "sampling+" in lower or "sampling plus" in lower:
        return "Sampling+"
    match = re.search(r"/licenses/([a-z-]+)", lower)
    if match:
        version = _VERSION.search(lower)
        parts = match.group(1).upper().split("-")
        return "-".join(["CC", *parts, *([version.group(1)] if version else [])])
    if lower.startswith("attribution"):
        nc = "noncommercial" in lower.replace(" ", "").replace("-", "")
        version = re.search(r"(\d+\.\d+)", lower)
        parts = ["CC-BY", *(["NC"] if nc else []), *([version.group(1)] if version else [])]
        return "-".join(parts)
    return text or "unknown"


def license_url(name: str) -> str | None:
    if name == "CC0":
        return "https://creativecommons.org/publicdomain/zero/1.0/"
    if name.startswith("CC-BY"):
        parts = name.split("-")
        version = parts[-1] if parts[-1][:1].isdigit() else "4.0"
        kind = "-".join(p.lower() for p in parts[1:] if not p[:1].isdigit())
        return f"https://creativecommons.org/licenses/{kind}/{version}/"
    return None


def sound_candidate(sound: dict[str, Any], rank: int) -> MediaCandidate | None:
    """A sound of the search answer; None without a preview or under an unusable license."""
    previews = sound.get("previews") or {}
    download = str(previews.get("preview-hq-mp3") or previews.get("preview-lq-mp3") or "")
    sound_id = sound.get("id")
    if not download or sound_id is None:
        return None
    license_name = freesound_license(str(sound.get("license") or ""))
    if not sound_license_allowed(license_name):
        return None
    name = " ".join(str(sound.get("name") or "").split())
    author = str(sound.get("username") or "")
    page = str(sound.get("url") or f"https://freesound.org/s/{sound_id}/")
    images = sound.get("images") or {}
    tags = [str(t) for t in (sound.get("tags") or []) if isinstance(t, str)][:10]
    try:
        seconds = float(sound.get("duration") or 0)
    except (TypeError, ValueError):
        seconds = 0.0
    attribution = ""
    if license_name.startswith("CC-BY"):
        attribution = f'"{name}" by {author} ({page}), {license_name.replace("-", " ", 2)}'
    return MediaCandidate(
        id=f"freesound:{sound_id}",
        provider="freesound",
        kind="audio",
        title=name,
        page_url=page,
        thumb_url=str(images.get("waveform_m") or ""),
        download_url=download,
        width=0,
        height=0,
        duration_us=round(seconds * 1_000_000),
        author=author,
        license=license_name,
        license_url=license_url(license_name),
        attribution=attribution,
        rank=rank,
        tags=tags,
    )


def search_params(request: SearchRequest) -> dict[str, str]:
    params = {
        "query": request.query,
        "fields": FIELDS,
        "page_size": str(max(1, min(MAX_PAGE, request.limit))),
    }
    low, high = request.min_duration_s, request.max_duration_s
    if low is not None or high is not None:
        lo = "*" if low is None else f"{low:g}"
        hi = "*" if high is None else f"{high:g}"
        params["filter"] = f"duration:[{lo} TO {hi}]"
    return params


class FreesoundProvider:
    info = ProviderInfo(
        id="freesound",
        category="media",
        mode="free_api",
        name="Freesound",
        license="freesound",
        needs_key=True,
        key_url="https://freesound.org/apiv2/apply/",
    )
    kinds: tuple[SearchKind, ...] = ("sound",)

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._http = http

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]:
        if request.kind != "sound":
            return []
        if not key:
            raise ProviderError(self.info.id, "no_key", "API key is not set")
        try:
            response = await self._http.get(
                SEARCH,
                params=search_params(request),
                headers={"Authorization": f"Token {key}", "User-Agent": USER_AGENT},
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
        out: list[MediaCandidate] = []
        for sound in data.get("results") or []:
            if isinstance(sound, dict) and (found := sound_candidate(sound, len(out))):
                out.append(found)
        return out

    async def health(self, *, key: str | None) -> HealthStatus:
        found = await self.search(SearchRequest(query="rain", kind="sound", limit=3), key=key)
        return HealthStatus(ok=True, message=f"{len(found)} result(s)")
