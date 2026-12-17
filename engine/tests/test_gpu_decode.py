"""Video decoding and scaling on the GPU (ADR 0121)."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from storycut_engine.project.schema import Clip
from storycut_engine.render import gpu
from storycut_engine.render.compositor import VideoReader
from storycut_engine.render.preview_media import video_proxy_command


def test_scale_filter_keeps_frames_on_gpu_until_download() -> None:
    f = gpu.scale_filter(640, 360)
    assert f.startswith("scale_cuda=640:360:interp_algo=bicubic")
    assert f.endswith("hwdownload,format=nv12")
    assert gpu.decode_args() == ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]


def test_probe_reports_why_and_can_be_switched_off(monkeypatch: pytest.MonkeyPatch) -> None:
    gpu.gpu_decode_problem.cache_clear()

    def failing(cmd: list[str], **_kw: object) -> subprocess.CompletedProcess[str]:
        assert "scale_cuda" in " ".join(cmd)
        return subprocess.CompletedProcess(
            cmd, 1, "", "[AVHWDeviceContext] Cannot load nvcuda.dll\nmore"
        )

    monkeypatch.setattr(gpu.subprocess, "run", failing)
    assert gpu.gpu_decode_problem(Path("ffmpeg-a")) == "Cannot load nvcuda.dll more"
    assert not gpu.gpu_decode(Path("ffmpeg-a"))

    monkeypatch.setattr(
        gpu.subprocess, "run", lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 0, "", "")
    )
    assert gpu.gpu_decode(Path("ffmpeg-b"))

    monkeypatch.setenv(gpu.ENV_SWITCH, "0")
    assert gpu.gpu_decode_problem(Path("ffmpeg-c")) == f"turned off by {gpu.ENV_SWITCH}"
    gpu.gpu_decode_problem.cache_clear()


def _reader(ffmpeg: Path, gpu_on: bool) -> VideoReader:
    clip = Clip(asset_id="v", start_us=0, out_us=2_000_000)
    return VideoReader(ffmpeg, Path("in.mp4"), clip, 0, 30, (4, 2), gpu=gpu_on)


def test_gpu_command_decodes_and_scales_on_cuda(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(VideoReader, "_start", lambda self, g: None)
    reader = _reader(tmp_path / "ffmpeg", True)
    cmd = reader.command(True)
    assert cmd.index("-hwaccel") < cmd.index("-i")
    vf = cmd[cmd.index("-vf") + 1]
    assert "scale_cuda=4:2" in vf and vf.endswith("format=rgb24")
    cpu = reader.command(False)
    assert "-hwaccel" not in cpu and "scale=4:2:flags=bicubic" in cpu[cpu.index("-vf") + 1]


def _fake_ffmpeg(tmp_path: Path) -> Path:
    """A stand-in FFmpeg: with -hwaccel it gives nothing, without it two frames of 4x2 RGB."""
    script = tmp_path / "fake_ffmpeg.py"
    script.write_text(
        "import sys\n"
        "if '-hwaccel' in sys.argv: sys.exit(1)\n"
        "sys.stdout.buffer.write(bytes(range(24)) * 2)\n",
        encoding="utf-8",
    )
    return script


def test_reader_falls_back_to_cpu_when_gpu_gives_no_frame(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    script = _fake_ffmpeg(tmp_path)
    original = VideoReader.command

    def command(self: VideoReader, g: bool) -> list[str]:
        return [sys.executable, str(script), *original(self, g)[1:]]

    monkeypatch.setattr(VideoReader, "command", command)
    reader = _reader(Path("ffmpeg"), True)
    try:
        assert reader.frame_at(0) == bytes(range(24))
        assert reader.gpu is False
    finally:
        reader.close()


def test_proxy_decodes_on_gpu_when_it_works() -> None:
    cmd = video_proxy_command(Path("ffmpeg"), Path("a.mp4"), Path("b.mp4"), gpu=True)
    assert cmd[cmd.index("-hwaccel") + 1] == "cuda"
    assert cmd.index("-hwaccel") < cmd.index("-i")
    assert "-hwaccel" not in video_proxy_command(Path("ffmpeg"), Path("a.mp4"), Path("b.mp4"))
