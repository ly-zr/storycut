from __future__ import annotations

import gzip
import json
from pathlib import Path

import httpx
import pytest

from storycut_engine.pipeline.stress import (
    ACCENTS,
    BASE_URL,
    FILES,
    SmallDictionaries,
    StressFailed,
    clean_words,
    download,
    lookup,
    needed_keys,
    plus_to_acute,
    resolve,
    scan_accents,
)

PARITY = json.loads(
    (Path(__file__).parent / "fixtures" / "stress_parity.json").read_text(encoding="utf-8")
)


def test_words_are_cleaned_like_the_web_engine() -> None:
    assert clean_words(PARITY["words"]) == PARITY["clean"]


def test_resolve_matches_the_web_engine() -> None:
    small = SmallDictionaries.from_json(PARITY["small"])
    assert resolve(PARITY["clean"], small, PARITY["accents"]) == PARITY["expected"]


def test_needed_keys_cover_yo_forms_and_parts() -> None:
    small = SmallDictionaries.from_json(PARITY["small"])
    keys = needed_keys(["черный", "все", "русско-турецкий"], small)
    assert {"черный", "чёрный", "все", "всё", "русско", "турецкий"} <= keys


def test_plus_marks_become_acute_accents() -> None:
    assert plus_to_acute("з+амок") == "за́мок"
    assert plus_to_acute("австро-венг+ерский") == "австро-венге́рский"


def test_scan_keeps_only_needed_lines() -> None:
    lines = ["{\n", ' "аба": "аб+а",\n', ' "москва": "москв+а",\n', ' "нет": "н+ет"\n', "}\n"]
    assert scan_accents(lines, {"москва", "нет", "другое"}) == {"москва": "москв+а", "нет": "н+ет"}


def _write_dictionaries(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name, data in (
        ("accents_nn.json.gz", PARITY["small"]["accents_nn"]),
        ("omographs.json.gz", PARITY["small"]["omographs"]),
        ("yo_words.json.gz", PARITY["small"]["yo_words"]),
        ("yo_homographs.json.gz", PARITY["small"]["yo_homographs"]),
        (ACCENTS, PARITY["accents"]),
    ):
        # The same layout as RUAccent's files: one entry per line.
        with gzip.open(folder / name, "wt", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)


def test_lookup_reads_gzipped_files(tmp_path: Path) -> None:
    _write_dictionaries(tmp_path)
    assert lookup(tmp_path, PARITY["clean"]) == PARITY["expected"]


async def test_download_fetches_missing_files_only(tmp_path: Path) -> None:
    asked: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        return httpx.Response(200, content=gzip.compress(b"{}"))

    (tmp_path / ACCENTS).write_bytes(b"x")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        await download(http, tmp_path, lambda *_: None, lambda: None)
    assert sorted(asked) == sorted(BASE_URL + name for name in FILES if name != ACCENTS)
    assert all((tmp_path / name).is_file() for name in FILES)
    assert not list(tmp_path.glob("*.part"))


async def test_download_failure_keeps_no_partial_file(tmp_path: Path) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(404))
    ) as http:
        with pytest.raises(StressFailed):
            await download(http, tmp_path, lambda *_: None, lambda: None)
    assert not list(tmp_path.iterdir())


def test_no_mark_where_it_says_nothing() -> None:
    assert plus_to_acute("ч+ёрный") == "чёрный"
    assert plus_to_acute("н+а") == "на"
    assert plus_to_acute("п+о-м+оему") == "по-мо́ему"
