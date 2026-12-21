from __future__ import annotations

import base64
import time
import wave
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from storycut_engine.ffmpeg import find_tool
from storycut_engine.render import preview_media as pm


def _project(client: TestClient, tmp_path: Path) -> Path:
    directory = tmp_path / "proj"
    client.post("/api/projects/create", json={"directory": str(directory), "title": "t"})
    return directory


def _wav(path: Path, seconds: float, rate: int = 16000) -> None:
    t = np.arange(int(seconds * rate)) / rate
    # Silence for the first half, then a loud tone.
    samples = np.where(t < seconds / 2, 0.0, 0.8 * np.sin(2 * np.pi * 440 * t))
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes((samples * 32767).astype("<i2").tobytes())


def _video(path: Path, frames: int = 30, fps: int = 10) -> None:
    import av

    with av.open(str(path), "w") as container:
        stream = container.add_stream("mpeg4", rate=fps)
        stream.width, stream.height, stream.pix_fmt = 320, 240, "yuv420p"
        for i in range(frames):
            pixels = np.full((240, 320, 3), (i * 8) % 256, np.uint8)
            frame = av.VideoFrame.from_ndarray(pixels, format="rgb24")
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


def test_peaks_from_samples() -> None:
    samples = np.concatenate([np.zeros(80), np.full(80, 0.5), np.full(40, -1.0)])
    peaks = pm.peaks_from_samples(samples, 8000, rate=100)
    assert list(peaks) == [0, 128, 255]
    assert pm.peaks_from_samples(np.zeros(0), 8000) == b""


def test_waveform_endpoint_and_cache(client: TestClient, tmp_path: Path) -> None:
    directory = _project(client, tmp_path)
    _wav(directory / "media" / "voice.wav", 2.0)
    query = {"directory": str(directory), "path": "media/voice.wav"}
    body = client.get("/api/projects/waveform", params=query).json()
    assert body["rate"] == 100
    peaks = base64.b64decode(body["peaks"])
    assert len(peaks) == 200
    assert max(peaks[:90]) == 0 and min(peaks[110:]) > 150
    assert len(list((directory / pm.WAVE_DIR).iterdir())) == 1
    # A second request reads the cache.
    assert client.get("/api/projects/waveform", params=query).json() == body


def test_media_paths_stay_inside_the_project(client: TestClient, tmp_path: Path) -> None:
    directory = _project(client, tmp_path)
    (tmp_path / "secret.wav").write_bytes(b"x")
    bad = {"directory": str(directory), "path": "../secret.wav"}
    assert client.get("/api/projects/waveform", params=bad).status_code == 403
    missing = {"directory": str(directory), "path": "media/none.wav"}
    assert client.get("/api/projects/thumbnail", params=missing).status_code == 404
    other = {"directory": str(tmp_path), "path": "secret.wav"}
    assert client.get("/api/projects/thumbnail", params=other).status_code == 403


def test_image_thumbnail(client: TestClient, tmp_path: Path) -> None:
    directory = _project(client, tmp_path)
    Image.new("RGB", (2000, 1000), (200, 10, 10)).save(directory / "media" / "a.png")
    params = {"directory": str(directory), "path": "media/a.png", "height": 60}
    response = client.get("/api/projects/thumbnail", params=params)
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"
    thumb = directory / pm.THUMB_DIR
    picture = Image.open(next(thumb.iterdir()))
    assert picture.size == (144, 72)  # rounded up to a cached height, 2:1 kept


def test_video_thumbnail(client: TestClient, tmp_path: Path) -> None:
    directory = _project(client, tmp_path)
    _video(directory / "media" / "v.mp4")
    params = {"directory": str(directory), "path": "media/v.mp4", "kind": "video"}
    early = client.get("/api/projects/thumbnail", params={**params, "at_us": 0})
    late = client.get("/api/projects/thumbnail", params={**params, "at_us": 2_500_000})
    assert early.status_code == late.status_code == 200
    assert early.content != late.content
    assert len(list((directory / pm.THUMB_DIR).iterdir())) == 2


def test_image_proxies(tmp_path: Path) -> None:
    folder = tmp_path
    (folder / "project.storycut.json").write_text("{}")
    (folder / "media").mkdir()
    Image.new("RGB", (3000, 2000), "blue").save(folder / "media" / "big.jpg")
    Image.new("RGB", (800, 600), "red").save(folder / "media" / "small.png")
    Image.new("RGB", (800, 600), "green").save(folder / "media" / "scan.tif")
    params = pm.ProxyParams(
        directory=str(folder),
        assets=[
            pm.ProxyAsset(id="a", kind="image", path="media/big.jpg", width=3000, height=2000),
            pm.ProxyAsset(id="b", kind="image", path="media/small.png"),
            pm.ProxyAsset(id="c", kind="image", path="media/scan.tif"),
            pm.ProxyAsset(id="d", kind="image", path="media/missing.jpg"),
        ],
    )
    result = pm.make_proxies(folder, params, None, lambda *_: None, lambda: False)
    proxies = result["proxies"]
    assert proxies["b"] is None
    assert proxies["a"].startswith("proxies/big-") and proxies["a"].endswith(".jpg")
    assert Image.open(folder / proxies["a"]).size == (1280, 853)
    assert Image.open(folder / proxies["c"]).size == (800, 600)
    assert set(result["errors"]) == {"d"}
    # Made once: a second run keeps the file.
    mtime = (folder / proxies["a"]).stat().st_mtime_ns
    time.sleep(0.01)
    pm.make_proxies(folder, params, None, lambda *_: None, lambda: False)
    assert (folder / proxies["a"]).stat().st_mtime_ns == mtime


def test_video_proxy_command() -> None:
    cmd = pm.video_proxy_command(Path("ffmpeg"), Path("in.mp4"), Path("out.mp4"))
    assert cmd[cmd.index("-g") + 1] == "1"  # all-intra: instant seeking
    assert "libx264" in cmd and "-an" not in cmd


@pytest.mark.skipif(find_tool("ffmpeg", None) is None, reason="FFmpeg is not installed")
def test_video_proxy(tmp_path: Path) -> None:
    import av

    folder = tmp_path
    (folder / "project.storycut.json").write_text("{}")
    (folder / "media").mkdir()
    _video(folder / "media" / "clip.mp4", frames=20)
    params = pm.ProxyParams(
        directory=str(folder), assets=[pm.ProxyAsset(id="v", kind="video", path="media/clip.mp4")]
    )
    result = pm.make_proxies(folder, params, None, lambda *_: None, lambda: False)
    assert result["errors"] == {}
    with av.open(str(folder / result["proxies"]["v"])) as container:
        stream = container.streams.video[0]
        frames = list(container.decode(stream))
        assert stream.height == 240  # never upscaled to 540
        assert all(frame.key_frame for frame in frames)


def test_trim_command_cuts_exactly() -> None:
    cmd = pm.trim_command(Path("ffmpeg"), Path("in.mp4"), Path("out.mp4"), 1_500_000, 4_000_000)
    assert cmd[cmd.index("-ss") + 1] == "1.500" and cmd[cmd.index("-t") + 1] == "2.500"
    assert "copy" not in cmd  # re-encoded: a stream copy cuts only at keyframes
    assert pm.trim_name("media/film.mp4", 1_500_000, 4_000_000) == "media/film_cut_1500-4000.mp4"


@pytest.mark.skipif(find_tool("ffmpeg", None) is None, reason="FFmpeg is not installed")
def test_trim_video(tmp_path: Path) -> None:
    folder = tmp_path
    (folder / "project.storycut.json").write_text("{}")
    (folder / "media").mkdir()
    _video(folder / "media" / "clip.mp4", frames=30, fps=10)
    params = pm.TrimParams(
        directory=str(folder), path="media/clip.mp4", start_us=1_000_000, end_us=2_000_000
    )
    result = pm.trim_video(folder, params, None, lambda *_: None, lambda: False)
    assert result["path"] == "media/clip_cut_1000-2000.mp4" and result["kind"] == "video"
    assert 800_000 <= result["duration_us"] <= 1_200_000
    with pytest.raises(pm.MediaError):
        short = pm.TrimParams(
            directory=str(folder), path="media/clip.mp4", start_us=0, end_us=100_000
        )
        pm.trim_video(folder, short, None, lambda *_: None, lambda: False)
