"""Sounds of graphics synthesized by the interface and mixed in the render (ADR 0030)."""

from __future__ import annotations

import struct
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from storycut_engine.project.schema import Clip, Project
from storycut_engine.render.audio import audio_items
from storycut_engine.render.compositor import RenderError
from storycut_engine.render.sounds import (
    DEFAULT_SOUND_DB,
    SoundError,
    keep_only,
    missing,
    save,
    settings,
    sound_file,
)

KEY = "0123456789abcdef01234567"
OTHER = "fedcba9876543210fedcba98"


def wav(samples: int = 480) -> bytes:
    data = b"\x00\x00" * samples
    header = b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt "
    header += struct.pack("<IHHIIHH", 16, 1, 1, 48_000, 96_000, 2, 16)
    return header + b"data" + struct.pack("<I", len(data)) + data


def project_with_sound(**sfx: object) -> Project:
    project = Project(title="s")
    graphics = next(t for t in project.timeline.tracks if t.kind == "graphics")
    graphics.clips.append(
        Clip.model_validate(
            {"id": "g1", "template_id": "big_date", "start_us": 0, "out_us": 6_000_000}
        )
    )
    track = next(t for t in project.timeline.tracks if t.kind == "sfx")
    for name, value in sfx.items():
        setattr(track, name, value)
    track.clips.append(
        Clip.model_validate(
            {
                "id": "s1",
                "template_id": "motion_sound",
                "start_us": 1_000_000,
                "out_us": 6_000_000,
                "audio": {"volume_db": -2},
                "params": {"link": "g1"},
            }
        )
    )
    return project


def test_sound_files_are_kept_by_key(tmp_path: Path) -> None:
    assert missing(tmp_path, [KEY]) == [KEY]
    save(tmp_path, KEY, wav())
    assert missing(tmp_path, [KEY, OTHER]) == [OTHER]
    assert sound_file(tmp_path, KEY).read_bytes() == wav()
    with pytest.raises(SoundError):
        save(tmp_path, KEY, b"not a wav file at all, but long enough to have a header....")
    with pytest.raises(SoundError):
        save(tmp_path, "../x", wav())
    save(tmp_path, OTHER, wav())
    keep_only(tmp_path, {OTHER})
    assert missing(tmp_path, [KEY, OTHER]) == [KEY]


def test_settings_follow_the_interface() -> None:
    assert settings({}) == (True, DEFAULT_SOUND_DB)
    assert settings({"sounds": False, "sound_db": -12}) == (False, -12)
    assert settings({"sound_db": 40}) == (True, -6)
    assert settings({"sound_db": "loud"}) == (True, DEFAULT_SOUND_DB)
    assert settings({"sound_db": True}) == (True, DEFAULT_SOUND_DB)


def test_sounds_are_mixed_at_the_project_level(tmp_path: Path) -> None:
    project = project_with_sound()
    save(tmp_path, KEY, wav())
    (item,) = audio_items(project, tmp_path, {"s1": KEY})
    assert item.path == sound_file(tmp_path, KEY)
    assert item.start_us == 1_000_000
    assert item.gain == pytest.approx(10 ** ((DEFAULT_SOUND_DB - 2) / 20))
    # Without a key (its graphic is gone) the sound is silent, as in the preview.
    assert audio_items(project, tmp_path, {}) == []
    graphics = next(t for t in project.timeline.tracks if t.kind == "graphics")
    graphics.params = {"sounds": False}
    assert audio_items(project, tmp_path, {"s1": KEY}) == []
    assert audio_items(project_with_sound(muted=True), tmp_path, {"s1": KEY}) == []


def test_a_sound_that_was_not_written_stops_the_render(tmp_path: Path) -> None:
    with pytest.raises(RenderError):
        audio_items(project_with_sound(), tmp_path, {"s1": KEY})


def test_the_api_takes_sounds_from_the_interface(client: TestClient, tmp_path: Path) -> None:
    directory = tmp_path / "sounds_project"
    client.post("/api/projects/create", json={"directory": str(directory), "title": "S"})
    ask = client.post(
        "/api/projects/sounds/missing", json={"directory": str(directory), "keys": [KEY]}
    )
    assert ask.json() == {"missing": [KEY]}
    put = client.put(
        "/api/projects/sounds/file",
        params={"directory": str(directory), "key": KEY},
        content=wav(),
        headers={"Content-Type": "audio/wav"},
    )
    assert put.status_code == 200
    bad = client.put(
        "/api/projects/sounds/file", params={"directory": str(directory), "key": KEY}, content=b"x"
    )
    assert bad.status_code == 400
    ask = client.post(
        "/api/projects/sounds/missing", json={"directory": str(directory), "keys": [KEY]}
    )
    assert ask.json() == {"missing": []}
