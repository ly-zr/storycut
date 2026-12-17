from __future__ import annotations

import dataclasses
import json
import math
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from storycut_engine.ffmpeg import find_tool
from storycut_engine.project.schema import (
    Asset,
    AssetOrigin,
    Clip,
    EnvelopePoint,
    Filter,
    Marker,
    Project,
    Timeline,
    Track,
    Transform,
)
from storycut_engine.project.store import PROJECT_FILE
from storycut_engine.render import audio as audio_module
from storycut_engine.render import ducking, envelope
from storycut_engine.render import encode as encode_module
from storycut_engine.render import export as export_module
from storycut_engine.render.compositor import (
    MainTrackRenderer,
    RenderError,
    frame_count,
    frame_time,
)
from storycut_engine.render.export import (
    ExportParams,
    chapters_metadata,
    export,
    plan_parts,
    safe_name,
)
from storycut_engine.render.filters import (
    GRAIN_SPREAD,
    FrameFilter,
    LutError,
    LutStore,
    apply_pointwise,
    grain_noise,
    look_of,
    parse_cube,
    sample_lut,
)
from storycut_engine.render.geometry import (
    KenBurns,
    Viewpoint,
    clip_window,
    clips_at,
    fade_at,
    forward_placement,
    inverse_placement,
    ken_burns_of,
    motion_rect,
    normalize_transform,
    view_rect,
)
from storycut_engine.render.transitions import from_clip_type, mix_weights, slide_offsets

PARITY = Path(__file__).parent / "fixtures" / "render_parity.json"
FFMPEG = find_tool("ffmpeg", None)
FFPROBE = find_tool("ffprobe", None)
needs_ffmpeg = pytest.mark.skipif(FFMPEG is None or FFPROBE is None, reason="no FFmpeg")


# -- parity with the TypeScript preview -------------------------------------------------------


def _parity() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(PARITY.read_text("utf-8"))
    return data


def test_view_rects_match_the_preview() -> None:
    for case in _parity()["viewRect"]:
        v = case["view"]
        rect = view_rect(Viewpoint(v["zoom"], v["cx"], v["cy"]), *case["args"])
        assert [rect.x, rect.y, rect.w, rect.h] == pytest.approx(case["rect"], abs=1e-6)


def test_motion_rects_match_the_preview() -> None:
    for case in _parity()["motionRect"]:
        motion = ken_burns_of(case["motion"])
        assert motion is not None
        rect = motion_rect(motion, case["t"], *case["args"])
        assert [rect.x, rect.y, rect.w, rect.h] == pytest.approx(case["rect"], abs=1e-6)


def test_transforms_match_the_preview() -> None:
    data = _parity()["transform"]
    for case in data["cases"]:
        placement = normalize_transform(case["input"])
        n = case["normalized"]
        assert [placement.scale, placement.x, placement.y, placement.rotation] == pytest.approx(
            [n["scale"], n["x"], n["y"], n["rotation"]], abs=1e-9
        )
        assert list(placement.crop) == pytest.approx(n["crop"], abs=1e-9)
        assert inverse_placement(placement, 1920, 1080) == pytest.approx(case["inverse"], abs=1e-6)
        assert forward_placement(placement, 1920, 1080) == pytest.approx(case["forward"], abs=1e-6)
    for case in data["windows"]:
        clip = Clip(
            id="w",
            asset_id="a",
            start_us=0,
            out_us=5_000_000,
            motion=case["motion"],
            transform=case["transform"],
        )
        rect = clip_window(clip, case["t"], *case["args"])
        assert [rect.x, rect.y, rect.w, rect.h] == pytest.approx(case["rect"], abs=1e-6)


def test_placement_round_trips() -> None:
    placement = normalize_transform({"scale": 0.7, "x": 0.1, "y": -0.2, "rotation": 33})
    fx, fy = forward_placement(placement, 1920, 1080), inverse_placement(placement, 1920, 1080)
    for x, y in [(0, 0), (1920, 1080), (400, 900)]:
        px, py = fx[0] * x + fx[1] * y + fx[2], fx[3] * x + fx[4] * y + fx[5]
        qx, qy = fy[0] * px + fy[1] * py + fy[2], fy[3] * px + fy[4] * py + fy[5]
        assert (qx, qy) == pytest.approx((x, y), abs=1e-6)


def test_transition_weights_match_the_preview() -> None:
    for case in _parity()["mixAt"]:
        a, b, c = mix_weights(case["type"], case["t"], case["x"], case["y"], *case["size"])
        assert [float(a), float(b), float(c)] == pytest.approx(case["mix"], abs=1e-9), case


def test_slide_offsets_match_the_preview() -> None:
    for case in _parity()["slideOffsets"]:
        assert list(slide_offsets(case["type"], case["t"])) == pytest.approx(case["offsets"])


def test_lut_matches_the_preview() -> None:
    data = _parity()["filters"]
    lut = parse_cube(data["cube"])
    for case in data["lut"]:
        out = sample_lut(lut, np.array(case["rgb"], dtype=np.float32))
        assert out.tolist() == pytest.approx(case["out"], abs=1e-5), case


def test_grain_matches_the_preview() -> None:
    for case in _parity()["filters"]["grain"]:
        noise = grain_noise(np.array(case["x"]), np.array(case["y"]), case["frame"])
        assert float(noise) == pytest.approx(case["noise"], abs=1e-12), case


def test_filters_match_the_preview() -> None:
    data = _parity()["filters"]
    lut = parse_cube(data["cube"])
    for case in data["pixels"]:
        look = look_of(case["filters"])
        rgb = np.array(case["rgb"], dtype=np.float32)
        lut_rgb = sample_lut(lut, rgb) if look.lut_path else None
        x, y = np.array(case["x"]), np.array(case["y"])
        out = apply_pointwise(look, rgb, x, y, tuple(case["size"]), case["frame"], lut_rgb)
        assert out.tolist() == pytest.approx(case["out"], abs=1e-4), case


def test_bad_cube_files_are_refused() -> None:
    with pytest.raises(LutError):
        parse_cube("LUT_1D_SIZE 4\n0 0 0\n")
    with pytest.raises(LutError):
        parse_cube("LUT_3D_SIZE 2\n0 0 0\n1 1 1\n")
    with pytest.raises(LutError):
        parse_cube("TITLE x\n")


def test_frame_filter_uses_the_full_lut_table(tmp_path: Path) -> None:
    (tmp_path / "luts").mkdir()
    (tmp_path / "luts" / "p.cube").write_text(_parity()["filters"]["cube"], "utf-8")
    store = LutStore(tmp_path.resolve())
    rng = np.random.default_rng(1)
    pixels = rng.integers(0, 256, (8, 16, 3), dtype=np.uint8)
    frame = Image.fromarray(pixels, "RGB")
    look = look_of([{"type": "lut", "params": {"path": "luts/p.cube", "intensity": 0.8}}])
    out = np.asarray(FrameFilter((16, 8), store).apply(frame, look, 0, 1.0)).astype(int)
    lut = store.load("luts/p.cube")
    rgb = pixels.astype(np.float32) / 255
    ys, xs = np.mgrid[0:8, 0:16]
    want = apply_pointwise(look, rgb, xs, ys, (16, 8), 0, sample_lut(lut, rgb))
    assert np.abs(out - np.round(want * 255)).max() <= 1
    with pytest.raises(LutError):
        store.load("../outside.cube")


def test_frame_filter_fast_paths_match_the_reference(tmp_path: Path) -> None:
    """The export's fast filters (ADR 0101) stay within two 8-bit levels of apply_pointwise."""
    rng = np.random.default_rng(2)
    pixels = rng.integers(0, 256, (24, 40, 3), dtype=np.uint8)
    frame = Image.fromarray(pixels, "RGB")
    rgb = pixels.astype(np.float32) / 255
    ys, xs = np.mgrid[0:24, 0:40]
    store = LutStore(tmp_path.resolve())
    colour = [
        {
            "type": "eq",
            "params": {"brightness": 0.05, "contrast": 1.2, "saturation": 0.7, "gamma": 1.3},
        },
        {"type": "color", "params": {"temperature": 0.3, "tint": -0.2}},
    ]
    vignette = [{"type": "vignette", "params": {"amount": 0.6, "size": 0.3}}]
    area = [{"type": "area", "params": {"amount": 0.7, "x": 0.3, "y": 0.6, "w": 0.3, "h": 0.4}}]
    for filters in (colour, vignette, colour + vignette, area, vignette + area):
        look = look_of(filters)
        out = np.asarray(FrameFilter((40, 24), store).apply(frame, look, 0, 0.8)).astype(int)
        want = apply_pointwise(look, rgb, xs, ys, (40, 24), 0) * 0.8
        assert np.abs(out - np.round(want * 255)).max() <= 2, filters

    # Grain: zero-mean noise of the preview's strength, a new pattern for each grain frame.
    flat = Image.new("RGB", (40, 24), (128, 128, 128))
    look = look_of([{"type": "grain", "params": {"amount": 1}}])
    grain = FrameFilter((40, 24), store)
    a = np.asarray(grain.apply(flat, look, 0, 1.0)).astype(int) - 128
    b = np.asarray(grain.apply(flat, look, 1_000_000, 1.0)).astype(int) - 128
    spread = GRAIN_SPREAD * 255
    assert abs(a.mean()) < 3 and a.std() == pytest.approx(spread / math.sqrt(12), rel=0.15)
    assert (a[..., 0] == a[..., 1]).all() and not (a == b).all()


def test_clip_timing() -> None:
    clips = [
        Clip(asset_id="a", start_us=0, out_us=6_000_000),
        Clip(asset_id="b", start_us=5_800_000, out_us=6_000_000),
        Clip(asset_id="c", start_us=11_800_000, out_us=5_000_000),
    ]
    assert [c.asset_id for c in clips_at(clips, 5_900_000)] == ["a", "b"]
    assert clips_at(clips, 16_800_000) == []
    faded = Clip(
        asset_id="f", start_us=1_000_000, out_us=4_000_000, fade_in_us=1_000_000,
        fade_out_us=2_000_000,
    )  # fmt: skip
    assert fade_at(faded, 1_500_000) == pytest.approx(0.5)
    assert fade_at(faded, 4_000_000) == pytest.approx(0.5)
    assert from_clip_type("xfade:fade") == "fade"
    assert from_clip_type("xfade:nonsense") is None
    assert frame_time(30, 30) == 1_000_000
    assert frame_count(1_000_001, 30) == 31


def test_safe_names() -> None:
    assert safe_name('Падение: "Константинополя"?') == "Падение Константинополя"
    assert safe_name("CON") == "_CON"
    assert safe_name("...") == "video"


# -- rendering ----------------------------------------------------------------------------


def _picture(path: Path, size: tuple[int, int], colour: tuple[int, int, int]) -> None:
    image = Image.new("RGB", size, colour)
    # A white square in the middle, to see motion.
    w, h = size
    image.paste((255, 255, 255), (w // 2 - w // 10, h // 2 - h // 10, w // 2 + w // 10, h // 2))
    image.save(path, quality=92)


def _origin() -> AssetOrigin:
    return AssetOrigin(type="user")


def _project(folder: Path) -> Project:
    assert FFMPEG is not None
    (folder / "media").mkdir(parents=True)
    _picture(folder / "media" / "red.jpg", (1600, 1200), (200, 30, 30))
    _picture(folder / "media" / "blue.png", (2400, 1000), (30, 30, 200))
    subprocess.run(
        [
            str(FFMPEG),
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            str(folder / "media" / "voice.wav"),
        ],
        check=True,
    )
    project = Project(title="Render: test")
    project.assets = {
        "red": Asset(id="red", kind="image", path="media/red.jpg", origin=_origin()),
        "blue": Asset(id="blue", kind="image", path="media/blue.png", origin=_origin()),
        "voice": Asset(id="voice", kind="audio", path="media/voice.wav", origin=_origin()),
    }
    motion = {
        "type": "ken_burns",
        "pattern": "zoom_in",
        "from": {"zoom": 1, "cx": 0.5, "cy": 0.5},
        "to": {"zoom": 1.2, "cx": 0.4, "cy": 0.45},
        "easing": "linear",
    }
    tracks = {t.kind: t for t in project.timeline.tracks}
    tracks["main_video"].clips = [
        Clip(id="c1", asset_id="red", start_us=0, out_us=2_200_000, motion=motion,
             fade_in_us=500_000),
        Clip(id="c2", asset_id="blue", start_us=1_800_000, out_us=2_200_000,
             transition_in={"type": "xfade:circleopen", "duration_us": 400_000},
             fade_out_us=500_000),
    ]  # fmt: skip
    tracks["voice"].clips = [
        Clip(id="v1", asset_id="voice", start_us=500_000, out_us=3_000_000, audio={}),
    ]
    project.timeline.duration_us = 4_000_000
    project.timeline.markers = [
        Marker(at_us=0, label="Intro", kind="chapter"),
        Marker(at_us=2_000_000, label="Part; two", kind="chapter"),
    ]
    (folder / PROJECT_FILE).write_text(project.model_dump_json(), encoding="utf-8")
    return project


def _probe(path: Path) -> dict[str, Any]:
    assert FFPROBE is not None
    out = subprocess.run(
        [
            str(FFPROBE),
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-show_chapters",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    data: dict[str, Any] = json.loads(out)
    return data


@needs_ffmpeg
def test_frames_go_through_the_clip_filters(tmp_path: Path) -> None:
    project = _project(tmp_path)
    assert FFMPEG is not None
    clips = project.timeline.tracks[2].clips
    clips[0].filters = [
        Filter(type="eq", params={"saturation": 0}),
        Filter(type="vignette", params={"amount": 1, "size": 0.2}),
    ]
    renderer = MainTrackRenderer(tmp_path, clips, project.assets, (320, 180), 10, FFMPEG)
    frame = np.frombuffer(next(iter(renderer.frames(10, 11))), np.uint8).reshape(180, 320, 3)
    centre = frame[90, 160].astype(int)
    assert abs(centre[0] - centre[1]) <= 1 and abs(centre[1] - centre[2]) <= 1  # grey
    assert centre[0] > 30
    assert frame[0, 0].max() < centre[0] // 4  # the vignette darkens the corner
    # A missing LUT stops the render before it starts, naming the file.
    clips[0].filters = [Filter(type="lut", params={"path": "luts/missing.cube"})]
    renderer = MainTrackRenderer(tmp_path, clips, project.assets, (320, 180), 10, FFMPEG)
    with pytest.raises(RenderError, match=r"missing\.cube"):
        renderer.check_sources()


@needs_ffmpeg
def test_frames_are_cropped_and_placed(tmp_path: Path) -> None:
    project = _project(tmp_path)
    assert FFMPEG is not None
    clips = project.timeline.tracks[2].clips[:1]
    clips[0].motion = None
    clips[0].fade_in_us = 0
    # Half size, moved right: black on the left, the picture on the right.
    clips[0].transform = Transform(scale=0.5, x=0.25)
    renderer = MainTrackRenderer(tmp_path, clips, project.assets, (320, 180), 10, FFMPEG)
    frame = np.frombuffer(next(iter(renderer.frames(5, 6))), np.uint8).reshape(180, 320, 3)
    assert frame[90, 40].max() == 0 and frame[10, 200].max() == 0
    assert frame[60, 200, 0] > 150 > frame[60, 200, 2]
    # Cropping the left 40% away: the white square in the middle of the source (x 40..60%)
    # becomes the left third of the frame.
    clips[0].transform = Transform(crop=(0.4, 0, 0, 0))
    renderer = MainTrackRenderer(tmp_path, clips, project.assets, (320, 180), 10, FFMPEG)
    frame = np.frombuffer(next(iter(renderer.frames(5, 6))), np.uint8).reshape(180, 320, 3)
    white = np.argwhere((frame > 240).all(axis=2))
    assert white.size and white[:, 1].min() < 160 / 3
    # A quarter turn at half size leaves the left and right edges black.
    clips[0].transform = Transform(rotation=90, scale=0.5)
    renderer = MainTrackRenderer(tmp_path, clips, project.assets, (320, 180), 10, FFMPEG)
    frame = np.frombuffer(next(iter(renderer.frames(5, 6))), np.uint8).reshape(180, 320, 3)
    assert frame[90, 5].max() == 0 and frame[90, 160].max() > 100


@needs_ffmpeg
def test_frames_follow_motion_and_transitions(tmp_path: Path) -> None:
    project = _project(tmp_path)
    assert FFMPEG is not None
    clips = project.timeline.tracks[2].clips
    renderer = MainTrackRenderer(tmp_path, clips, project.assets, (320, 180), 10, FFMPEG)
    frames = [np.frombuffer(f, np.uint8).reshape(180, 320, 3) for f in renderer.frames(0, 40)]
    assert len(frames) == 40
    assert frames[0].max() == 0  # fades in from black
    red, blue = frames[10], frames[30]
    assert red[5, 5, 0] > 150 > red[5, 5, 2]
    assert blue[5, 5, 2] > 150 > blue[5, 5, 0]
    # Mid-transition (circleopen): the centre already shows B, the corners still show A.
    middle = frames[20]
    assert middle[90, 160, 2] > middle[90, 160, 0] or middle[90, 160].min() > 200
    assert middle[2, 2, 0] > middle[2, 2, 2]
    # Zooming in: the white square grows.
    assert (frames[12] > 240).all(axis=2).sum() > (frames[6] > 240).all(axis=2).sum()


@needs_ffmpeg
def test_export_renders_parts_and_reuses_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _project(tmp_path)
    monkeypatch.setattr(export_module, "PART_SECONDS", 2)
    seen: list[float] = []
    params = ExportParams(directory=str(tmp_path), preset="draft_720p", encoder="libx264")
    result = export(tmp_path, params, None, lambda v, _m: seen.append(v), lambda: False)

    out = tmp_path / result["path"]
    assert result["path"] == "renders/Render test/Render test_draft.mp4"
    assert result["parts"] == 2 and result["reused_parts"] == 0
    assert seen == sorted(seen) and seen[-1] >= 0.97
    info = _probe(out)
    kinds = {s["codec_type"]: s for s in info["streams"]}
    assert kinds["video"]["width"] == 1280 and kinds["video"]["height"] == 720
    assert kinds["video"]["codec_name"] == "h264"
    assert kinds["audio"]["codec_name"] == "aac" and kinds["audio"]["sample_rate"] == "48000"
    assert float(info["format"]["duration"]) == pytest.approx(4.0, abs=0.1)
    assert [c["tags"]["title"] for c in info["chapters"]] == ["Intro", "Part; two"]

    again = export(tmp_path, params, None, lambda *_: None, lambda: False)
    assert again["reused_parts"] == 2
    assert len(list((tmp_path / "cache" / "render").glob("part_*.mp4"))) == 2


@needs_ffmpeg
def test_master_copy_is_prores_with_pcm_and_stems(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _project(tmp_path)
    small = dataclasses.replace(export_module.PRESETS["master"], width=320, height=180)
    monkeypatch.setitem(export_module.PRESETS, "master", small)
    params = ExportParams(directory=str(tmp_path), preset="master", stems=True)
    result = export(tmp_path, params, None, lambda *_: None, lambda: False)

    assert result["path"] == "renders/Render test/Render test_master.mov"
    assert result["encoder"] == "prores_ks"
    info = _probe(tmp_path / result["path"])
    kinds = {s["codec_type"]: s for s in info["streams"]}
    assert kinds["video"]["codec_name"] == "prores"
    assert kinds["video"]["pix_fmt"] == "yuv422p10le"
    assert kinds["audio"]["codec_name"] == "pcm_s24le"
    assert float(info["format"]["duration"]) == pytest.approx(4.0, abs=0.1)
    # Only the voice track has clips: one stem, as long as the video, in float.
    assert result["stems"] == ["renders/Render test/stems/Render test_voice.wav"]
    stem = _probe(tmp_path / result["stems"][0])["streams"][0]
    assert stem["codec_name"] == "pcm_f32le" and stem["sample_rate"] == "48000"
    assert float(stem["duration"]) == pytest.approx(4.0, abs=0.05)

    # The sound is reused from the cache, and the stems still get their gain.
    again = export(tmp_path, params, None, lambda *_: None, lambda: False)
    assert again["reused_parts"] == again["parts"]
    assert again["stems"] == result["stems"]


@needs_ffmpeg
def test_audio_only_export_writes_a_wav_without_video(tmp_path: Path) -> None:
    _project(tmp_path)
    params = ExportParams(directory=str(tmp_path), preset="audio_voice")
    result = export(tmp_path, params, None, lambda *_: None, lambda: False)

    assert result["path"] == "renders/Render test/Render test_voice.wav"
    assert result["preset"] == "audio_voice" and result["parts"] == 0
    info = _probe(tmp_path / result["path"])
    assert [s["codec_type"] for s in info["streams"]] == ["audio"]
    stream = info["streams"][0]
    assert stream["codec_name"] == "pcm_s24le" and stream["sample_rate"] == "48000"
    # As long as the timeline, so it lines up with the picture at 0:00.
    assert float(info["format"]["duration"]) == pytest.approx(4.0, abs=0.05)
    assert not list((tmp_path / "cache" / "render").glob("part_*"))
    # Brought to -14 LUFS by the gain and limiter (ADR 0099), peaks under -1 dBFS.
    assert FFMPEG is not None
    log = subprocess.run(
        [str(FFMPEG), "-hide_banner", "-nostats", "-i", str(tmp_path / result["path"]),
         "-af", "ebur128=peak=sample:framelog=quiet", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    ).stderr  # fmt: skip
    measured = audio_module.parse_loudness(log)
    assert measured is not None
    assert float(measured["input_i"]) == pytest.approx(-14.0, abs=1.0)
    assert float(measured["input_tp"]) <= -0.9

    mix = export(tmp_path, ExportParams(directory=str(tmp_path), preset="audio_mix"), None,
                 lambda *_: None, lambda: False)  # fmt: skip
    assert mix["path"] == "renders/Render test/Render test_audio.wav"

    params = ExportParams(directory=str(tmp_path), preset="audio_voice", audio_format="mp3")
    mp3 = export(tmp_path, params, None, lambda *_: None, lambda: False)
    assert mp3["path"] == "renders/Render test/Render test_voice.mp3"
    stream = _probe(tmp_path / mp3["path"])["streams"][0]
    assert stream["codec_name"] == "mp3" and stream["sample_rate"] == "48000"


def test_presets_pick_codecs_and_names(monkeypatch: pytest.MonkeyPatch) -> None:
    presets = export_module.PRESETS
    assert presets["youtube_4k"].codec == "hevc" and presets["youtube_4k"].width == 3840
    assert presets["youtube_1440p"].codec == "h264" and presets["youtube_1440p"].suffix == "_1440p"
    assert presets["master"].container == "mov" and presets["master"].pcm
    assert presets["draft_720p"].suffix == "_draft" and presets["youtube_1080p"].suffix == ""

    ffmpeg = Path("ffmpeg")
    monkeypatch.setattr(encode_module, "nvenc_problem", lambda _f, _e: None)
    assert encode_module.pick_encoder(ffmpeg, "auto", "hevc") == ("hevc_nvenc", None)
    assert encode_module.pick_encoder(ffmpeg, "libx264", "hevc") == ("libx265", None)
    assert encode_module.pick_encoder(ffmpeg, "auto", "prores") == ("prores_ks", None)
    monkeypatch.setattr(encode_module, "nvenc_problem", lambda _f, _e: "old driver")
    assert encode_module.pick_encoder(ffmpeg, "auto", "hevc") == ("libx265", "old driver")

    hevc = encode_module.video_args(presets["youtube_4k"], "libx265", 30)
    assert hevc[hevc.index("-c:v") + 1] == "libx265" and "hvc1" in hevc
    assert "-crf" in hevc and "-profile:v" in hevc and "main" in hevc
    prores = encode_module.video_args(presets["master"], "prores_ks", 30)
    assert prores[prores.index("-profile:v") + 1] == "3"
    assert "yuv422p10le" in prores and "-b:v" not in prores


def test_loudness_comes_from_the_ebur128_summary() -> None:
    log = """[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -23.4 LUFS
    Threshold: -33.6 LUFS

  Sample peak:
    Peak:       -4.2 dBFS
"""
    assert audio_module.parse_loudness(log) == {"input_i": "-23.4", "input_tp": "-4.2"}
    assert audio_module.parse_loudness(log.replace("-23.4", "-70.0")) is None
    assert audio_module.parse_loudness(log.replace("-23.4", "-inf")) is None
    with pytest.raises(RenderError):
        audio_module.parse_loudness("no summary")
    gain = audio_module.loudness_filter({"input_i": "-23.4", "input_tp": "-4.2"})
    assert gain.startswith("volume=9.400dB,alimiter=limit=0.8913")
    assert audio_module.loudness_filter(None) == "volume=2.0"


def test_stem_gain_follows_the_mix_loudness() -> None:
    # A quiet mix is raised to -14 LUFS...
    gain = audio_module.stem_gain({"input_i": "-26", "input_tp": "-20"})
    assert gain == pytest.approx(10 ** (12 / 20))
    # ...unless the peaks would pass -1 dBTP.
    gain = audio_module.stem_gain({"input_i": "-26", "input_tp": "-5"})
    assert gain == pytest.approx(10 ** (4 / 20))
    assert audio_module.stem_gain(None) == pytest.approx(2.0)


def test_audio_items_know_their_stem(tmp_path: Path) -> None:
    project = _project(tmp_path)
    items = audio_module.audio_items(project, tmp_path)
    assert [i.stem for i in items] == ["voice"]


def test_parts_change_only_where_the_timeline_changed(tmp_path: Path) -> None:
    if FFMPEG is None:
        pytest.skip("no FFmpeg")
    project = _project(tmp_path)
    preset = export_module.PRESETS["draft_720p"]
    clips = export_module.main_clips(project)
    cache = tmp_path / "cache"
    before = plan_parts(tmp_path, project, clips, preset, "libx264", 4_000_000, cache)
    clips[1].transition_in = None
    after = plan_parts(tmp_path, project, clips, preset, "libx264", 4_000_000, cache)
    assert len(before) == 1 and before[0].path != after[0].path


def test_chapter_metadata_escapes_titles() -> None:
    project = Project(title="A=B")
    project.timeline.markers = [
        Marker(at_us=500_000, label="One", kind="chapter"),
        Marker(at_us=60_000_000, label="Two; #2", kind="chapter"),
    ]
    text = chapters_metadata(project, 90_000_000)
    assert "title=A\\=B" in text
    assert "START=0\nEND=60000\ntitle=One" in text
    assert "START=60000\nEND=90000\ntitle=Two\\; \\#2" in text


def test_kenburns_max_zoom() -> None:
    motion = KenBurns(Viewpoint(1.2, 0.5, 0.5), Viewpoint(1, 0.5, 0.5))
    assert motion.max_zoom == 1.2


@needs_ffmpeg
def test_exact_preview_renders_a_range_once(tmp_path: Path) -> None:
    from storycut_engine.render.exact import ExactParams, exact_preview

    project = _project(tmp_path)
    project.settings.resolution = (320, 180)
    project.settings.fps = 10
    (tmp_path / PROJECT_FILE).write_text(project.model_dump_json(), encoding="utf-8")
    params = ExactParams(directory=str(tmp_path), start_us=1_000_000, duration_us=1_000_000)
    ffmpeg_dir = FFMPEG.parent if FFMPEG else None
    result = exact_preview(tmp_path, params, ffmpeg_dir, lambda v, m: None, lambda: False)
    assert result["start_us"] == 1_000_000 and result["end_us"] == 2_000_000
    out = tmp_path / result["path"]
    assert out.is_file()
    info = _probe(out)
    video = info["streams"][0]
    assert (video["width"], video["height"]) == (320, 180)
    assert not any(s["codec_type"] == "audio" for s in info["streams"])
    # The same range again: the file is reused.
    stamp = out.stat().st_mtime_ns
    again = exact_preview(tmp_path, params, ffmpeg_dir, lambda v, m: None, lambda: False)
    assert again["path"] == result["path"]
    assert out.stat().st_size > 0 and stamp <= out.stat().st_mtime_ns


def test_ducking_matches_the_preview() -> None:
    case = _parity()["ducking"]
    voice = [
        Clip(asset_id="v", start_us=c["start_us"], in_us=c["in_us"], out_us=c["out_us"],
             speed=c["speed"])
        for c in case["voice"]
    ]  # fmt: skip
    timeline = Timeline(tracks=[Track(kind="voice", clips=voice)])
    spans = ducking.speech_spans(timeline)
    assert [list(s) for s in spans] == case["spans"]
    corners = ducking.points(spans)
    assert [x for corner in corners for x in corner] == pytest.approx(
        [x for p in case["points"] for x in (p["at"], p["amount"])]
    )
    for entry in case["settings"]:
        track = Track(kind=entry["track"]["kind"], params=entry["track"]["params"])
        assert ducking.settings(track) == (entry["on"], pytest.approx(entry["depth_db"]))
        assert ducking.floor(track) == pytest.approx(entry["floor"])
    c = case["curve"]
    gain = ducking.curve(corners, c["floor"], c["start"], c["length"], c["rate"])
    assert gain is not None
    assert gain.tolist() == pytest.approx(c["gain"], abs=1e-6)


def test_envelope_matches_the_preview() -> None:
    case = _parity()["envelope"]
    points = [EnvelopePoint.model_construct(**p) for p in case["points"]]
    corners = envelope.corners(points, case["in_us"], case["speed"])
    assert [x for corner in corners for x in corner] == pytest.approx(
        [x for c in case["corners"] for x in (c["at"], c["gain"])]
    )
    c = case["curve"]
    gain = envelope.curve(corners, c["length"], c["rate"])
    assert gain is not None
    assert gain.tolist() == pytest.approx(c["gain"], abs=1e-6)
    assert envelope.curve((), 10, 50) is None


def test_envelope_shapes_the_clip(tmp_path: Path) -> None:
    project = Project(title="Envelope")
    project.assets = {
        "song": Asset(id="song", kind="audio", path="media/song.mp3", origin=_origin()),
    }
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "song.mp3").write_bytes(b"")
    music_track = next(t for t in project.timeline.tracks if t.kind == "music")
    envelope_points = [{"at_us": 2_000_000, "gain_db": 0}, {"at_us": 3_000_000, "gain_db": -60}]
    music_track.clips = [
        Clip(id="m", asset_id="song", start_us=0, in_us=1_000_000, out_us=5_000_000,
             audio={"envelope": envelope_points})
    ]  # fmt: skip
    (item,) = audio_module.audio_items(project, tmp_path)
    assert item.envelope == ((1_000_000, 1.0), (2_000_000, 0.0))
    samples = np.ones((audio_module.RATE * 4, 2), np.float32)
    shaped = audio_module._shape(item, samples)
    second = audio_module.RATE
    assert shaped[0, 0] == pytest.approx(1)
    assert shaped[second + second // 2, 1] == pytest.approx(0.5, abs=1e-3)
    assert shaped[3 * second, 0] == 0


def test_music_clips_that_ask_for_it_duck(tmp_path: Path) -> None:
    project = Project(title="Ducking")
    project.assets = {
        "song": Asset(id="song", kind="audio", path="media/song.mp3", origin=_origin()),
        "voice": Asset(id="voice", kind="audio", path="media/voice.wav", origin=_origin()),
    }
    tracks = {t.kind: t for t in project.timeline.tracks}
    tracks["voice"].clips = [
        Clip(id="v", asset_id="voice", start_us=0, out_us=1_000_000, audio={"ducking": True})
    ]
    tracks["music"].params = {"duck": {"on": True, "depth_db": 20}}
    (tmp_path / "media").mkdir()
    for name in ("song.mp3", "voice.wav"):
        (tmp_path / "media" / name).write_bytes(b"")
    tracks["music"].clips = [
        Clip(id="m", asset_id="song", start_us=0, out_us=1_000_000, audio={"ducking": True}),
        Clip(id="n", asset_id="song", start_us=1_000_000, out_us=1_000_000, audio={}),
    ]
    items = audio_module.audio_items(project, tmp_path)
    duck = {i.path.name + str(i.start_us): i.duck for i in items}
    assert duck["voice.wav0"] == 1
    assert duck["song.mp30"] == pytest.approx(0.1)
    assert duck["song.mp31000000"] == 1


def test_end_fades_only_when_asked() -> None:
    clips = [
        Clip(asset_id="a", start_us=0, out_us=4_000_000),
        Clip(asset_id="b", start_us=4_000_000, out_us=4_000_000),
    ]
    assert all(c.fade_in_us == 0 and c.fade_out_us == 0 for c in clips)
    export_module.add_end_fades(clips)
    assert clips[0].fade_in_us == export_module.FADE_IN_US
    assert clips[1].fade_out_us == export_module.FADE_OUT_US
    assert clips[0].fade_out_us == 0 and clips[1].fade_in_us == 0


def test_solo_silences_the_other_tracks() -> None:
    voice = Track(kind="voice", clips=[Clip(asset_id="v", start_us=0, out_us=2_000_000)])
    music = Track(kind="music", solo=True)
    timeline = Timeline(tracks=[voice, music])
    solo = any(t.solo for t in timeline.tracks)
    assert ducking.silenced(voice, solo)
    assert not ducking.silenced(music, solo)
    assert ducking.speech_spans(timeline) == []
    music.solo = False
    assert ducking.speech_spans(timeline) == [(0, 2_000_000)]
