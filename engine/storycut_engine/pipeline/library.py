"""The editor's media library: the user's own files (ADR 0015).

`media.import` copies pictures, videos and sounds into <project>/media/ and reads their size
and length. The job returns results; the interface adds the assets to the project, with
origin "user" (the license is the user's responsibility, see docs/media-sources.md).

Files are copied, not linked: the project folder must hold everything the render needs.
The same file imported again (same name, size and content hash) is reused, not copied twice.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
from pathlib import Path
from typing import Any, Literal

from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from .media import MEDIA_DIR
from .voice import project_folder

log = logging.getLogger(__name__)

ImportKind = Literal["image", "video", "audio"]

KIND_OF_EXTENSION: dict[str, ImportKind] = {
    **dict.fromkeys((".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff"), "image"),
    **dict.fromkeys((".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi"), "video"),
    **dict.fromkeys((".mp3", ".wav", ".ogg", ".oga", ".opus", ".flac", ".m4a", ".aac"), "audio"),
}
MAX_BYTES: dict[ImportKind, int] = {
    "image": 200 * 1024 * 1024,
    "video": 8 * 1024 * 1024 * 1024,
    "audio": 2 * 1024 * 1024 * 1024,
}
MAX_FILES = 200
# Imported files get this prefix, so they never clash with downloaded candidates.
PREFIX = "own_"
HASH_SPAN = 1024 * 1024
COPY_CHUNK = 8 * 1024 * 1024


class ImportFailed(Exception):
    """A file cannot be imported (the message is shown to the user)."""


def kind_of(path: Path) -> ImportKind | None:
    return KIND_OF_EXTENSION.get(path.suffix.lower())


_UNSAFE = re.compile(r"[^A-Za-z0-9_-]+")


def safe_stem(name: str) -> str:
    """A file stem that is safe everywhere: Latin letters, digits, - and _."""
    return _UNSAFE.sub("_", Path(name).stem).strip("_")[:60] or "file"


def quick_hash(path: Path) -> str:
    """Hash of the size, the first and the last megabyte: enough to recognise a re-import."""
    size = path.stat().st_size
    digest = hashlib.sha256(str(size).encode())
    with path.open("rb") as file:
        digest.update(file.read(HASH_SPAN))
        if size > HASH_SPAN:
            file.seek(max(HASH_SPAN, size - HASH_SPAN))
            digest.update(file.read(HASH_SPAN))
    return digest.hexdigest()


def target_name(source: Path, folder: Path) -> tuple[str, bool]:
    """The file name in media/ and whether that file already holds the same content."""
    stem = PREFIX + safe_stem(source.name)
    ext = source.suffix.lower()
    source_hash: str | None = None
    index = 1
    while True:
        name = f"{stem}{ext}" if index == 1 else f"{stem}-{index}{ext}"
        existing = folder / name
        if not existing.exists():
            return name, False
        if existing.is_file() and existing.stat().st_size == source.stat().st_size:
            source_hash = source_hash or quick_hash(source)
            if quick_hash(existing) == source_hash:
                return name, True
        index += 1


def probe(path: Path, kind: ImportKind) -> dict[str, int | None]:
    """Size of a picture (EXIF rotation applied) or video; length of a video or sound."""
    if kind == "image":
        try:
            with Image.open(path) as opened:
                width, height = ImageOps.exif_transpose(opened).size
        except (UnidentifiedImageError, OSError) as exc:
            raise ImportFailed(f"not a readable picture: {exc}") from exc
        return {"width": width, "height": height, "duration_us": None}
    try:
        import av  # faster-whisper's dependency, bundled with the engine
    except ImportError as exc:  # pragma: no cover - only when the bundle is broken
        raise ImportFailed(f"PyAV is not available: {exc}") from exc
    try:
        with av.open(str(path)) as container:
            width = height = None
            if kind == "video":
                if not container.streams.video:
                    raise ImportFailed("the file has no video")
                stream = container.streams.video[0]
                width, height = stream.codec_context.width, stream.codec_context.height
                if not width or not height:
                    raise ImportFailed("the video has no picture size")
            elif not container.streams.audio:
                raise ImportFailed("the file has no sound")
            duration_us = _duration_us(container, kind)
    except av.error.FFmpegError as exc:
        raise ImportFailed(f"cannot read the file: {exc}") from exc
    if not duration_us or duration_us <= 0:
        raise ImportFailed("cannot tell the length of the file")
    return {"width": width, "height": height, "duration_us": duration_us}


def _duration_us(container: Any, kind: ImportKind) -> int | None:
    streams = container.streams.video if kind == "video" else container.streams.audio
    stream = streams[0]
    if stream.duration is not None and stream.time_base:
        return round(float(stream.duration * stream.time_base) * 1e6)
    if container.duration is not None:  # in AV_TIME_BASE units (microseconds)
        return int(container.duration)
    return None


def import_file(folder: Path, source: Path, stop: Any = None) -> dict[str, Any]:
    """Copies one file into media/ (once) and returns its asset fields."""
    if not source.is_file():
        raise ImportFailed("no such file")
    kind = kind_of(source)
    if kind is None:
        raise ImportFailed(f"unsupported file type: {source.suffix or 'none'}")
    size = source.stat().st_size
    if size == 0:
        raise ImportFailed("the file is empty")
    if size > MAX_BYTES[kind]:
        raise ImportFailed(f"the file is over {MAX_BYTES[kind] >> 20} MB")
    info = probe(source, kind)
    out = folder / MEDIA_DIR
    out.mkdir(parents=True, exist_ok=True)
    resolved = source.resolve()
    if resolved.parent == out.resolve():
        # Already in the project's media folder: use it as it is.
        name = resolved.name
    else:
        name, same = target_name(source, out)
        if not same:
            _copy(source, out / name, stop)
    return {"name": source.name, "path": f"{MEDIA_DIR}/{name}", "kind": kind, **info}


def _copy(source: Path, target: Path, stop: Any) -> None:
    part = target.with_name(f".{target.name}.part")
    try:
        with source.open("rb") as src, part.open("wb") as dst:
            while chunk := src.read(COPY_CHUNK):
                if stop is not None:
                    stop()
                dst.write(chunk)
        shutil.copystat(source, part)
        os.replace(part, target)
    except BaseException:
        part.unlink(missing_ok=True)
        raise


def save_pasted(folder: Path, name: str, data: bytes) -> Path:
    """Writes a picture the interface sent as bytes (pasted or dropped without a path, ADR 0045)
    into media/ and returns the file. The same bytes again give the same file."""
    ext = Path(name).suffix.lower()
    if KIND_OF_EXTENSION.get(ext) != "image":
        raise ImportFailed(f"unsupported file type: {ext or 'none'}")
    if not data:
        raise ImportFailed("the file is empty")
    if len(data) > MAX_BYTES["image"]:
        raise ImportFailed(f"the file is over {MAX_BYTES['image'] >> 20} MB")
    digest = hashlib.sha256(data).hexdigest()[:16]
    out = folder / MEDIA_DIR
    out.mkdir(parents=True, exist_ok=True)
    target = out / f"{PREFIX}{safe_stem(name)[:40]}_{digest}{ext}"
    if not target.is_file():
        part = target.with_name(f".{target.name}.part")
        part.write_bytes(data)
        os.replace(part, target)
    return target


class ImportParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    files: list[str] = Field(min_length=1, max_length=MAX_FILES)


def make_handlers() -> dict[str, Any]:
    async def import_media(ctx: JobContext) -> dict[str, Any]:
        import asyncio

        params = ImportParams(**ctx.params)
        folder = project_folder(params.directory)
        done: list[dict[str, Any]] = list((ctx.checkpoint or {}).get("done", []))
        total = len(params.files)
        for index, raw in enumerate(params.files):
            if index < len(done):
                continue
            source = Path(raw).expanduser()
            ctx.progress(index / total, source.name)
            try:
                item = await asyncio.to_thread(import_file, folder, source, ctx.check_cancelled)
            except ImportFailed as exc:
                item = {"name": source.name, "error": str(exc)}
            except OSError as exc:
                item = {
                    "name": source.name,
                    "error": f"{type(exc).__name__}: {exc.strerror or exc}",
                }
            ctx.check_cancelled()
            done.append(item)
            ctx.save_checkpoint({"done": done})
        ctx.progress(1.0, f"{total} file(s)")
        return {"items": done}

    return {"media.import": import_media}


def register_library(queue: JobQueue) -> None:
    # Disk work: the CPU pool.
    for kind, handler in make_handlers().items():
        queue.register(kind, handler, JobPool.CPU)
