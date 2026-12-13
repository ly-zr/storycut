"""Media sources: archives and stocks searched for scene visuals (docs/media-sources.md)."""

from __future__ import annotations

import os
import re
from html import unescape
from typing import Literal, Protocol

from pydantic import BaseModel, Field

from ... import __version__
from ..base import HealthStatus, ProviderInfo

MediaKind = Literal["image", "video", "audio"]
# What a source is asked for: a kind of media, or "sound" — sound effects and ambiences
# (Freesound, ADR 0036), found as audio files but never mixed up with music.
SearchKind = Literal["image", "video", "audio", "sound"]


# The project's public page: the contact Wikimedia asks for in the User-Agent.
PROJECT_URL = "https://github.com/ly-zr/storycut"


def user_agent(contact: str | None = None) -> str:
    """The User-Agent of media requests.

    Wikimedia's robot policy wants contact information (a URL or an e-mail) in it and refuses
    clients without one (HTTP 403 "Please respect our robot policy"). The contact is the
    project's public page, nothing personal; STORYCUT_CONTACT, set by whoever runs the program,
    replaces it.
    """
    contact = (contact if contact is not None else os.environ.get("STORYCUT_CONTACT", "")).strip()
    return (
        f"StoryCut/{__version__} (desktop documentary video editor; {contact or PROJECT_URL}) httpx"
    )


USER_AGENT = user_agent()


class MediaCandidate(BaseModel):
    """A found picture or clip, not downloaded yet. `id` is unique across providers."""

    id: str
    provider: str
    kind: MediaKind
    title: str = ""
    page_url: str
    thumb_url: str
    download_url: str
    width: int
    height: int
    duration_us: int | None = None
    author: str = ""
    license: str  # normalized: PD, CC0, CC-BY-4.0, CC-BY-SA-3.0, Pexels, Pixabay...
    license_url: str | None = None
    attribution: str = ""
    # Position in the provider's own relevance order for the query (0 = best).
    rank: int = 0
    # Words describing a piece of music (moods, instruments, genre), shown when choosing one.
    tags: list[str] = Field(default_factory=list)
    # A generated piece (ADR 0035): what it was made from, to make it again.
    prompt: str | None = None
    seed: int | None = None
    model: str | None = None
    # A picture from a paid service (ADR 0071): what it cost, in USD.
    cost_usd: float | None = None
    # A generated picture (ADR 0042): its file in the project, shown instead of `thumb_url`.
    path: str | None = None


class SearchRequest(BaseModel):
    query: str
    kind: SearchKind = "image"
    limit: int = 20
    # Length bounds of sounds (seconds); sources that cannot filter by length ignore them.
    min_duration_s: float | None = None
    max_duration_s: float | None = None


class MediaProvider(Protocol):
    info: ProviderInfo
    kinds: tuple[SearchKind, ...]

    async def search(self, request: SearchRequest, *, key: str | None) -> list[MediaCandidate]: ...

    async def health(self, *, key: str | None) -> HealthStatus: ...


_TAG = re.compile(r"<[^>]+>")


def plain_text(html: str | None) -> str:
    """Text of an HTML snippet (Wikimedia metadata), whitespace collapsed."""
    return " ".join(unescape(_TAG.sub(" ", html or "")).split())


_CC = re.compile(r"^cc[ -]?(by(?:[ -](?:sa|nc|nd))*)(?:[ -]([\d.]+))?", re.IGNORECASE)


def normalize_license(name: str) -> str:
    """'CC BY-SA 4.0' → 'CC-BY-SA-4.0', 'Public domain' / 'PD-old' → 'PD', 'CC0' → 'CC0'."""
    text = " ".join(name.split())
    lower = text.lower()
    if not lower:
        return "unknown"
    if lower.startswith(("cc0", "cc-zero", "cc zero")):
        return "CC0"
    if lower.startswith(("public domain", "pd", "no restrictions")):
        return "PD"
    match = _CC.match(lower)
    if match:
        parts = re.split(r"[ -]", match.group(1).upper())
        version = match.group(2)
        return "-".join(["CC", *parts, *([version] if version else [])])
    return text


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


def license_allowed(license_name: str) -> bool:
    """Licenses usable by default: PD, CC0, CC-BY, CC-BY-SA and the stock licenses."""
    if license_name in ("PD", "CC0", "Pexels", "Pixabay"):
        return True
    if not license_name.startswith("CC-BY"):
        return False
    return "-NC" not in license_name and "-ND" not in license_name


def music_license_allowed(license_name: str) -> bool:
    """Licenses usable for music: PD, CC0 and CC-BY without SA, NC or ND.

    Music set in timed relation with a moving image is adapted material under CC 4.0, so a
    share-alike track would put the whole video under its license (docs/audio.md).
    """
    if license_name in ("PD", "CC0"):
        return True
    return (
        license_name.startswith("CC-BY")
        and license_allowed(license_name)
        and "-SA" not in license_name
    )


def sound_license_allowed(license_name: str) -> bool:
    """Sound effects and ambiences follow the music rule: PD, CC0 and CC-BY without SA."""
    return music_license_allowed(license_name)


def needs_attribution(license_name: str) -> bool:
    return license_name.startswith("CC-BY")
