"""Real-ESRGAN General x4v3 on the CPU (ADR 0054): four times the pixels of an old photo.

The official weights (BSD-3, xinntao/Real-ESRGAN) come as ONNX from Qualcomm AI Hub's public
release (a 4.5 MB zip at a pinned version, checked by SHA-256). It is the small SRVGG network
made for real-world photos, so it runs on the CPU through ONNX Runtime and never takes video
memory from the heavy models (CLAUDE.md, principle 7): about 0.2 s a 128-pixel tile.

The model takes a fixed 128x128 tile, so a picture is cut into overlapping tiles and the
answers are blended with weights that fall off towards each tile's edge: no seams.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import threading
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from PIL import Image

from ..base import HealthStatus, ProviderError, ProviderInfo
from ..media import USER_AGENT

log = logging.getLogger(__name__)

VERSION = "v0.68.0"
ARCHIVE_URL = (
    "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/"
    f"real_esrgan_general_x4v3/releases/{VERSION}/real_esrgan_general_x4v3-onnx-float.zip"
)
ARCHIVE_SHA256 = "b9201fd659b77335fcd746bde63d30a989c86a6f479744127a7678df806682c5"
ARCHIVE_BYTES = 4_541_756
# Files taken from the archive (by their names, wherever they lie in it) → size in bytes.
FILES: dict[str, int] = {
    "real_esrgan_general_x4v3.onnx": 165_681,
    "real_esrgan_general_x4v3.data": 4_836_096,
}
MODEL = "real_esrgan_general_x4v3.onnx"
SCALE = 4
TILE = 128
# Tiles overlap by this much on each side; the blend hides their edges.
OVERLAP = 16

Progress = Callable[[float, str], None]
Stop = Callable[[], bool]


class UpscaleCancelledError(Exception):
    pass


def tile_starts(length: int, tile: int = TILE, overlap: int = OVERLAP) -> list[int]:
    """Where tiles start along one side so that they cover it, overlapping by 2 * overlap."""
    if length <= tile:
        return [0]
    step = tile - 2 * overlap
    starts = list(range(0, length - tile + 1, step))
    if starts[-1] + tile < length:
        starts.append(length - tile)
    return starts


def blend_weights(size: int, ramp: int) -> np.ndarray:
    """1 in the middle of a tile, falling to a small value at its edges (one side, `size`)."""
    x = np.arange(size, dtype=np.float32) + 0.5
    edge = np.minimum(x, size - x)
    return np.clip(edge / max(ramp, 1), 0.02, 1.0)


def upscale_array(
    pixels: np.ndarray,
    run: Callable[[np.ndarray], np.ndarray],
    report: Progress | None = None,
    stop: Stop | None = None,
) -> np.ndarray:
    """HxWx3 floats 0..1 → (4H)x(4W)x3, tile by tile.

    A picture smaller than a tile is padded by reflection first and cropped after.
    """
    height, width = pixels.shape[:2]
    pad_h, pad_w = max(0, TILE - height), max(0, TILE - width)
    if pad_h or pad_w:
        mode = "reflect" if min(height, width) > 1 else "edge"
        pixels = np.pad(pixels, ((0, pad_h), (0, pad_w), (0, 0)), mode=mode)
    h, w = pixels.shape[:2]
    ys, xs = tile_starts(h), tile_starts(w)
    out = np.zeros((h * SCALE, w * SCALE, 3), dtype=np.float32)
    total = np.zeros((h * SCALE, w * SCALE, 1), dtype=np.float32)
    side = blend_weights(TILE * SCALE, 2 * OVERLAP * SCALE)
    weight = (side[:, None] * side[None, :])[..., None]
    count, done = len(ys) * len(xs), 0
    for y in ys:
        for x in xs:
            if stop and stop():
                raise UpscaleCancelledError
            tile = np.ascontiguousarray(pixels[y : y + TILE, x : x + TILE].transpose(2, 0, 1)[None])
            answer = run(tile)[0].transpose(1, 2, 0)
            top, left = y * SCALE, x * SCALE
            out[top : top + TILE * SCALE, left : left + TILE * SCALE] += answer * weight
            total[top : top + TILE * SCALE, left : left + TILE * SCALE] += weight
            done += 1
            if report:
                report(done / count, f"{done}/{count}")
    out /= np.maximum(total, 1e-6)
    return np.clip(out[: height * SCALE, : width * SCALE], 0.0, 1.0)


class RealEsrgan:
    info = ProviderInfo(
        id="real_esrgan_general_x4v3",
        category="upscale",
        mode="local",
        name="Real-ESRGAN General x4v3",
        license="BSD-3-Clause",
        needs_key=False,
        key_url="https://github.com/xinntao/Real-ESRGAN",
    )
    scale = SCALE

    def __init__(self, http: httpx.AsyncClient, folder: Path) -> None:
        self._http = http
        self._folder = folder / VERSION
        self._download_lock = asyncio.Lock()
        self._load_lock = threading.Lock()
        self._session: Any = None

    # -- model files -----------------------------------------------------------------------
    def missing(self) -> list[str]:
        out = []
        for name, size in FILES.items():
            path = self._folder / name
            if not path.is_file() or path.stat().st_size != size:
                out.append(name)
        return out

    async def ensure(
        self, progress: Progress | None = None, check_cancelled: Callable[[], None] | None = None
    ) -> None:
        """Downloads the model (4.5 MB the first time), then loads it."""
        async with self._download_lock:
            if self.missing():
                data = await self._fetch(progress, check_cancelled)
                await asyncio.to_thread(self._unpack, data)
                log.info("Upscale model downloaded to %s", self._folder)
        await asyncio.to_thread(self._load)

    async def _fetch(
        self, progress: Progress | None, check_cancelled: Callable[[], None] | None
    ) -> bytes:
        pid = self.info.id
        buffer = io.BytesIO()
        try:
            async with self._http.stream(
                "GET",
                ARCHIVE_URL,
                headers={"User-Agent": USER_AGENT},
                timeout=120,
                follow_redirects=True,
            ) as response:
                if response.status_code != 200:
                    raise ProviderError(pid, "unavailable", f"HTTP {response.status_code}")
                async for chunk in response.aiter_bytes(1 << 16):
                    buffer.write(chunk)
                    if buffer.tell() > ARCHIVE_BYTES * 2:
                        raise ProviderError(pid, "bad_response", "the archive is too large")
                    if check_cancelled:
                        check_cancelled()
                    if progress:
                        progress(min(buffer.tell() / ARCHIVE_BYTES, 1.0), "Real-ESRGAN")
        except httpx.HTTPError as exc:
            raise ProviderError(pid, "unavailable", type(exc).__name__) from exc
        data = buffer.getvalue()
        if hashlib.sha256(data).hexdigest() != ARCHIVE_SHA256:
            raise ProviderError(pid, "bad_response", "the archive's checksum does not match")
        return data

    def _unpack(self, data: bytes) -> None:
        self._folder.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            members = {Path(n).name: n for n in archive.namelist() if not n.endswith("/")}
            for name, size in FILES.items():
                member = members.get(name)
                if member is None:
                    raise ProviderError(
                        self.info.id, "bad_response", f"{name} is not in the archive"
                    )
                body = archive.read(member)
                if len(body) != size:
                    raise ProviderError(self.info.id, "bad_response", f"{name}: unexpected size")
                part = self._folder / f"{name}.part"
                part.write_bytes(body)
                part.replace(self._folder / name)

    def _load(self) -> None:
        with self._load_lock:
            if self._session is not None:
                return
            import onnxruntime as ort

            options = ort.SessionOptions()
            # Leave cores to the job queue and the interface.
            options.intra_op_num_threads = 4
            # The weights lie next to the graph (.data); ONNX Runtime finds them by its path.
            self._session = ort.InferenceSession(
                str(self._folder / MODEL), options, providers=["CPUExecutionProvider"]
            )

    # -- upscale (blocking: call from a thread) --------------------------------------------
    def _run(self, tile: np.ndarray) -> np.ndarray:
        (answer,) = self._session.run(None, {"image": tile})
        return np.asarray(answer, dtype=np.float32)

    def upscale(
        self, image: Image.Image, report: Progress | None = None, stop: Stop | None = None
    ) -> Image.Image:
        """The picture four times larger on each side (RGB)."""
        assert self._session is not None, "call ensure() first"
        pixels = np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0
        out = upscale_array(pixels, self._run, report, stop)
        return Image.fromarray((out * 255.0).round().astype(np.uint8))

    async def health(self) -> HealthStatus:
        await self.ensure()
        ramp = np.linspace(30, 220, 64, dtype=np.float32)[None, :].repeat(48, axis=0)
        picture = Image.fromarray(np.stack([ramp] * 3, axis=-1).astype(np.uint8))
        out = await asyncio.to_thread(self.upscale, picture)
        if out.size != (64 * SCALE, 48 * SCALE):
            return HealthStatus(ok=False, message="Real-ESRGAN answered the wrong size")
        return HealthStatus(ok=True, message="Real-ESRGAN General x4v3 (CPU)")
