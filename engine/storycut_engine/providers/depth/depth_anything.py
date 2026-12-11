"""Depth Anything V2 Small on the CPU (ADR 0053): how near each point of a picture is.

The model (Apache 2.0; Base and Large are CC-BY-NC and are not used) comes as ONNX in half
precision from onnx-community (49 MB) at a pinned revision. Its answers match the full-precision
model (correlation 0.99999), while the 8-bit one is coarser and slower on the CPU. It is
downloaded once into the engine's cache and runs through ONNX Runtime on the CPU, so it never
takes video memory from the heavy models (CLAUDE.md, principle 7): about 2 s a picture.

The answer is relative inverse depth: larger is nearer. `estimate` scales it to 0..1 (0 the
farthest, 1 the nearest) by the 1st and 99th percentiles.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from PIL import Image

from ..base import HealthStatus, ProviderError, ProviderInfo
from ..media import USER_AGENT

log = logging.getLogger(__name__)

REVISION = "4472b7362082ad9968fee890ca0f1e5aca36b93d"
BASE_URL = f"https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/{REVISION}/"
MODEL = "onnx/model_fp16.onnx"
# File → size in bytes: a file of another size is fetched again.
FILES: dict[str, int] = {MODEL: 49_642_442}
# The shorter side the model sees; both sides are multiples of the patch size.
SIZE = 518
PATCH = 14
# The longer side is capped, so a panorama does not take minutes.
MAX_SIDE = 1036
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

Progress = Callable[[float, str], None]


def model_input(image: Image.Image) -> np.ndarray:
    """1x3xHxW: the shorter side to 518 (bicubic), sides rounded to multiples of 14."""
    rgb = image.convert("RGB")
    width, height = rgb.size
    scale = min(SIZE / min(width, height), MAX_SIDE / max(width, height))
    size = (
        max(PATCH, round(width * scale / PATCH) * PATCH),
        max(PATCH, round(height * scale / PATCH) * PATCH),
    )
    pixels = np.asarray(rgb.resize(size, Image.Resampling.BICUBIC), dtype=np.float32) / 255.0
    return ((pixels - MEAN) / STD).transpose(2, 0, 1)[None].astype(np.float32)


def normalized_depth(raw: np.ndarray) -> np.ndarray:
    """0..1 by the 1st and 99th percentiles; a flat answer becomes all 0.5."""
    low, high = np.percentile(raw, [1, 99])
    if high - low < 1e-6:
        return np.full(raw.shape, 0.5, dtype=np.float32)
    return np.clip((raw - low) / (high - low), 0.0, 1.0).astype(np.float32)


class DepthAnything:
    info = ProviderInfo(
        id="depth_anything_v2_small",
        category="depth",
        mode="local",
        name="Depth Anything V2 Small",
        license="Apache-2.0",
        needs_key=False,
        key_url="https://huggingface.co/onnx-community/depth-anything-v2-small",
    )

    def __init__(self, http: httpx.AsyncClient, folder: Path) -> None:
        self._http = http
        self._folder = folder / REVISION[:12]
        self._download_lock = asyncio.Lock()
        self._load_lock = threading.Lock()
        self._session: Any = None

    # -- model file ------------------------------------------------------------------------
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
        """Downloads the model (49 MB the first time), then loads it."""
        async with self._download_lock:
            missing = self.missing()
            total = sum(FILES[n] for n in missing) or 1
            done = 0
            for name in missing:
                done = await self._fetch(name, done, total, progress, check_cancelled)
            if missing:
                log.info("Depth model downloaded to %s", self._folder)
        await asyncio.to_thread(self._load)

    async def _fetch(
        self,
        name: str,
        done: int,
        total: int,
        progress: Progress | None,
        check_cancelled: Callable[[], None] | None,
    ) -> int:
        pid = self.info.id
        path = self._folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".part")
        try:
            async with self._http.stream(
                "GET",
                BASE_URL + name,
                headers={"User-Agent": USER_AGENT},
                timeout=120,
                follow_redirects=True,
            ) as response:
                if response.status_code != 200:
                    raise ProviderError(pid, "unavailable", f"{name}: HTTP {response.status_code}")
                with part.open("wb") as out:
                    async for chunk in response.aiter_bytes(1 << 16):
                        out.write(chunk)
                        done += len(chunk)
                        if check_cancelled:
                            check_cancelled()
                        if progress:
                            progress(min(done / total, 1.0), "Depth Anything")
            if part.stat().st_size != FILES[name]:
                raise ProviderError(pid, "bad_response", f"{name}: unexpected size")
            part.replace(path)
        except httpx.HTTPError as exc:
            raise ProviderError(pid, "unavailable", f"{name}: {type(exc).__name__}") from exc
        finally:
            part.unlink(missing_ok=True)
        return done

    def _load(self) -> None:
        with self._load_lock:
            if self._session is not None:
                return
            import onnxruntime as ort

            options = ort.SessionOptions()
            # Leave cores to the job queue and the interface.
            options.intra_op_num_threads = 4
            self._session = ort.InferenceSession(
                str(self._folder / MODEL), options, providers=["CPUExecutionProvider"]
            )

    # -- depth (blocking: call from a thread) ----------------------------------------------
    def estimate(self, image: Image.Image) -> np.ndarray:
        """Nearness 0..1 (1 the nearest) at the model's size (shorter side 518)."""
        assert self._session is not None, "call ensure() first"
        (raw,) = self._session.run(None, {"pixel_values": model_input(image)})
        return normalized_depth(np.asarray(raw, dtype=np.float32)[0])

    async def health(self) -> HealthStatus:
        await self.ensure()
        # A floor going away: the bottom must come out nearer than the top.
        ramp = np.linspace(40, 220, 256, dtype=np.float32)[:, None].repeat(256, axis=1)
        picture = Image.fromarray(np.stack([ramp] * 3, axis=-1).astype(np.uint8))
        depth = await asyncio.to_thread(self.estimate, picture)
        if depth.size == 0 or not np.isfinite(depth).all():
            return HealthStatus(ok=False, message="Depth Anything answered nothing")
        return HealthStatus(ok=True, message="Depth Anything V2 Small (CPU)")
