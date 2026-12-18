"""CLIP ViT-B/32 on the CPU (ADR 0050): how well a picture matches an English description.

The model is OpenAI's CLIP (MIT) as ONNX files quantized to 8 bits by Xenova (145 MB), at a
pinned revision. It is downloaded once into the engine's cache and runs through ONNX Runtime
on the CPU, so it never takes video memory from the heavy models (CLAUDE.md, principle 7).
A picture takes about 30 to 60 ms.
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from PIL import Image, UnidentifiedImageError

from ..base import HealthStatus, ProviderError, ProviderInfo
from ..media import USER_AGENT
from .clip_tokenizer import END, ClipTokenizer

log = logging.getLogger(__name__)

REVISION = "6b7c523703ae26e39be4b03774966f8571c7f523"
BASE_URL = f"https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/{REVISION}/"
TEXT_MODEL = "onnx/text_model_quantized.onnx"
VISION_MODEL = "onnx/vision_model_quantized.onnx"
# File → size in bytes: a file of another size is fetched again.
FILES: dict[str, int] = {
    TEXT_MODEL: 64_504_507,
    VISION_MODEL: 89_117_001,
    "vocab.json": 862_328,
    "merges.txt": 524_619,
}
SIZE = 224
MEAN = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
STD = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)

Progress = Callable[[float, str], None]


def preprocess(data: bytes) -> np.ndarray | None:
    """A 3x224x224 input: shortest side to 224 (bicubic), centre crop, CLIP's normalization."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            rgb = image.convert("RGB")
    except (OSError, UnidentifiedImageError, ValueError, Image.DecompressionBombError):
        return None
    width, height = rgb.size
    if width < 8 or height < 8:
        return None
    scale = SIZE / min(width, height)
    size = (max(SIZE, round(width * scale)), max(SIZE, round(height * scale)))
    rgb = rgb.resize(size, Image.Resampling.BICUBIC)
    left = (size[0] - SIZE) // 2
    top = (size[1] - SIZE) // 2
    rgb = rgb.crop((left, top, left + SIZE, top + SIZE))
    pixels = np.asarray(rgb, dtype=np.float32) / 255.0
    return ((pixels - MEAN) / STD).transpose(2, 0, 1)


def normalized(vectors: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(vectors, axis=-1, keepdims=True)
    return vectors / np.maximum(norms, 1e-8)


class ClipRanker:
    info = ProviderInfo(
        id="clip",
        category="ranking",
        mode="local",
        name="CLIP ViT-B/32",
        license="MIT",
        needs_key=False,
        key_url="https://huggingface.co/Xenova/clip-vit-base-patch32",
    )

    def __init__(self, http: httpx.AsyncClient, folder: Path) -> None:
        self._http = http
        self._folder = folder / REVISION[:12]
        self._download_lock = asyncio.Lock()
        self._load_lock = threading.Lock()
        self._text: Any = None
        self._vision: Any = None
        self._tokenizer: ClipTokenizer | None = None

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
        """Downloads the missing files (145 MB the first time), then loads the model."""
        async with self._download_lock:
            missing = self.missing()
            total = sum(FILES[n] for n in missing) or 1
            done = 0
            for name in missing:
                done = await self._fetch(name, done, total, progress, check_cancelled)
            if missing:
                log.info("CLIP model downloaded to %s", self._folder)
        await asyncio.to_thread(self._load)

    async def _fetch(
        self,
        name: str,
        done: int,
        total: int,
        progress: Progress | None,
        check_cancelled: Callable[[], None] | None,
    ) -> int:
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
                    raise ProviderError(
                        "clip", "unavailable", f"{name}: HTTP {response.status_code}"
                    )
                with part.open("wb") as out:
                    async for chunk in response.aiter_bytes(1 << 16):
                        out.write(chunk)
                        done += len(chunk)
                        if check_cancelled:
                            check_cancelled()
                        if progress:
                            progress(min(done / total, 1.0), "CLIP")
            if part.stat().st_size != FILES[name]:
                raise ProviderError("clip", "bad_response", f"{name}: unexpected size")
            part.replace(path)
        except httpx.HTTPError as exc:
            raise ProviderError("clip", "unavailable", f"{name}: {type(exc).__name__}") from exc
        finally:
            part.unlink(missing_ok=True)
        return done

    def _load(self) -> None:
        with self._load_lock:
            if self._vision is not None:
                return
            import onnxruntime as ort

            options = ort.SessionOptions()
            # Leave cores to the job queue and the interface.
            options.intra_op_num_threads = 4
            vocab = json.loads((self._folder / "vocab.json").read_text("utf-8"))
            merges = (self._folder / "merges.txt").read_text("utf-8").split("\n")
            self._tokenizer = ClipTokenizer(vocab, merges)
            cpu = ["CPUExecutionProvider"]
            self._text = ort.InferenceSession(
                str(self._folder / TEXT_MODEL), options, providers=cpu
            )
            self._vision = ort.InferenceSession(
                str(self._folder / VISION_MODEL), options, providers=cpu
            )

    # -- embeddings (blocking: call from a thread) -----------------------------------------
    def embed_texts(self, texts: list[str]) -> np.ndarray:
        """Unit vectors (n x 512) of texts."""
        assert self._text is not None and self._tokenizer is not None, "call ensure() first"
        rows = [self._tokenizer.encode(t) for t in texts]
        width = max(len(r) for r in rows)
        # Padding with the end token: the model pools the first end token (argmax of ids).
        ids = np.array([r + [END] * (width - len(r)) for r in rows], dtype=np.int64)
        (embeds,) = self._text.run(None, {"input_ids": ids})
        return normalized(np.asarray(embeds, dtype=np.float32))

    def embed_images(self, images: list[bytes]) -> list[np.ndarray | None]:
        """A unit vector (512) per picture; None for files that cannot be read."""
        assert self._vision is not None, "call ensure() first"
        inputs = [preprocess(data) for data in images]
        good = [i for i, x in enumerate(inputs) if x is not None]
        out: list[np.ndarray | None] = [None] * len(images)
        if not good:
            return out
        batch = np.stack([inputs[i] for i in good]).astype(np.float32)
        (embeds,) = self._vision.run(None, {"pixel_values": batch})
        for row, index in zip(normalized(np.asarray(embeds, dtype=np.float32)), good, strict=True):
            out[index] = row
        return out

    async def health(self) -> HealthStatus:
        await self.ensure()
        gray = io.BytesIO()
        Image.new("RGB", (64, 64), (128, 128, 128)).save(gray, "PNG")
        texts = await asyncio.to_thread(self.embed_texts, ["a photo of a castle"])
        images = await asyncio.to_thread(self.embed_images, [gray.getvalue()])
        if images[0] is None or texts.shape != (1, 512):
            return HealthStatus(ok=False, message="CLIP answered nothing")
        return HealthStatus(ok=True, message="CLIP ViT-B/32 (CPU)")
