from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi.testclient import TestClient

from storycut_engine.api import EngineContext, create_app
from storycut_engine.config import Settings
from storycut_engine.pipeline.borders import (
    BordersParams,
    build_snapshot,
    chain_rings,
    check_request,
    decimal_date,
    select_states,
    simplify,
    states_query,
)
from storycut_engine.providers.secrets import MemorySecretStore

from .conftest import TOKEN
from .test_media import wait_job

PARITY = json.loads(
    (Path(__file__).parent / "fixtures" / "borders_parity.json").read_text(encoding="utf-8")
)


def test_dates_match_the_web_engine() -> None:
    for case in PARITY["dates"]:
        assert decimal_date(case["input"]) == case["decimal"], case


def test_simplify_matches_the_web_engine() -> None:
    for case in PARITY["simplify"]:
        points = [tuple(p) for p in case["points"]]
        assert [list(p) for p in simplify(points, case["tolerance"])] == case["expected"]


def test_snapshot_matches_the_web_engine() -> None:
    case = PARITY["snapshot"]
    assert select_states(case["tags"], case["dates"]) == case["selected"]
    snap = build_snapshot(case["tags"], case["geometry"], case["area"], case["dates"])
    assert snap == case["expected"]
    # Alpha and Beta share their border: one arc, run backwards by Beta.
    alpha, beta, eps = snap["states"]
    assert alpha["outer"] == [[0, 1]] and beta["outer"] == [[3, ~0]]
    assert alpha["inner"] == [[2]] and alpha["names"] == {"en": "Alpha Empire", "ru": "Альфа"}
    # The maritime ring is marked; the unclosed way is dropped.
    assert eps["outer"] == [[4]] and snap["maritime"] == [4]


def test_rings_chain_by_end_nodes() -> None:
    ways = [(1, [1, 2]), (2, [3, 2]), (3, [3, 1]), (4, [7, 8])]
    assert chain_rings(ways) == [[(1, False), (2, True), (3, False)]]


def test_dates_select_states() -> None:
    tags = {
        "elements": [
            {"id": 1, "tags": {"start_date": "1800", "end_date": "1812-06-24"}},
            {"id": 2, "tags": {"start_date": "1812-06-24", "end_date": ""}},
            {"id": 3, "tags": {"start_date": "-0050", "end_date": "-0010"}},
        ]
    }
    assert select_states(tags, ["1812-06-24"]) == [2]
    assert select_states(tags, ["1812-06-23"]) == [1]
    assert select_states(tags, ["-0030", "1900"]) == [2, 3]


def test_requests_are_checked() -> None:
    good = {
        "directory": "x",
        "path": "maps/borders_a.json",
        "area": [0, 0, 10, 10],
        "dates": ["1812"],
    }
    check_request(BordersParams(**good))
    for bad in (
        {"path": "maps/../x.json"},
        {"path": "media/borders_a.json"},
        {"area": [10, 0, 0, 10]},
        {"dates": ["soon"]},
    ):
        with pytest.raises(ValueError):
            check_request(BordersParams(**{**good, **bad}))
    assert "(40,-5,55,25)" in states_query([-5, 40, 25, 55])


def test_borders_job_writes_the_project_file(tmp_path: Path) -> None:
    case = PARITY["snapshot"]
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "overpass-api.openhistoricalmap.org"
        query = parse_qs(request.content.decode())["data"][0]
        calls.append(query)
        if "convert rel" in query:
            return httpx.Response(200, json=case["tags"])
        assert "relation(id:1,2,5)" in query
        return httpx.Response(200, json=case["geometry"])

    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", log_dir=tmp_path / "logs")
    ctx = EngineContext.build(
        settings, secrets=MemorySecretStore(), transport=httpx.MockTransport(handler)
    )
    with TestClient(create_app(ctx)) as client:
        client.headers["Authorization"] = f"Bearer {TOKEN}"
        project_dir = tmp_path / "proj"
        client.post(
            "/api/projects/create", json={"directory": str(project_dir), "title": "T"}
        ).raise_for_status()
        params: dict[str, Any] = {
            "directory": str(project_dir),
            "path": "maps/borders_test.json",
            "area": case["area"],
            "dates": case["dates"],
        }
        done = wait_job(
            client,
            client.post("/api/jobs", json={"kind": "maps.borders", "params": params}).json()["id"],
        )
        assert done["status"] == "done", done
        assert done["result"] == {"path": "maps/borders_test.json", "cached": False, "states": 3}
        saved = json.loads((project_dir / "maps" / "borders_test.json").read_text(encoding="utf-8"))
        assert saved == case["expected"]
        # The interface reads it like any project file.
        r = client.get(
            "/api/projects/media",
            params={"directory": str(project_dir), "path": "maps/borders_test.json"},
        )
        assert r.status_code == 200 and r.json() == saved
        # Asked again: the project file answers, the network is not used.
        done = wait_job(
            client,
            client.post("/api/jobs", json={"kind": "maps.borders", "params": params}).json()["id"],
        )
        assert done["result"]["cached"] is True and len(calls) == 2

        def failing(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500)

        ctx.http._transport = httpx.MockTransport(failing)
        params["path"] = "maps/borders_other.json"
        done = wait_job(
            client,
            client.post("/api/jobs", json={"kind": "maps.borders", "params": params}).json()["id"],
        )
        assert done["status"] == "failed" and "HTTP 500" in done["error"]
