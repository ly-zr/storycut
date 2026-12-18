"""The sound of the whole video: every audio clip mixed in one pass, then loudness-normalised.

The mix is built for the whole timeline at once (no clicks at the joints of video parts,
docs/export.md): clips are decoded by FFmpeg, mixed block by block with numpy and written to
a FLAC file. The same FFmpeg process measures its loudness (`ebur128`, ADR 0099), and the
encoding raises it to -14 LUFS with one gain and a limiter that keeps peaks under -1 dBFS.
"""

from __future__ import annotations

import functools
import math
import re
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..proc import NO_WINDOW
from ..project.schema import Project
from . import ducking, envelope
from . import sounds as graphic_sounds
from .compositor import RenderError, asset_path

RATE = 48_000
CHANNELS = 2
BLOCK = RATE * 10
# The mix is written at -6 dB so that summed clips do not clip before normalisation.
HEADROOM = 0.5
TARGET_LUFS = -14.0
TARGET_TP = -1.0
AUDIO_TRACKS = ("voice", "music", "sfx")
# Stems of the export (ADR 0067): each audio clip goes to the stem of its track; the sound of
# video clips and of graphics counts as effects.
STEMS = ("voice", "music", "effects")
CACHE_SCRIPT = "cache/render/audio_filters.txt"


@dataclass(frozen=True)
class AudioItem:
    path: Path
    start_us: int
    in_us: int
    out_us: int
    speed: float
    gain: float
    fade_in_us: int
    fade_out_us: int
    # Lowest gain under the voice (ADR 0032); 1 — the clip does not duck.
    duck: float = 1.0
    # Corners of the volume envelope (µs from the clip's start, linear gain; ADR 0034).
    envelope: tuple[tuple[float, float], ...] = ()
    # The stem the clip belongs to (STEMS); not part of the key: the mix does not depend on it.
    stem: str = "effects"

    @property
    def length_us(self) -> int:
        return round((self.out_us - self.in_us) / self.speed)

    @property
    def length_samples(self) -> int:
        return max(1, round(self.length_us * RATE / 1e6))

    @property
    def start_samples(self) -> int:
        return round(self.start_us * RATE / 1e6)

    def key(self) -> dict[str, object]:
        stat = self.path.stat()
        return {
            "path": str(self.path),
            "size": stat.st_size,
            "mtime": stat.st_mtime_ns,
            "at": [self.start_us, self.in_us, self.out_us, self.speed],
            "gain": round(self.gain, 6),
            "fades": [self.fade_in_us, self.fade_out_us],
            "duck": round(self.duck, 6),
            "envelope": [[round(a, 3), round(g, 6)] for a, g in self.envelope],
        }


def _db(value: float) -> float:
    return float(10 ** (value / 20))


def audio_items(
    project: Project, folder: Path, sounds: dict[str, str] | None = None
) -> list[AudioItem]:
    """Audio clips of the voice, music and effects tracks, and clips with their own sound.

    `sounds` maps the sound clips of graphics to the keys of the files the interface wrote
    (ADR 0030); one without a key is silent (its graphic is gone), as in the preview.
    """
    items: list[AudioItem] = []
    graphics_track = next(
        (
            t
            for t in project.timeline.tracks
            if t.kind == "graphics" and t.params.get("atmosphere") is not True
        ),
        None,
    )
    sounds_on, sound_db = graphic_sounds.settings(graphics_track.params if graphics_track else {})
    solo = any(t.solo for t in project.timeline.tracks)
    for track in project.timeline.tracks:
        if ducking.silenced(track, solo):
            continue
        duck_floor = ducking.floor(track)
        for clip in track.clips:
            if clip.template_id == graphic_sounds.SOUND_TEMPLATE:
                key = (sounds or {}).get(clip.id)
                if track.kind != "sfx" or not sounds_on or key is None:
                    continue
                path = graphic_sounds.sound_file(folder, key)
                if not path.is_file():
                    raise RenderError("A sound of the graphics was not prepared; export again")
                audio = clip.audio
                items.append(
                    AudioItem(
                        path=path,
                        start_us=clip.start_us,
                        in_us=clip.in_us,
                        out_us=clip.out_us,
                        speed=clip.speed,
                        gain=_db((audio.volume_db if audio else 0.0) + track.volume_db + sound_db),
                        fade_in_us=audio.fade_in_us if audio else 0,
                        fade_out_us=audio.fade_out_us if audio else 0,
                        stem="effects",
                    )
                )
                continue
            if clip.asset_id is None:
                continue
            asset = project.assets.get(clip.asset_id)
            if asset is None or asset.kind == "image":
                continue
            if track.kind not in AUDIO_TRACKS and clip.audio is None:
                continue  # video clips are silent unless the clip says otherwise
            audio = clip.audio
            volume = (audio.volume_db if audio else 0.0) + track.volume_db
            items.append(
                AudioItem(
                    path=asset_path(folder, asset),
                    start_us=clip.start_us,
                    in_us=clip.in_us,
                    out_us=clip.out_us,
                    speed=clip.speed,
                    gain=_db(volume),
                    fade_in_us=audio.fade_in_us if audio else 0,
                    fade_out_us=audio.fade_out_us if audio else 0,
                    duck=duck_floor if audio is not None and audio.ducking else 1.0,
                    envelope=envelope.corners(audio.envelope, clip.in_us, clip.speed)
                    if audio is not None
                    else (),
                    stem=_stem_of(track.kind),
                )
            )
    items.sort(key=lambda item: item.start_us)
    return items


def _stem_of(track_kind: str) -> str:
    return track_kind if track_kind in ("voice", "music") else "effects"


def _atempo(speed: float) -> list[str]:
    """atempo accepts 0.5..2 per instance; chain them for other speeds."""
    filters: list[str] = []
    while speed > 2:
        filters.append("atempo=2")
        speed /= 2
    while speed < 0.5:
        filters.append("atempo=0.5")
        speed /= 0.5
    if abs(speed - 1) > 1e-6:
        filters.append(f"atempo={speed:.6f}")
    return filters


# Starting a process can take seconds on Windows (antivirus checks of ffmpeg.exe), so clips
# are decoded in batches: one FFmpeg process reads up to this many seconds of clips.
BATCH_SECONDS = 120
BATCH_CLIPS = 200


@functools.cache
def script_option(ffmpeg: Path) -> str:
    """FFmpeg 7 reads option values from files with "-/option"; older ones have *_script."""
    try:
        first = subprocess.run(
            [str(ffmpeg), "-hide_banner", "-version"],
            capture_output=True,
            text=True,
            timeout=60,
            creationflags=NO_WINDOW,
        ).stdout.partition("\n")[0]
    except (OSError, subprocess.SubprocessError):
        first = ""
    found = re.match(r"ffmpeg version n?(\d+)\.", first)
    if found and int(found.group(1)) < 7:
        return "-filter_complex_script"
    return "-/filter_complex"


def _escape_value(text: str) -> str:
    """Escapes a filter option value, then the filtergraph text around it (FFmpeg docs)."""
    value = re.sub(r"([\\':])", r"\\\1", text)
    return re.sub(r"([\\'\[\],;])", r"\\\1", value)


def _clip_filter(folder: Path, item: AudioItem, label: str) -> str:
    length = item.length_samples
    source = item.path.relative_to(folder).as_posix()
    chain = [
        f"amovie=filename={_escape_value(source)}",
        f"atrim=start={item.in_us / 1e6:.6f}:end={item.out_us / 1e6:.6f}",
        "asetpts=PTS-STARTPTS",
        *_atempo(item.speed),
        f"aresample={RATE}",
        f"aformat=sample_fmts=flt:channel_layouts={'stereo' if CHANNELS == 2 else 'mono'}",
        f"apad=whole_len={length}",
        f"atrim=end_sample={length}",
    ]
    return ",".join(chain) + f"[{label}]"


def _shape(item: AudioItem, samples: np.ndarray) -> np.ndarray:
    """Gain and fades of a clip."""
    samples *= item.gain
    length = len(samples)
    for fade_us, at_start in ((item.fade_in_us, True), (item.fade_out_us, False)):
        n = min(length, round(fade_us * RATE / 1e6))
        if n > 0:
            ramp = np.linspace(0, 1, n, endpoint=False, dtype=np.float32)
            if at_start:
                samples[:n] *= ramp[:, None]
            else:
                samples[length - n :] *= ramp[::-1, None]
    gain = envelope.curve(item.envelope, length, RATE)
    if gain is not None:
        samples *= gain[:, None]
    return samples


def decode_batch(ffmpeg: Path, folder: Path, items: list[AudioItem]) -> list[np.ndarray]:
    """The clips' samples on the timeline (float32 stereo, 48 kHz), with gain and fades.

    One FFmpeg process decodes the whole batch: every clip is trimmed and padded to its exact
    length, the clips are joined one after another and split again here.
    """
    if not items:
        return []
    lines = [_clip_filter(folder, item, f"a{i}") for i, item in enumerate(items)]
    inputs = "".join(f"[a{i}]" for i in range(len(items)))
    lines.append(f"{inputs}concat=n={len(items)}:v=0:a=1[out]")
    script = folder / CACHE_SCRIPT
    script.parent.mkdir(parents=True, exist_ok=True)
    script.write_text(";\n".join(lines) + "\n", encoding="utf-8")
    cmd = [str(ffmpeg), "-v", "error", "-nostdin", script_option(ffmpeg), str(script)]
    cmd += ["-map", "[out]", "-f", "f32le", "-"]
    try:
        result = subprocess.run(
            cmd, cwd=folder, capture_output=True, timeout=3600, creationflags=NO_WINDOW
        )
    finally:
        script.unlink(missing_ok=True)
    if result.returncode != 0:
        error = result.stderr.decode("utf-8", "replace").strip()[-400:]
        names = ", ".join(item.path.name for item in items[:3])
        raise RenderError(f"cannot decode audio ({names}...): {error}")
    data = np.frombuffer(result.stdout, dtype=np.float32).reshape(-1, CHANNELS)
    out: list[np.ndarray] = []
    at = 0
    for item in items:
        length = item.length_samples
        piece = data[at : at + length].copy()
        if len(piece) < length:  # should not happen: apad makes every clip full length
            piece = np.concatenate([piece, np.zeros((length - len(piece), CHANNELS), np.float32)])
        out.append(_shape(item, piece))
        at += length
    return out


def batches(items: list[AudioItem]) -> list[list[AudioItem]]:
    groups: list[list[AudioItem]] = []
    seconds = 0.0
    for item in items:
        length = item.length_us / 1e6
        if not groups or seconds + length > BATCH_SECONDS or len(groups[-1]) >= BATCH_CLIPS:
            groups.append([])
            seconds = 0.0
        groups[-1].append(item)
        seconds += length
    return groups


def mix(
    ffmpeg: Path,
    folder: Path,
    items: list[AudioItem],
    duration_us: int,
    out: Path,
    progress: Callable[[float], None],
    stop: Callable[[], bool],
    duck: list[tuple[float, float]] | None = None,
) -> dict[str, str] | None:
    """Mixes the items into a 24-bit FLAC file `duration_us` long; returns its loudness.

    `duck` is the ducking curve of the timeline (`ducking.points`): clips that duck are
    multiplied by it. The loudness is measured on the way (`ebur128` at 48 kHz, no extra pass
    over the file, ADR 0099): `{"input_i": LUFS, "input_tp": sample peak in dBFS}`, None when
    the mix is silent.
    """
    total = math.ceil(duration_us * RATE / 1e6)
    # Info level for the ebur128 summary; frames are not logged, so stderr stays small.
    cmd = [str(ffmpeg), "-hide_banner", "-nostats", "-v", "info", "-y", "-f", "f32le"]
    cmd += ["-ar", str(RATE), "-ac", str(CHANNELS), "-i", "-"]
    cmd += ["-af", "ebur128=peak=sample:framelog=quiet"]
    cmd += ["-c:a", "flac", "-sample_fmt", "s32", str(out)]
    proc = subprocess.Popen(
        cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=NO_WINDOW
    )
    assert proc.stdin is not None
    active: list[tuple[int, np.ndarray]] = []  # (start sample, samples)
    upcoming = batches(items)
    try:
        for b0 in range(0, total, BLOCK):
            if stop():
                raise RenderError("stopped")
            b1 = min(total, b0 + BLOCK)
            while upcoming and upcoming[0][0].start_samples < b1:
                group = upcoming.pop(0)
                decoded = decode_batch(ffmpeg, folder, group)
                for item, samples in zip(group, decoded, strict=True):
                    gain = ducking.curve(
                        duck or [], item.duck, item.start_samples, len(samples), RATE
                    )
                    if gain is not None:
                        samples *= gain[:, None]
                    active.append((item.start_samples, samples))
            block = np.zeros((b1 - b0, CHANNELS), np.float32)
            for start, samples in active:
                lo, hi = max(b0, start), min(b1, start + len(samples))
                if lo < hi:
                    block[lo - b0 : hi - b0] += samples[lo - start : hi - start]
            active = [(s, a) for s, a in active if s + len(a) > b1]
            block *= HEADROOM
            proc.stdin.write(block.tobytes())
            progress(b1 / total)
        proc.stdin.close()
        log = (proc.stderr.read() if proc.stderr else b"").decode("utf-8", "replace")
        if proc.wait() != 0:
            raise RenderError(f"audio mix failed: {log.strip()[-300:]}")
        return parse_loudness(log)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def parse_loudness(log: str) -> dict[str, str] | None:
    """The summary of FFmpeg's ebur128 filter: integrated loudness and sample peak."""
    level = re.findall(r"^\s*I:\s*(-?[\d.]+|-inf|nan)\s*LUFS", log, re.MULTILINE)
    peak = re.findall(r"^\s*Peak:\s*(-?[\d.]+|-inf|nan)\s*dBFS", log, re.MULTILINE)
    if not level:
        raise RenderError(f"loudness measurement failed: {log.strip()[-300:]}")
    try:
        value = float(level[-1])
    except ValueError:
        return None
    if not math.isfinite(value) or value <= -70:
        return None
    return {"input_i": level[-1], "input_tp": peak[-1] if peak else "-inf"}


def loudness_filter(measured: dict[str, str] | None) -> str:
    """The gain to the target loudness and a limiter for the peaks it would push over -1 dBFS.

    Replaces the two-pass loudnorm (ADR 0099): the same level, without resampling to 192 kHz
    and with no dynamic compression of quiet passages.
    """
    if measured is None:
        return f"volume={1 / HEADROOM}"
    gain_db = TARGET_LUFS - float(measured["input_i"])
    limit = 10 ** (TARGET_TP / 20)
    return f"volume={gain_db:.3f}dB,alimiter=limit={limit:.4f}:level=false:latency=true"


def encode_aac(
    ffmpeg: Path,
    source: Path,
    out: Path,
    kbps: int,
    measured: dict[str, str] | None,
    pcm: bool = False,
    mp3: bool = False,
) -> None:
    """The second pass: normalised loudness at 48 kHz.

    AAC by default, 24-bit PCM with `pcm`, MP3 with `mp3`.
    """
    cmd = [str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-y", "-i", str(source)]
    if pcm:
        codec = ["-c:a", "pcm_s24le"]
    elif mp3:
        codec = ["-c:a", "libmp3lame", "-b:a", f"{kbps}k"]
    else:
        codec = ["-c:a", "aac", "-b:a", f"{kbps}k"]
    cmd += ["-af", f"{loudness_filter(measured)},aresample={RATE}", *codec, str(out)]
    result = subprocess.run(
        cmd, capture_output=True, text=True, timeout=3600, creationflags=NO_WINDOW
    )
    if result.returncode != 0:
        out.unlink(missing_ok=True)
        raise RenderError(f"audio encoding failed: {result.stderr.strip()[-300:]}")


def stem_gain(measured: dict[str, str] | None) -> float:
    """The gain that brings the mix (written at HEADROOM) to the target loudness, as one number.

    The stems are multiplied by it, so that together they sound like the video's own mix. It is
    the gain of loudnorm's linear mode, lowered when the peak would go over the true-peak
    target; loudnorm then limits the peaks of the video's mix itself, the stems keep them (they
    are 32-bit float and cannot clip).
    """
    if measured is None:
        return 1 / HEADROOM
    try:
        level, peak = float(measured["input_i"]), float(measured["input_tp"])
    except (KeyError, ValueError):
        return 1 / HEADROOM
    gain_db = TARGET_LUFS - level
    if math.isfinite(peak):
        gain_db = min(gain_db, TARGET_TP - peak)
    return _db(gain_db)


def write_stem(ffmpeg: Path, source: Path, out: Path, gain: float) -> None:
    """A mixed stem (FLAC at HEADROOM) as a 32-bit float WAV file with the mix's gain."""
    tmp = out.with_name(out.stem + ".tmp.wav")
    cmd = [str(ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-y", "-i", str(source)]
    cmd += ["-af", f"volume={gain:.6f}", "-c:a", "pcm_f32le", str(tmp)]
    result = subprocess.run(
        cmd, capture_output=True, text=True, timeout=3600, creationflags=NO_WINDOW
    )
    if result.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise RenderError(f"writing the {out.stem} stem failed: {result.stderr.strip()[-300:]}")
    try:
        tmp.replace(out)
    except PermissionError as exc:
        tmp.unlink(missing_ok=True)
        raise RenderError(
            f"{out.name} is open in another program: close it and export again"
        ) from exc
