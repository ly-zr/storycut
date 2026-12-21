# Russian letters are the point of this module.
# ruff: noqa: RUF001, RUF002
"""Automatic stress marks for Russian from the RUAccent dictionaries (ADR 0041).

`pronunciation.stress` looks up the words of a script: which vowel is stressed, which words are
homographs (за́мок / замо́к: the user chooses), and where "е" is really "ё". The interface keeps
the answer in the project (`project.stress`), so voice-over reads the same everywhere.

The dictionaries are RUAccent's (MIT, https://huggingface.co/ruaccent/accentuator), at a pinned
revision: 3.2 million word forms, 21 MB gzipped, 175 MB of JSON. They are downloaded once into
the engine's cache and never loaded whole: the big file is read line by line and only the
words asked for are kept.

The web engine does the same in TypeScript (app/src/web/pipeline/stress.ts); the fixture
tests/fixtures/stress_parity.json keeps both identical.
"""

from __future__ import annotations

import asyncio
import gzip
import json
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..providers.media import USER_AGENT

log = logging.getLogger(__name__)

REVISION = "b78ae5ea1e62beaf138bed1865cd8c3b0b5ca855"
SOURCE = f"ruaccent@{REVISION[:7]}"
BASE_URL = f"https://huggingface.co/ruaccent/accentuator/resolve/{REVISION}/dictionary/"
ACCENTS = "accents.json.gz"
SMALL_FILES = (
    "accents_nn.json.gz",
    "omographs.json.gz",
    "yo_words.json.gz",
    "yo_homographs.json.gz",
)
FILES = (ACCENTS, *SMALL_FILES)
ACUTE = "́"
MAX_WORDS = 100_000
WORD_RE = re.compile(r"^[а-яё-]{1,64}$")


class StressFailed(Exception):
    """The dictionaries cannot be fetched (the message is shown to the user)."""


class StressParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    language: Literal["ru"]
    words: list[str] = Field(max_length=MAX_WORDS)


@dataclass
class SmallDictionaries:
    """Everything but the big accents file: small enough to load whole."""

    accents_nn: dict[str, str] = field(default_factory=dict)
    omographs: dict[str, list[str]] = field(default_factory=dict)
    yo_words: dict[str, str] = field(default_factory=dict)
    yo_homographs: dict[str, str] = field(default_factory=dict)

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> SmallDictionaries:
        return cls(
            accents_nn=data.get("accents_nn", {}),
            omographs=data.get("omographs", {}),
            yo_words=data.get("yo_words", {}),
            yo_homographs=data.get("yo_homographs", {}),
        )


VOWELS = "аеёиоуыэюя"


def plus_to_acute(text: str) -> str:
    """RUAccent marks stress with "+" before the vowel; the project uses U+0301 after it.

    No mark where it says nothing: after "ё" (always stressed) and in a word of one vowel.
    """
    words = []
    for word in re.sub(r"\+(.)", lambda m: m.group(1) + ACUTE, text).split("-"):
        word = word.replace("ё" + ACUTE, "ё")
        if sum(ch in VOWELS for ch in word.lower()) < 2:
            word = word.replace(ACUTE, "")
        words.append(word)
    return "-".join(words)


def clean_words(words: Iterable[str]) -> list[str]:
    """Lowercase Russian words, each once, in the order given; anything else is dropped."""
    seen: dict[str, None] = {}
    for word in words:
        w = word.strip().lower().replace(ACUTE, "")
        if WORD_RE.match(w) and re.search(r"[а-яё]", w):
            seen.setdefault(w, None)
    return list(seen)


def _parts(word: str) -> list[str]:
    return [p for p in word.split("-") if p] if "-" in word else []


def needed_keys(words: Iterable[str], small: SmallDictionaries) -> set[str]:
    """Keys of the big accents file the words may need: themselves, their ё forms, their parts."""
    keys: set[str] = set()
    for word in words:
        for w in [word, *_parts(word)]:
            keys.add(w)
            for table in (small.yo_words, small.yo_homographs):
                if w in table:
                    keys.add(table[w])
    return keys


def _dedupe(variants: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(variants))


def _one(word: str, small: SmallDictionaries, accents: dict[str, str]) -> str | list[str] | None:
    """A word's stressed form, its variants when it is a homograph, or None when unknown."""

    def stressed(base: str) -> str | None:
        found = accents.get(base) or small.accents_nn.get(base)
        return plus_to_acute(found) if found else None

    if word in small.yo_homographs:
        yo = small.yo_homographs[word]
        variants = _dedupe([stressed(word) or word, stressed(yo) or yo])
        return variants if len(variants) > 1 else variants[0]
    if word in small.omographs:
        variants = _dedupe(plus_to_acute(v) for v in small.omographs[word])
        if len(variants) > 1:
            return variants
        if variants:
            return variants[0]
    base = small.yo_words.get(word, word)
    found = stressed(base)
    if found:
        return found
    return base if base != word else None


def resolve(
    words: Iterable[str], small: SmallDictionaries, accents: dict[str, str]
) -> dict[str, Any]:
    """The answer of pronunciation.stress for words already cleaned by `clean_words`."""
    out_words: dict[str, str] = {}
    homographs: dict[str, list[str]] = {}
    missing: list[str] = []
    for word in words:
        found = _one(word, small, accents)
        if found is None and _parts(word):
            # A hyphenated word not in the dictionary: its parts, homographs left as written.
            pieces = [_one(p, small, accents) for p in word.split("-")]
            if any(isinstance(p, str) for p in pieces):
                found = "-".join(
                    p if isinstance(p, str) else part
                    for p, part in zip(pieces, word.split("-"), strict=True)
                )
        if isinstance(found, list):
            homographs[word] = found
        elif isinstance(found, str):
            out_words[word] = found
        else:
            missing.append(word)
    return {"words": out_words, "homographs": homographs, "missing": missing, "source": SOURCE}


# -- reading the dictionaries -----------------------------------------------------------------


def scan_accents(lines: Iterable[str], needed: set[str]) -> dict[str, str]:
    """Entries of the big accents file (one `"key": "value",` per line) whose key is needed."""
    found: dict[str, str] = {}
    for raw in lines:
        line = raw.strip().rstrip(",")
        if not line.startswith('"'):
            continue
        cut = line.find('": "')
        if cut < 0:
            continue
        key = line[1:cut]
        if key in needed:
            value = json.loads(line[cut + 3 :])
            if isinstance(value, str):
                found[key] = value
    return found


def load_small(folder: Path) -> SmallDictionaries:
    def read(name: str) -> Any:
        with gzip.open(folder / name, "rt", encoding="utf-8") as f:
            return json.load(f)

    return SmallDictionaries(
        accents_nn=read("accents_nn.json.gz"),
        omographs=read("omographs.json.gz"),
        yo_words=read("yo_words.json.gz"),
        yo_homographs=read("yo_homographs.json.gz"),
    )


def lookup(folder: Path, words: list[str]) -> dict[str, Any]:
    """Blocking: reads the dictionaries in `folder` and resolves the words."""
    small = load_small(folder)
    needed = needed_keys(words, small)
    with gzip.open(folder / ACCENTS, "rt", encoding="utf-8") as f:
        accents = scan_accents(f, needed)
    return resolve(words, small, accents)


async def download(
    http: httpx.AsyncClient, folder: Path, progress: Any, check_cancelled: Any
) -> None:
    """Fetches the dictionary files missing from `folder` (a partial file is never kept)."""
    folder.mkdir(parents=True, exist_ok=True)
    missing = [name for name in FILES if not (folder / name).is_file()]
    for index, name in enumerate(missing):
        part = folder / f"{name}.part"
        try:
            async with http.stream(
                "GET", BASE_URL + name, headers={"User-Agent": USER_AGENT}, timeout=60
            ) as response:
                if response.status_code != 200:
                    raise StressFailed(f"RUAccent dictionary {name}: HTTP {response.status_code}")
                total = int(response.headers.get("content-length") or 0)
                done = 0
                with part.open("wb") as out:
                    async for chunk in response.aiter_bytes(1 << 16):
                        out.write(chunk)
                        done += len(chunk)
                        check_cancelled()
                        share = done / total if total else 0
                        progress(0.05 + 0.6 * (index + share) / len(missing), f"RUAccent: {name}")
            part.replace(folder / name)
        except httpx.HTTPError as e:
            raise StressFailed(f"RUAccent dictionary {name}: {e}") from e
        finally:
            part.unlink(missing_ok=True)
    if missing:
        log.info("RUAccent dictionaries downloaded to %s", folder)


def make_handler(http: httpx.AsyncClient, cache_dir: Path) -> Any:
    folder = cache_dir / REVISION[:12]

    async def stress(ctx: JobContext) -> dict[str, Any]:
        params = StressParams(**ctx.params)
        words = clean_words(params.words)
        if not words:
            return resolve([], SmallDictionaries(), {})
        ctx.progress(0.02, "RUAccent")
        await download(http, folder, ctx.progress, ctx.check_cancelled)
        ctx.progress(0.7, f"{len(words)} word(s)")
        result = await asyncio.to_thread(lookup, folder, words)
        log.info(
            "Stress: %d word(s), %d homograph(s), %d unknown",
            len(result["words"]),
            len(result["homographs"]),
            len(result["missing"]),
        )
        ctx.progress(1.0, f"{len(result['words'])} word(s)")
        return result

    return stress


def register_stress(queue: JobQueue, http: httpx.AsyncClient, cache_dir: Path) -> None:
    # Network and a file scan: the CPU pool.
    queue.register("pronunciation.stress", make_handler(http, cache_dir), JobPool.CPU)
