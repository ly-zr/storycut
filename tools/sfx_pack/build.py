"""Builds StoryCut's CC0 sound effects pack (ADR 0091).

Run in CI by .github/workflows/sfx-pack.yml, or by hand:

    FREESOUND_API_KEY=... uv run --project engine python tools/sfx_pack/build.py --out dist-sfx

For every kind of the ambience and spot catalogues (engine/storycut_engine/prompts) it takes
CC0 recordings from Freesound (their high-quality Ogg previews) and, optionally, from CC0
archives listed in extra_sources.json (Kenney and others). Sounds are grouped into the
categories of prompts/sfx_pack.json: one zip per category with index.json (every sound with its
kind, length, author, source page and licence) and SOURCES.txt, plus manifest.json with the
size and SHA-256 of each archive. Only CC0 is accepted.
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[2]
PROMPTS = ROOT / "engine" / "storycut_engine" / "prompts"
API = "https://freesound.org/apiv2/search/text/"
CC0_FILTER = 'license:"Creative Commons 0"'
USER_AGENT = "StoryCut-sfx-pack-builder (+https://github.com/ly-zr/storycut)"
# Freesound allows 60 API requests a minute.
API_PAUSE_S = 1.1
SPOT_SECONDS = (0.3, 12.0)
AMBIENCE_SECONDS = (20.0, 180.0)
MAX_FILE_BYTES = 12 << 20
_SAFE = re.compile(r"[^A-Za-z0-9_.-]+")


def load_json(path: Path) -> Any:
    return json.loads(path.read_text("utf-8"))


def catalogue() -> dict[str, tuple[str, dict[str, Any]]]:
    """kind → (set, catalogue entry)."""
    out: dict[str, tuple[str, dict[str, Any]]] = {}
    for name, sound_set in (("spots.json", "spots"), ("ambience.json", "ambience")):
        for item in load_json(PROMPTS / name)["kinds"]:
            out[item["id"]] = (sound_set, item)
    return out


def freesound_search(
    http: httpx.Client, key: str, query: str, seconds: tuple[float, float], page: int
) -> list[dict[str, Any]]:
    # The API is slow at times: a timed-out or failed search is tried again before giving up.
    for attempt in range(4):
        time.sleep(API_PAUSE_S * (1 + 4 * attempt))
        try:
            return _search_once(http, key, query, seconds, page)
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            print(f"search '{query}' page {page}: {exc!r}, trying again", file=sys.stderr)
    print(f"search '{query}' page {page} failed, skipped", file=sys.stderr)
    return []


def _search_once(
    http: httpx.Client, key: str, query: str, seconds: tuple[float, float], page: int
) -> list[dict[str, Any]]:
    response = http.get(
        API,
        params={
            "query": query,
            "filter": f"{CC0_FILTER} duration:[{seconds[0]} TO {seconds[1]}]",
            "fields": "id,name,username,duration,previews,url,tags,license",
            "page_size": "150",
            "page": str(page),
            "sort": "score",
            "token": key,
        },
        timeout=60,
    )
    if response.status_code == 404:  # past the last page
        return []
    response.raise_for_status()
    return list(response.json().get("results", []))


def download(http: httpx.Client, url: str, target: Path) -> bool:
    # A file kept from an earlier run is not fetched again (a stopped build resumes).
    if target.exists() and target.stat().st_size > 0:
        return True
    try:
        with http.stream("GET", url, timeout=120, follow_redirects=True) as response:
            if response.status_code != 200:
                return False
            size = 0
            with target.open("wb") as file:
                for chunk in response.iter_bytes():
                    size += len(chunk)
                    if size > MAX_FILE_BYTES:
                        raise ValueError("too big")
                    file.write(chunk)
        return size > 0
    except (httpx.HTTPError, ValueError):
        target.unlink(missing_ok=True)
        return False


def probe_seconds(path: Path) -> float | None:
    if not shutil.which("ffprobe"):
        return None
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True,
        text=True,
        check=False,
    )
    try:
        return float(result.stdout.strip())
    except ValueError:
        return None


class Builder:
    def __init__(self, out: Path, key: str | None, per_spot: int, per_ambience: int) -> None:
        self.out = out
        self.key = key
        self.per = {"spots": per_spot, "ambience": per_ambience}
        self.kinds = catalogue()
        self.sounds: dict[str, list[dict[str, Any]]] = {}
        self.seen: set[str] = set()
        self.http = httpx.Client(headers={"User-Agent": USER_AGENT})
        self.category_of = {
            kind: c["id"]
            for c in load_json(PROMPTS / "sfx_pack.json")["categories"]
            for kind in c["kinds"]
        }

    def add(self, category: str, sound: dict[str, Any]) -> None:
        self.sounds.setdefault(category, []).append(sound)

    def count(self, kind: str) -> int:
        return sum(1 for items in self.sounds.values() for s in items if s["kind"] == kind)

    # -- Freesound -----------------------------------------------------------------------------
    def from_freesound(self, kind: str) -> None:
        assert self.key
        sound_set, entry = self.kinds[kind]
        seconds = SPOT_SECONDS if sound_set == "spots" else AMBIENCE_SECONDS
        want = self.per[sound_set]
        category = self.category_of[kind]
        folder = self.out / "work" / category / kind
        folder.mkdir(parents=True, exist_ok=True)
        queries = [*entry.get("freesound", []), kind]
        for query in queries:
            for page in (1, 2, 3):
                if self.count(kind) >= want:
                    return
                results = freesound_search(self.http, self.key, query, seconds, page)
                for item in results:
                    if self.count(kind) >= want:
                        return
                    sid = f"fs{item['id']}"
                    url = (item.get("previews") or {}).get("preview-hq-ogg")
                    license_text = str(item.get("license", ""))
                    cc0 = (
                        "Creative Commons 0" in license_text or "publicdomain/zero" in license_text
                    )
                    if sid in self.seen or not url or not cc0:
                        continue
                    name = f"{kind}_{sid}.ogg"
                    if not download(self.http, url, folder / name):
                        continue
                    self.seen.add(sid)
                    self.add(
                        category,
                        {
                            "id": f"{kind}_{sid}",
                            "kind": kind,
                            "set": sound_set,
                            "file": f"{kind}/{name}",
                            "duration_s": round(float(item.get("duration") or 0), 2),
                            "title": str(item.get("name", ""))[:120],
                            "author": str(item.get("username", "")),
                            "source": "freesound",
                            "source_url": str(item.get("url", "")),
                            "license": "CC0",
                            "tags": [str(t) for t in item.get("tags", [])][:8],
                        },
                    )
                if len(results) < 150:
                    break

    # -- other CC0 archives (Kenney and others) --------------------------------------------
    def from_archives(self, extra: Path) -> None:
        for source in load_json(extra).get("sources", []):
            if source.get("license") != "CC0":
                print(f"skipped {source.get('url')}: only CC0 is accepted", file=sys.stderr)
                continue
            response = self.http.get(source["url"], timeout=300, follow_redirects=True)
            if response.status_code != 200:
                print(f"skipped {source['url']}: HTTP {response.status_code}", file=sys.stderr)
                continue
            with zipfile.ZipFile(io.BytesIO(response.content)) as zf:
                for rule in source.get("files", []):
                    kind = rule["kind"]
                    if kind not in self.kinds:
                        continue
                    sound_set = self.kinds[kind][0]
                    category = self.category_of[kind]
                    folder = self.out / "work" / category / kind
                    folder.mkdir(parents=True, exist_ok=True)
                    for member in zf.namelist():
                        if not fnmatch.fnmatch(member.lower(), rule["glob"].lower()):
                            continue
                        stem = _SAFE.sub("_", f"{source['source']}_{Path(member).stem}")[:80]
                        if stem in self.seen:
                            continue
                        target = folder / f"{stem}{Path(member).suffix.lower()}"
                        target.write_bytes(zf.read(member))
                        seconds = probe_seconds(target)
                        if seconds is None:
                            target.unlink()
                            continue
                        self.seen.add(stem)
                        self.add(
                            category,
                            {
                                "id": stem,
                                "kind": kind,
                                "set": sound_set,
                                "file": f"{kind}/{target.name}",
                                "duration_s": round(seconds, 2),
                                "title": Path(member).stem,
                                "author": source.get("author", ""),
                                "source": source["source"],
                                "source_url": source.get("page", source["url"]),
                                "license": "CC0",
                                "tags": [],
                            },
                        )

    # -- archives and manifest -------------------------------------------------------------
    def package(self, tag: str) -> dict[str, Any]:
        categories = []
        for category, sounds in sorted(self.sounds.items()):
            work = self.out / "work" / category
            (work / "index.json").write_text(
                json.dumps({"category": category, "sounds": sounds}, ensure_ascii=False, indent=1),
                "utf-8",
            )
            lines = [f"{s['file']}\t{s['author']}\t{s['source_url']}\tCC0" for s in sounds]
            (work / "SOURCES.txt").write_text(
                "file\tauthor\tsource\tlicense\n" + "\n".join(lines) + "\n", "utf-8"
            )
            archive = self.out / f"{category}.zip"
            # Ogg and WAV gain little from compression: stored, so unpacking is quick.
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_STORED) as zf:
                for path in sorted(work.rglob("*")):
                    if path.is_file():
                        zf.write(path, path.relative_to(work).as_posix())
            data = archive.read_bytes()
            categories.append(
                {
                    "id": category,
                    "archive": archive.name,
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "size": len(data),
                    "count": len(sounds),
                    "kinds": sorted({s["kind"] for s in sounds}),
                }
            )
        manifest = {
            "version": 1,
            "tag": tag,
            "created": time.strftime("%Y-%m-%d"),
            "categories": categories,
        }
        (self.out / "manifest.json").write_text(json.dumps(manifest, indent=1), "utf-8")
        return manifest


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--per-spot", type=int, default=80, help="recordings per spot-effect kind")
    parser.add_argument("--per-ambience", type=int, default=8, help="recordings per ambience kind")
    parser.add_argument(
        "--extra", type=Path, default=Path(__file__).with_name("extra_sources.json")
    )
    args = parser.parse_args()
    key = os.environ.get("FREESOUND_API_KEY") or None
    shutil.rmtree(args.out, ignore_errors=True)
    args.out.mkdir(parents=True)
    builder = Builder(args.out, key, args.per_spot, args.per_ambience)
    if args.extra.is_file():
        builder.from_archives(args.extra)
    if key:
        for kind in builder.kinds:
            builder.from_freesound(kind)
            print(f"{kind}: {builder.count(kind)}", flush=True)
    else:
        print("FREESOUND_API_KEY is not set: only the extra archives are used", file=sys.stderr)
    manifest = builder.package(load_json(PROMPTS / "sfx_pack.json")["tag"])
    shutil.rmtree(args.out / "work", ignore_errors=True)
    total = sum(c["count"] for c in manifest["categories"])
    print(f"{total} sounds in {len(manifest['categories'])} categories")
    if not total:
        sys.exit("the pack is empty")


if __name__ == "__main__":
    main()
