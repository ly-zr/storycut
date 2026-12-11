"""CLIP ranking of found pictures (ADR 0050)."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from PIL import Image

from storycut_engine.pipeline.media import (
    CLIP_WEIGHT,
    SceneQuery,
    SceneSearch,
    SearchCache,
    clip_value,
    latin_text,
    match_texts,
)
from storycut_engine.providers.media import MediaCandidate
from storycut_engine.providers.ranking import ClipTokenizer
from storycut_engine.providers.ranking.clip import FILES, ClipRanker, preprocess
from storycut_engine.providers.ranking.clip_tokenizer import CONTEXT, END, START
from storycut_engine.providers.settings import ChainEntry, ProviderSettings

FIXTURE = Path(__file__).parent / "fixtures" / "clip_tokens.json"


def fixture() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text("utf-8"))


def test_tokenizer_matches_the_reference() -> None:
    data = fixture()
    tokenizer = ClipTokenizer(data["vocab"], data["merges"])
    assert len(data["cases"]) >= 10
    for case in data["cases"]:
        assert tokenizer.encode(case["text"]) == case["ids"], case["text"]


def test_tokenizer_truncates_to_the_context() -> None:
    data = fixture()
    tokenizer = ClipTokenizer(data["vocab"], data["merges"])
    ids = tokenizer.encode("battle of borodino " * 60)
    assert len(ids) == CONTEXT and ids[0] == START and ids[-1] == END


def test_preprocess_crops_the_centre_and_normalizes() -> None:
    image = Image.new("RGB", (448, 224), (255, 255, 255))
    image.paste((0, 0, 0), (112, 0, 336, 224))  # a black square in the middle
    data = io.BytesIO()
    image.save(data, "PNG")
    pixels = preprocess(data.getvalue())
    assert pixels is not None and pixels.shape == (3, 224, 224)
    # Black after CLIP's normalization: -mean/std.
    assert abs(float(pixels[0, 112, 112]) - (-0.48145466 / 0.26862954)) < 1e-4
    assert preprocess(b"not a picture") is None


def test_latin_texts_and_what_a_scene_is_compared_with() -> None:
    assert latin_text("Battle of Borodino, 1812")
    assert latin_text("Schlacht bei Borodino, Ölgemälde")
    assert not latin_text("Бородинское сражение")
    assert not latin_text("1812")
    scene = SceneQuery(
        id="s1",
        queries=["Бородино", "Borodino battle painting"],
        describe=["Russian cavalry charge at Borodino, 1812, oil painting", "Кавалерия"],
    )
    assert match_texts(scene) == ["Russian cavalry charge at Borodino, 1812, oil painting"]
    no_shot = SceneQuery(id="s2", queries=["Бородино", "Borodino battle painting"])
    assert match_texts(no_shot) == ["Borodino battle painting"]
    assert match_texts(SceneQuery(id="s3", queries=["Бородино"])) == []


def candidate(cid: str, rank: int) -> MediaCandidate:
    return MediaCandidate(
        id=cid,
        provider="wikimedia",
        kind="image",
        page_url=f"https://example.org/{cid}",
        thumb_url=f"https://thumbs.example.org/{cid}.png",
        download_url=f"https://example.org/{cid}.jpg",
        width=1920,
        height=1080,
        license="PD",
        rank=rank,
    )


def test_clip_value_replaces_most_of_the_source_order() -> None:
    first, tenth = candidate("a", 0), candidate("b", 9)
    # Equal metadata score apart from the provider rank (0 vs 9).
    a = clip_value(-0.0, first, 0.24, 0.25)
    b = clip_value(-9.0, tenth, 0.30, 0.25)
    assert b > a
    assert abs(clip_value(0.0, first, 0.26, 0.25) - CLIP_WEIGHT * 0.01) < 1e-9


class FakeRanker:
    """Vectors from the preview's colour: red pictures match the text, blue ones do not."""

    def embed_texts(self, texts: list[str]) -> np.ndarray:
        return np.array([[1.0, 0.0]] * len(texts), dtype=np.float32)

    def embed_images(self, images: list[bytes]) -> list[np.ndarray | None]:
        out: list[np.ndarray | None] = []
        for data in images:
            r, _, b = Image.open(io.BytesIO(data)).convert("RGB").getpixel((0, 0))  # type: ignore[misc]
            vector = np.array([r, b], dtype=np.float32)
            out.append(vector / np.linalg.norm(vector))
        return out


class NoSources:
    def usable(self) -> tuple[list[Any], dict[str, str]]:
        return [], {}


def png(color: tuple[int, int, int]) -> bytes:
    data = io.BytesIO()
    Image.new("RGB", (32, 32), color).save(data, "PNG")
    return data.getvalue()


async def test_rerank_moves_the_matching_picture_up(tmp_path: Path) -> None:
    previews = {"a": png((10, 0, 250)), "b": png((240, 0, 20)), "c": png((120, 0, 120))}
    fetched: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        cid = request.url.path.strip("/").removesuffix(".png")
        fetched.append(cid)
        if cid == "c":
            return httpx.Response(404)
        return httpx.Response(200, content=previews[cid], headers={"content-type": "image/png"})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    search = SceneSearch(
        NoSources(),  # type: ignore[arg-type]
        SearchCache(tmp_path),
        FakeRanker(),  # type: ignore[arg-type]
        http,
    )
    scored = {c.id: (-float(c.rank), c) for c in (candidate("a", 0), candidate("b", 5))}
    scored["c"] = (-1.0, candidate("c", 1))
    scene = SceneQuery(id="s1", queries=["red thing"], describe=["a red thing"])
    await search.rerank(scene, scored)
    # Only the red picture stays: "a" does not show the scene, "c" had no preview to judge.
    assert list(scored) == ["b"]
    scored["c"] = (-1.0, candidate("c", 1))
    # Vectors are kept: a second ranking fetches nothing again (the broken preview is retried).
    fetched.clear()
    await search.rerank(scene, scored)
    assert fetched == ["c"]
    # No English text to compare with: nothing changes.
    before = dict(scored)
    await search.rerank(SceneQuery(id="s2", queries=["Бородино"]), scored)
    assert scored == before
    await http.aclose()


async def test_prepare_turns_ranking_off_when_the_model_cannot_be_fetched(
    tmp_path: Path,
) -> None:
    http = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    search = SceneSearch(
        NoSources(),  # type: ignore[arg-type]
        SearchCache(tmp_path),
        ClipRanker(http, tmp_path / "clip"),
        http,
    )
    await search.prepare()
    assert search.ranker is None
    assert search.ranking_error is not None and "HTTP 503" in search.ranking_error
    assert not list((tmp_path / "clip").rglob("*.part"))
    await http.aclose()


def test_ranker_knows_its_missing_files(tmp_path: Path) -> None:
    ranker = ClipRanker(httpx.AsyncClient(), tmp_path)
    assert set(ranker.missing()) == set(FILES)


def test_settings_add_the_ranker_enabled() -> None:
    old = ProviderSettings.model_validate({"llm": [{"id": "groq"}]})
    assert [(e.id, e.enabled) for e in old.ranking] == [("clip", True)]
    off = ProviderSettings(ranking=[ChainEntry(id="clip", enabled=False)])
    normalized = off.normalized([], known_ranking=["clip"])
    assert [(e.id, e.enabled) for e in normalized.ranking] == [("clip", False)]
    empty = ProviderSettings(ranking=[]).normalized([], known_ranking=["clip"])
    assert [(e.id, e.enabled) for e in empty.ranking] == [("clip", True)]
