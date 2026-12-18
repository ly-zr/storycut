"""Historical borders from OpenHistoricalMap (ADR 0025).

`maps.borders` builds a border snapshot of an area at one or more dates and keeps it in the
project (`maps/borders_*.json`), so maps render without the network and the same way every
time. OpenHistoricalMap is CC0 (no attribution needed, monetization allowed).

Two Overpass queries: the states of the area (admin_level 2) with their names and dates, then
the geometry of those valid at a date. Member ways become arcs, shared by neighbouring states
(a border is drawn once and simplified once, so neighbours never leave gaps); rings are chained
from the ways' end nodes. Arcs are simplified (Douglas-Peucker in degrees) and stored as
delta-encoded integers of 1e-4 degree.

The web engine builds the same file in TypeScript (app/src/web/pipeline/borders.ts); the
fixture tests/fixtures/borders_parity.json keeps both identical.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
from pathlib import Path
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..providers.media import USER_AGENT
from .voice import project_folder

log = logging.getLogger(__name__)

OVERPASS_URL = "https://overpass-api.openhistoricalmap.org/api/interpreter"
MAPS_DIR = "maps"
SNAPSHOT_VERSION = 1
QUANT = 10_000
NAME_LANGS = ("en", "ru", "de", "es")
MAX_STATES = 600
PATH_RE = re.compile(r"^maps/borders_[A-Za-z0-9_.~-]{1,180}\.json$")
DATE_RE = re.compile(r"^\s*(-?)(\d{1,6})(?:-(\d{1,2})(?:-(\d{1,2}))?)?")


class BordersFailed(Exception):
    """The borders cannot be fetched (the message is shown to the user)."""


class BordersParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    path: str
    area: list[float] = Field(min_length=4, max_length=4)
    dates: list[str] = Field(min_length=1, max_length=4)


# -- dates -----------------------------------------------------------------------------------------


def decimal_date(text: str | None) -> float | None:
    """A date of OpenHistoricalMap ("-0044", "1812-06", "1812-06-24") as a decimal year."""
    if not text:
        return None
    m = DATE_RE.match(text)
    if not m:
        return None
    year = int(m.group(2)) * (-1 if m.group(1) else 1)
    month = min(12, max(1, int(m.group(3)))) if m.group(3) else 1
    day = min(31, max(1, int(m.group(4)))) if m.group(4) else 1
    return year + (month - 1) / 12 + (day - 1) / 372


def valid_at(tags: dict[str, str], when: float) -> bool:
    """Whether a state exists at a date: start inclusive, end exclusive, missing = open."""
    start = decimal_date(tags.get("start_date"))
    end = decimal_date(tags.get("end_date"))
    return (start is None or start <= when) and (end is None or when < end)


# -- geometry --------------------------------------------------------------------------------------


def simplify(points: list[tuple[float, float]], tolerance: float) -> list[tuple[float, float]]:
    """Douglas-Peucker; the ends stay. The web engine runs the same steps (same results)."""
    n = len(points)
    if n <= 2:
        return list(points)
    keep = [False] * n
    keep[0] = keep[n - 1] = True
    stack = [(0, n - 1)]
    tol2 = tolerance * tolerance
    while stack:
        a, b = stack.pop()
        ax, ay = points[a]
        bx, by = points[b]
        dx = bx - ax
        dy = by - ay
        len2 = dx * dx + dy * dy
        best = -1.0
        index = -1
        for i in range(a + 1, b):
            px, py = points[i]
            if len2 == 0:
                ex = px - ax
                ey = py - ay
            else:
                u = ((px - ax) * dx + (py - ay) * dy) / len2
                u = 0.0 if u < 0 else 1.0 if u > 1 else u
                ex = px - (ax + u * dx)
                ey = py - (ay + u * dy)
            d2 = ex * ex + ey * ey
            if d2 > best:
                best = d2
                index = i
        if index >= 0 and best > tol2:
            keep[index] = True
            stack.append((a, index))
            stack.append((index, b))
    return [p for p, k in zip(points, keep, strict=True) if k]


def quantize(v: float) -> int:
    """Rounds half up (as JavaScript's Math.round), not to even."""
    return math.floor(v * QUANT + 0.5)


def encode_arc(points: list[tuple[float, float]]) -> list[int]:
    """Quantized points, delta-encoded and flat: x0, y0, dx1, dy1, ... (repeats dropped)."""
    out: list[int] = []
    px = py = 0
    first = True
    for lon, lat in points:
        x = quantize(lon)
        y = quantize(lat)
        if not first and x == px and y == py:
            continue
        out.extend((x, y) if first else (x - px, y - py))
        px, py = x, y
        first = False
    return out


def tolerance_for(area: list[float]) -> float:
    """Simplification in degrees: about half a pixel when the area fills a 1920 px frame."""
    width = max(1.0, area[2] - area[0])
    return min(0.05, max(0.003, width / 3000))


def chain_rings(ways: list[tuple[int, list[int]]]) -> list[list[tuple[int, bool]]]:
    """
    Rings of (way id, reversed) chained by end nodes, in member order; a chain that does not
    close is dropped.
    """
    used = [False] * len(ways)
    ends: dict[int, list[int]] = {}
    for i, (_, nodes) in enumerate(ways):
        if len(nodes) >= 2:
            ends.setdefault(nodes[0], []).append(i)
            if nodes[-1] != nodes[0]:
                ends.setdefault(nodes[-1], []).append(i)
    rings: list[list[tuple[int, bool]]] = []
    for i, (way_id, nodes) in enumerate(ways):
        if used[i] or len(nodes) < 2:
            continue
        used[i] = True
        ring = [(way_id, False)]
        head = nodes[0]
        tail = nodes[-1]
        closed = head == tail
        while not closed:
            found = False
            # The first unused way (in member order) that starts or ends at the tail.
            for j in ends.get(tail, []):
                other_id, other = ways[j]
                if used[j]:
                    continue
                if other[0] == tail:
                    ring.append((other_id, False))
                    tail = other[-1]
                elif other[-1] == tail:
                    ring.append((other_id, True))
                    tail = other[0]
                else:
                    continue
                used[j] = True
                found = True
                break
            if not found:
                break
            closed = head == tail
        if closed:
            rings.append(ring)
    return rings


def build_snapshot(
    tags_response: dict[str, Any],
    geometry_response: dict[str, Any],
    area: list[float],
    dates: list[str],
) -> dict[str, Any]:
    """The snapshot file from the two Overpass answers (pure: the parity fixture checks it)."""
    states_tags = {int(e["id"]): clean_tags(e.get("tags", {})) for e in tags_response["elements"]}
    relations = {
        int(e["id"]): e for e in geometry_response["elements"] if e.get("type") == "relation"
    }
    ways = {int(e["id"]): e for e in geometry_response["elements"] if e.get("type") == "way"}
    tolerance = tolerance_for(area)
    arc_of: dict[int, int] = {}
    arcs: list[list[int]] = []
    maritime: list[int] = []

    def arc_ref(way_id: int, reverse: bool) -> int:
        index = arc_of.get(way_id)
        if index is None:
            way = ways[way_id]
            points = [(float(p["lon"]), float(p["lat"])) for p in way["geometry"]]
            index = len(arcs)
            arc_of[way_id] = index
            arcs.append(encode_arc(simplify(points, tolerance)))
            if way.get("tags", {}).get("maritime") == "yes":
                maritime.append(index)
        return ~index if reverse else index

    states: list[dict[str, Any]] = []
    for rel_id in sorted(relations):
        tags = states_tags.get(rel_id)
        if tags is None:
            continue
        members = relations[rel_id].get("members", [])
        rings: dict[str, list[list[int]]] = {}
        for role in ("outer", "inner"):
            role_ways = [
                (int(m["ref"]), [int(n) for n in ways[int(m["ref"])].get("nodes", [])])
                for m in members
                if m.get("type") == "way"
                and (m.get("role") or "outer") == role
                and int(m["ref"]) in ways
            ]
            rings[role] = [
                [arc_ref(way_id, rev) for way_id, rev in ring] for ring in chain_rings(role_ways)
            ]
        if not rings["outer"]:
            continue
        names = {lang: tags[f"name:{lang}"] for lang in NAME_LANGS if tags.get(f"name:{lang}")}
        states.append(
            {
                "id": rel_id,
                "name": tags.get("name", ""),
                "names": names,
                "start": tags.get("start_date", ""),
                "end": tags.get("end_date", ""),
                "outer": rings["outer"],
                "inner": rings["inner"],
            }
        )
    return {
        "version": SNAPSHOT_VERSION,
        "source": "OpenHistoricalMap",
        "license": "CC0-1.0",
        "url": "https://www.openhistoricalmap.org",
        "area": area,
        "dates": dates,
        "quant": QUANT,
        "arcs": arcs,
        "maritime": maritime,
        "states": states,
    }


def clean_tags(tags: dict[str, Any]) -> dict[str, str]:
    """Tags with a value (the compact query writes missing ones as "")."""
    return {k: str(v) for k, v in tags.items() if v not in (None, "")}


# -- Overpass --------------------------------------------------------------------------------------


def states_query(area: list[float]) -> str:
    w, s, e, n = area
    names = ",".join(f'"name:{lang}"=t["name:{lang}"]' for lang in NAME_LANGS)
    return (
        "[out:json][timeout:120];"
        f'relation["boundary"="administrative"]["admin_level"="2"]({s},{w},{n},{e});'
        f'convert rel ::id=id(),name=t["name"],{names},'
        'start_date=t["start_date"],end_date=t["end_date"];out;'
    )


def geometry_query(ids: list[int]) -> str:
    joined = ",".join(map(str, ids))
    return f"[out:json][timeout:180];relation(id:{joined});out skel qt;way(r);out geom qt;"


def select_states(tags_response: dict[str, Any], dates: list[str]) -> list[int]:
    """Ids of the states that exist at any of the dates."""
    whens = [w for w in (decimal_date(d) for d in dates) if w is not None]
    ids = sorted(
        int(e["id"])
        for e in tags_response.get("elements", [])
        if any(valid_at(clean_tags(e.get("tags", {})), w) for w in whens)
    )
    return ids[:MAX_STATES]


async def overpass(http: httpx.AsyncClient, query: str) -> dict[str, Any]:
    """One Overpass request; a busy server (429, 504) is asked once more after a pause."""
    for attempt in range(2):
        try:
            r = await http.post(
                OVERPASS_URL,
                data={"data": query},
                headers={"User-Agent": USER_AGENT},
                timeout=240,
            )
        except httpx.HTTPError as exc:
            raise BordersFailed(f"OpenHistoricalMap is not reachable: {exc}") from exc
        if r.status_code in (429, 504) and attempt == 0:
            await asyncio.sleep(5)
            continue
        if r.status_code != 200:
            raise BordersFailed(f"OpenHistoricalMap answered HTTP {r.status_code}")
        try:
            data: dict[str, Any] = r.json()
        except ValueError as exc:
            raise BordersFailed("OpenHistoricalMap sent a broken answer") from exc
        if data.get("remark") and not data.get("elements"):
            raise BordersFailed(f"OpenHistoricalMap: {str(data['remark'])[:200]}")
        return data
    raise BordersFailed("OpenHistoricalMap is busy; try again later")


def check_request(params: BordersParams) -> None:
    if not PATH_RE.match(params.path):
        raise ValueError(f"bad borders path: {params.path}")
    w, s, e, n = params.area
    if not (-540 <= w < e <= 540 and -90 <= s < n <= 90):
        raise ValueError(f"bad area: {params.area}")
    if any(decimal_date(d) is None for d in params.dates):
        raise ValueError(f"bad dates: {params.dates}")


def make_handler(http: httpx.AsyncClient) -> Any:
    async def borders(ctx: JobContext) -> dict[str, Any]:
        params = BordersParams(**ctx.params)
        check_request(params)
        folder = project_folder(params.directory)
        out = folder / params.path
        if out.is_file():
            return {"path": params.path, "cached": True}
        ctx.progress(0.05, "OpenHistoricalMap: states")
        tags = await overpass(http, states_query(params.area))
        ids = select_states(tags, params.dates)
        ctx.progress(0.3, f"OpenHistoricalMap: {len(ids)} state(s)")
        geometry = await overpass(http, geometry_query(ids)) if ids else {"elements": []}
        ctx.check_cancelled()
        ctx.progress(0.8, "simplifying")
        snapshot = build_snapshot(tags, geometry, params.area, params.dates)
        write_json(out, snapshot)
        log.info(
            "Borders %s: %d state(s), %d arc(s)",
            params.path,
            len(snapshot["states"]),
            len(snapshot["arcs"]),
        )
        ctx.progress(1.0, f"{len(snapshot['states'])} state(s)")
        return {"path": params.path, "cached": False, "states": len(snapshot["states"])}

    return borders


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, path)


def register_borders(queue: JobQueue, http: httpx.AsyncClient) -> None:
    # Network work: the CPU pool.
    queue.register("maps.borders", make_handler(http), JobPool.CPU)
