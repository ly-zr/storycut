"""Wan 2.2 image-to-video through ComfyUI (experimental, ADR 0061).

The same ComfyUI server as the pictures (ADR 0042) turns a picture into a short clip with
Wan 2.2 TI2V-5B (Alibaba, Apache 2.0 — usable in monetized videos). ComfyUI runs it natively
(UNETLoader + CLIPLoader "wan" + Wan22ImageToVideoLatent) and saves an MP4 (CreateVideo +
SaveVideo). On 6 GB of VRAM ComfyUI keeps part of the model in RAM, so one clip takes many
minutes: it is a job for the queue, not for waiting.

Presets:
- `wan22-5b`: the fp16 model (10 GB file, offloaded), the best quality;
- `wan22-5b-gguf`: the Q4_K_M GGUF (3.4 GB) through the ComfyUI-GGUF custom node, fits 6 GB.
A file name of the user's own runs like the preset of its kind (.gguf or not).
"""

from __future__ import annotations

import asyncio
import logging
import math
from typing import Any

import httpx
from pydantic import BaseModel

from ..base import HealthStatus, ProviderError, ProviderInfo
from ..image.comfyui import PREFIX, ComfyUiProvider, Progress, Sleep, combo_options

log = logging.getLogger(__name__)

DEFAULT_PRESET = "wan22-5b-gguf"
# Wan makes 4n+1 frames at 24 fps; 121 frames (5 s) is what TI2V-5B was trained on.
FPS = 24
MAX_FRAMES = 121
MIN_FRAMES = 17
TEXT_ENCODER = "umt5_xxl_fp8_e4m3fn_scaled.safetensors"
VAE = "wan2.2_vae.safetensors"
NEGATIVE = (
    "static frame, frozen, still picture, blurry, low quality, jpeg artifacts, flicker,"
    " text, subtitles, watermark, logo, morphing, deformed face, distorted hands, extra limbs,"
    " fast motion, camera shake, cartoon"
)
# Sizes the model knows (multiples of 32): HD is its own 720p, draft is about four times faster.
SIZES: dict[str, tuple[int, int]] = {"hd": (1280, 704), "draft": (832, 480)}
# Clips take long on 6 GB: up to an hour before the job gives up.
TIMEOUT_S = 60 * 60
INSTALL_HINT = (
    "put Wan 2.2 TI2V-5B into ComfyUI: models/diffusion_models (or models/unet for GGUF),"
    f" models/text_encoders/{TEXT_ENCODER} and models/vae/{VAE} (see docs/ai-providers.md)"
)


class VideoPreset(BaseModel):
    id: str
    gguf: bool
    file: str
    steps: int
    cfg: float
    shift: float
    # A rough time of a 5 s HD clip on the reference laptop, for the progress bar.
    expected_s: float


PRESETS: dict[str, VideoPreset] = {
    p.id: p
    for p in (
        VideoPreset(
            id="wan22-5b",
            gguf=False,
            file="wan2.2_ti2v_5B_fp16.safetensors",
            steps=20,
            cfg=5.0,
            shift=8.0,
            expected_s=40 * 60,
        ),
        VideoPreset(
            id="wan22-5b-gguf",
            gguf=True,
            file="Wan2.2-TI2V-5B-Q4_K_M.gguf",
            steps=20,
            cfg=5.0,
            shift=8.0,
            expected_s=30 * 60,
        ),
    )
}


def video_preset_for(model: str) -> VideoPreset:
    name = model.strip()
    if not name:
        return PRESETS[DEFAULT_PRESET]
    if name in PRESETS:
        return PRESETS[name]
    gguf = name.lower().endswith(".gguf")
    return PRESETS["wan22-5b-gguf" if gguf else "wan22-5b"].model_copy(
        update={"id": name, "file": name}
    )


def frames_for(duration_us: int) -> int:
    """Frames to ask for: enough for the clip at 24 fps (4n+1), at most 121 (5 s)."""
    needed = math.ceil(duration_us * FPS / 1_000_000 - 1e-6)
    frames = 4 * math.ceil(max(0, needed - 1) / 4) + 1
    return max(MIN_FRAMES, min(MAX_FRAMES, frames))


def video_workflow(
    preset: VideoPreset,
    image: str,
    prompt: str,
    seed: int,
    width: int,
    height: int,
    frames: int,
) -> dict[str, Any]:
    """The ComfyUI API workflow of one clip from the uploaded picture `image`."""
    loader: dict[str, Any] = (
        {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": preset.file}}
        if preset.gguf
        else {
            "class_type": "UNETLoader",
            "inputs": {"unet_name": preset.file, "weight_dtype": "default"},
        }
    )
    return {
        "1": loader,
        "2": {
            "class_type": "CLIPLoader",
            "inputs": {"clip_name": TEXT_ENCODER, "type": "wan", "device": "default"},
        },
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": VAE}},
        "4": {
            "class_type": "ModelSamplingSD3",
            "inputs": {"model": ["1", 0], "shift": preset.shift},
        },
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"text": NEGATIVE, "clip": ["2", 0]}},
        "7": {"class_type": "LoadImage", "inputs": {"image": image}},
        "8": {
            "class_type": "Wan22ImageToVideoLatent",
            "inputs": {
                "vae": ["3", 0],
                "width": width,
                "height": height,
                "length": frames,
                "batch_size": 1,
                "start_image": ["7", 0],
            },
        },
        "9": {
            "class_type": "KSampler",
            "inputs": {
                "seed": seed,
                "steps": preset.steps,
                "cfg": preset.cfg,
                "sampler_name": "uni_pc",
                "scheduler": "simple",
                "denoise": 1.0,
                "model": ["4", 0],
                "positive": ["5", 0],
                "negative": ["6", 0],
                "latent_image": ["8", 0],
            },
        },
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["3", 0]}},
        "11": {"class_type": "CreateVideo", "inputs": {"images": ["10", 0], "fps": FPS}},
        "12": {
            "class_type": "SaveVideo",
            "inputs": {
                "video": ["11", 0],
                "filename_prefix": f"{PREFIX}_video",
                "format": "auto",
                "codec": "auto",
            },
        },
    }


class GeneratedVideo(BaseModel):
    """A clip made on the ComfyUI server, not downloaded yet."""

    download_url: str
    width: int
    height: int
    frames: int
    fps: int
    seed: int
    model: str
    prompt: str


class WanVideoProvider:
    info = ProviderInfo(
        id="comfyui_video",
        category="video",
        mode="local",
        name="ComfyUI · Wan 2.2 image-to-video (experimental)",
        license="Apache-2.0",
        needs_key=False,
        key_url="https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B",
        vram_mb=6144,
        default_model=DEFAULT_PRESET,
    )

    def __init__(self, http: httpx.AsyncClient, sleep: Sleep = asyncio.sleep) -> None:
        self.comfy = ComfyUiProvider(http, sleep)

    @staticmethod
    def _base(options: dict[str, str] | None) -> str:
        return ComfyUiProvider._base(options)

    async def _choices(self, base: str, node: str, field: str) -> list[str]:
        try:
            return combo_options(await self.comfy._get(base, f"/object_info/{node}"), node, field)
        except ProviderError as exc:
            if exc.kind == "unavailable":
                raise
            return []

    async def missing(self, base: str, preset: VideoPreset) -> list[str]:
        """What ComfyUI lacks for the preset: nodes and model files."""
        lost: list[str] = []
        if preset.gguf:
            unets = await self._choices(base, "UnetLoaderGGUF", "unet_name")
        else:
            unets = await self._choices(base, "UNETLoader", "unet_name")
        if preset.file not in unets:
            lost.append(preset.file)
        if TEXT_ENCODER not in await self._choices(base, "CLIPLoader", "clip_name"):
            lost.append(TEXT_ENCODER)
        if VAE not in await self._choices(base, "VAELoader", "vae_name"):
            lost.append(VAE)
        if not await self._choices(base, "SaveVideo", "format"):
            lost.append("a newer ComfyUI (Wan22ImageToVideoLatent, SaveVideo)")
        return lost

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        base = self._base(options)
        stats = await self.comfy._get(base, "/system_stats")
        preset = video_preset_for((options or {}).get("model") or "")
        models = []
        for p in PRESETS.values():
            node, field = ("UnetLoaderGGUF", "unet_name") if p.gguf else ("UNETLoader", "unet_name")
            if p.file in await self._choices(base, node, field):
                models.append(p.id)
        lost = await self.missing(base, preset)
        if lost:
            return HealthStatus(
                ok=False,
                message=f"ComfyUI has no {', '.join(lost)} — {INSTALL_HINT}",
                models=models,
            )
        devices = stats.get("devices") if isinstance(stats, dict) else None
        device = devices[0].get("name", "") if isinstance(devices, list) and devices else ""
        return HealthStatus(ok=True, message=f"{preset.id} · {device}".strip(" ·"), models=models)

    async def free(self, options: dict[str, str] | None = None) -> None:
        await self.comfy.free(options)

    async def animate(
        self,
        picture: tuple[str, bytes],
        prompt: str,
        *,
        seed: int,
        frames: int,
        size: str = "hd",
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
    ) -> GeneratedVideo:
        """Makes one clip from the picture (file name, bytes) and waits for it.

        The picture should already have the clip's shape (the model centre-crops otherwise).
        """
        base = self._base(options)
        preset = video_preset_for((options or {}).get("model") or "")
        lost = await self.missing(base, preset)
        if lost:
            raise ProviderError("comfyui", "bad_request", f"ComfyUI has no {', '.join(lost)}")
        width, height = SIZES.get(size, SIZES["hd"])
        frames = max(MIN_FRAMES, min(MAX_FRAMES, frames))
        uploaded = await self.comfy.upload(base, f"{PREFIX}_i2v_{picture[0]}", picture[1])
        graph = video_workflow(preset, uploaded, prompt, seed, width, height, frames)
        prompt_id = await self.comfy.submit(base, graph)
        log.info(
            "ComfyUI video %s: %s %dx%d %d frames seed %d, %s",
            prompt_id,
            preset.id,
            width,
            height,
            frames,
            seed,
            prompt[:80],
        )
        # A shorter or smaller clip is faster, about in proportion to its pixels.
        share = frames / MAX_FRAMES * (width * height) / (1280 * 704)
        output = await self.comfy.wait(
            base,
            prompt_id,
            max(60.0, preset.expected_s * share),
            preset.id,
            progress,
            extensions=(".mp4", ".webm", ".mov", ".mkv"),
            timeout_s=TIMEOUT_S,
        )
        return GeneratedVideo(
            download_url=self.comfy.view_url(base, output),
            width=width,
            height=height,
            frames=frames,
            fps=FPS,
            seed=seed,
            model=preset.id,
            prompt=prompt,
        )
