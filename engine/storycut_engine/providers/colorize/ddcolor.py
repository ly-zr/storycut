"""DDColor on the CPU (ADR 0055): colors for a black-and-white photo.

The official model (Apache 2.0, piddnad/DDColor, ConvNeXt-L) comes as ONNX from Qualcomm AI
Hub's public release (a 206 MB zip at a pinned version, checked by SHA-256). It runs on the CPU
through ONNX Runtime and never takes video memory from the heavy models (CLAUDE.md,
principle 7): about 0.3 s a picture.

The model sees the picture's lightness as a 256x256 gray picture and answers the colors (a, b
of Lab) for it. The colors are scaled back to the picture's size and put together with its own
lightness, so every detail of the original stays as it was.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import shutil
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
from .lab import gray_of, lab_to_rgb, rgb_to_lab

log = logging.getLogger(__name__)

VERSION = "v0.68.0"
ARCHIVE_URL = (
    "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/"
    f"ddcolor/releases/{VERSION}/ddcolor-onnx-float.zip"
)
ARCHIVE_SHA256 = "06ab462799d8b572ce8888a45d8e7145383c28c493a61e3ef550fb266bd518f9"
ARCHIVE_BYTES = 206_230_633
# Files taken from the archive (by their names, wherever they lie in it) → size in bytes.
FILES: dict[str, int] = {
    "ddcolor.onnx": 2_485_680,
    "ddcolor.data": 225_295_744,
}
MODEL = "ddcolor.onnx"
# The model's fixed input side.
SIZE = 256

Progress = Callable[[float, str], None]


def model_input(lab: np.ndarray) -> np.ndarray:
    """1x3x256x256: the picture's lightness as a gray sRGB picture, 0..1."""
    gray = Image.fromarray((gray_of(lab) * 255.0).round().astype(np.uint8))
    small = gray.resize((SIZE, SIZE), Image.Resampling.BICUBIC)
    pixels = np.asarray(small, dtype=np.float32) / 255.0
    return np.ascontiguousarray(pixels.transpose(2, 0, 1)[None])


def resize_ab(ab: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """256x256x2 colors → HxWx2 at the picture's size (bilinear, as in DDColor)."""
    channels = [
        np.asarray(
            Image.fromarray(ab[..., i].astype(np.float32), mode="F").resize(
                size, Image.Resampling.BILINEAR
            )
        )
        for i in range(2)
    ]
    return np.stack(channels, axis=-1)


def colorize_array(rgb: np.ndarray, run: Callable[[np.ndarray], np.ndarray]) -> np.ndarray:
    """HxWx3 sRGB 0..1 → the same picture in color. `run`: 1x3x256x256 → 1x2x256x256."""
    lab = rgb_to_lab(rgb)
    ab = run(model_input(lab))[0].transpose(1, 2, 0)
    height, width = rgb.shape[:2]
    colors = resize_ab(ab, (width, height))
    return lab_to_rgb(np.concatenate([lab[..., :1], colors], axis=-1))


class DDColor:
    info = ProviderInfo(
        id="ddcolor",
        category="colorize",
        mode="local",
        name="DDColor",
        license="Apache-2.0",
        needs_key=False,
        key_url="https://github.com/piddnad/DDColor",
    )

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
        """Downloads the model (206 MB the first time), then loads it."""
        async with self._download_lock:
            if self.missing():
                archive = self._folder / "ddcolor.zip.part"
                try:
                    await self._fetch(archive, progress, check_cancelled)
                    await asyncio.to_thread(self._unpack, archive)
                finally:
                    archive.unlink(missing_ok=True)
                log.info("Colorization model downloaded to %s", self._folder)
        await asyncio.to_thread(self._load)

    async def _fetch(
        self,
        archive: Path,
        progress: Progress | None,
        check_cancelled: Callable[[], None] | None,
    ) -> None:
        """The zip to disk (it is too large to keep in memory), checked by SHA-256."""
        pid = self.info.id
        archive.parent.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        done = 0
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
                with archive.open("wb") as out:
                    async for chunk in response.aiter_bytes(1 << 20):
                        out.write(chunk)
                        digest.update(chunk)
                        done += len(chunk)
                        if done > ARCHIVE_BYTES:
                            raise ProviderError(pid, "bad_response", "the archive is too large")
                        if check_cancelled:
                            check_cancelled()
                        if progress:
                            progress(min(done / ARCHIVE_BYTES, 1.0), "DDColor")
        except httpx.HTTPError as exc:
            raise ProviderError(pid, "unavailable", type(exc).__name__) from exc
        if digest.hexdigest() != ARCHIVE_SHA256:
            raise ProviderError(pid, "bad_response", "the archive's checksum does not match")

    def _unpack(self, archive: Path) -> None:
        with zipfile.ZipFile(archive) as pack:
            members = {Path(i.filename).name: i for i in pack.infolist() if not i.is_dir()}
            for name, size in FILES.items():
                member = members.get(name)
                if member is None:
                    raise ProviderError(
                        self.info.id, "bad_response", f"{name} is not in the archive"
                    )
                if member.file_size != size:
                    raise ProviderError(self.info.id, "bad_response", f"{name}: unexpected size")
                part = self._folder / f"{name}.part"
                with pack.open(member) as source, part.open("wb") as out:
                    shutil.copyfileobj(source, out, 1 << 20)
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

    # -- colorize (blocking: call from a thread) -------------------------------------------
    def _run(self, gray: np.ndarray) -> np.ndarray:
        (answer,) = self._session.run(None, {"image": gray})
        return np.asarray(answer, dtype=np.float32)

    def colorize(self, image: Image.Image) -> Image.Image:
        """The picture in color, of the same size (RGB)."""
        assert self._session is not None, "call ensure() first"
        pixels = np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0
        out = colorize_array(pixels, self._run)
        return Image.fromarray((out * 255.0).round().astype(np.uint8))

    async def health(self) -> HealthStatus:
        await self.ensure()
        ramp = np.linspace(30, 220, 64, dtype=np.float32)[None, :].repeat(48, axis=0)
        picture = Image.fromarray(np.stack([ramp] * 3, axis=-1).astype(np.uint8))
        out = await asyncio.to_thread(self.colorize, picture)
        if out.size != picture.size:
            return HealthStatus(ok=False, message="DDColor answered the wrong size")
        return HealthStatus(ok=True, message="DDColor (CPU)")
