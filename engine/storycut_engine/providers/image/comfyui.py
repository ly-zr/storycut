"""ComfyUI: local image generation through its own HTTP server (ADR 0042).

ComfyUI (https://github.com/comfyanonymous/ComfyUI) is installed separately, like Ollama and
ACE-Step: its portable Windows package starts a server at http://127.0.0.1:8188. The engine
sends a workflow (`POST /prompt`), polls its history (`GET /history/{id}`) and downloads the
picture (`GET /view?filename=…`). PyTorch and the models stay in ComfyUI's own process.

Models are picked by preset or by file name. Only models whose licenses allow monetized
videos are offered (SDXL-Turbo is non-commercial, so it is not a preset):
- `sdxl-lightning`: SDXL-Lightning 4-step (ByteDance, OpenRAIL++), fast;
- `sdxl`: SDXL base 1.0 (Stability AI, OpenRAIL++), 25 steps, slower and richer;
- `flux-schnell`: FLUX.1-schnell in GGUF (Black Forest Labs, Apache 2.0) through the
  ComfyUI-GGUF custom node, the best details and the slowest on 6 GB.

A reference picture can steer the look of an SDXL picture through IP-Adapter Plus (the
ComfyUI_IPAdapter_plus custom node, Apache 2.0): the same face, costume or place again.
FLUX presets ignore the reference (no IP-Adapter for them here).
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlencode

import httpx
from pydantic import BaseModel

from ..base import HealthStatus, ProviderError, ProviderInfo, classify_status

log = logging.getLogger(__name__)

DEFAULT_URL = "http://127.0.0.1:8188"
DEFAULT_PRESET = "sdxl-lightning"
# 16:9 within SDXL's trained sizes (docs/ai-providers.md: at least 1344x768).
WIDTH = 1344
HEIGHT = 768
NEGATIVE = (
    "text, letters, caption, watermark, logo, signature, frame, border, blurry, lowres,"
    " jpeg artifacts, deformed, distorted face, extra fingers, extra limbs, cartoon"
)
POLL_S = 1.5
TIMEOUT_S = 20 * 60
PREFIX = "storycut"
INSTALL_HINT = (
    "start ComfyUI (run_nvidia_gpu.bat in the ComfyUI portable folder) and put the models"
    " into ComfyUI/models (see docs/ai-providers.md)"
)

Progress = Callable[[float, str], None]
Sleep = Callable[[float], Awaitable[None]]


class Preset(BaseModel):
    """How a model family is run: its files and sampler settings."""

    id: str
    family: str  # "sdxl" (one checkpoint file) or "flux" (GGUF unet + text encoders + VAE)
    file: str
    steps: int
    cfg: float
    sampler: str
    scheduler: str
    # A rough time of one picture on the reference laptop, for the progress bar.
    expected_s: float


PRESETS: dict[str, Preset] = {
    p.id: p
    for p in (
        Preset(
            id="sdxl-lightning",
            family="sdxl",
            file="sdxl_lightning_4step.safetensors",
            steps=4,
            cfg=1.0,
            sampler="euler",
            scheduler="sgm_uniform",
            expected_s=15,
        ),
        Preset(
            id="sdxl",
            family="sdxl",
            file="sd_xl_base_1.0.safetensors",
            steps=25,
            cfg=6.5,
            sampler="dpmpp_2m",
            scheduler="karras",
            expected_s=60,
        ),
        Preset(
            id="flux-schnell",
            family="flux",
            file="flux1-schnell-Q4_K_S.gguf",
            steps=4,
            cfg=1.0,
            sampler="euler",
            scheduler="simple",
            expected_s=90,
        ),
    )
}
# Text encoders and VAE of FLUX (ComfyUI/models/text_encoders and models/vae).
FLUX_T5 = "t5xxl_fp8_e4m3fn.safetensors"
FLUX_CLIP = "clip_l.safetensors"
FLUX_VAE = "ae.safetensors"
# IP-Adapter Plus for SDXL (models/ipadapter) and its image encoder (models/clip_vision).
IPADAPTER_FILE = "ip-adapter-plus_sdxl_vit-h.safetensors"
CLIP_VISION_FILE = "CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors"
DEFAULT_WEIGHT = 0.6


def preset_for(model: str) -> Preset:
    """A preset by id, or a model file of the user's: GGUF runs as FLUX, anything else as SDXL.

    A file name with "lightning" in it gets the 4-step settings.
    """
    name = model.strip()
    if not name:
        return PRESETS[DEFAULT_PRESET]
    if name in PRESETS:
        return PRESETS[name]
    if name.lower().endswith(".gguf"):
        return PRESETS["flux-schnell"].model_copy(update={"id": name, "file": name})
    base = PRESETS["sdxl-lightning" if "lightning" in name.lower() else "sdxl"]
    return base.model_copy(update={"id": name, "file": name})


def negative_prompt(extra: str) -> str:
    """The shared negative prompt and the project's own rules."""
    extra = " ".join(extra.split()).strip(" ,")
    return f"{NEGATIVE}, {extra}" if extra else NEGATIVE


def workflow(
    preset: Preset,
    prompt: str,
    seed: int,
    width: int,
    height: int,
    reference: str | None = None,
    weight: float = DEFAULT_WEIGHT,
    negative: str = "",
) -> dict[str, Any]:
    """The ComfyUI API workflow of one picture.

    `reference`: a picture uploaded to ComfyUI's input folder; SDXL follows its look through
    IP-Adapter with `weight` (0 to 1). `negative`: what the project's style bible forbids,
    added to the shared negative prompt (FLUX-schnell takes none).
    """
    sampler = {
        "seed": seed,
        "steps": preset.steps,
        "cfg": preset.cfg,
        "sampler_name": preset.sampler,
        "scheduler": preset.scheduler,
        "denoise": 1.0,
    }
    if preset.family == "flux":
        return {
            "1": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": preset.file}},
            "2": {
                "class_type": "DualCLIPLoader",
                "inputs": {"clip_name1": FLUX_T5, "clip_name2": FLUX_CLIP, "type": "flux"},
            },
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": FLUX_VAE}},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
            # FLUX-schnell takes no negative prompt.
            "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}},
            "6": {
                "class_type": "EmptySD3LatentImage",
                "inputs": {"width": width, "height": height, "batch_size": 1},
            },
            "7": {
                "class_type": "KSampler",
                "inputs": {
                    **sampler,
                    "model": ["1", 0],
                    "positive": ["4", 0],
                    "negative": ["5", 0],
                    "latent_image": ["6", 0],
                },
            },
            "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
            "9": {
                "class_type": "SaveImage",
                "inputs": {"filename_prefix": PREFIX, "images": ["8", 0]},
            },
        }
    graph: dict[str, Any] = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": preset.file}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": negative_prompt(negative), "clip": ["1", 1]},
        },
        "4": {
            "class_type": "EmptyLatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        },
        "5": {
            "class_type": "KSampler",
            "inputs": {
                **sampler,
                "model": ["1", 0],
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": ["4", 0],
            },
        },
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "SaveImage", "inputs": {"filename_prefix": PREFIX, "images": ["6", 0]}},
    }
    if reference:
        graph.update(
            {
                "10": {"class_type": "LoadImage", "inputs": {"image": reference}},
                "11": {
                    "class_type": "IPAdapterModelLoader",
                    "inputs": {"ipadapter_file": IPADAPTER_FILE},
                },
                "12": {"class_type": "CLIPVisionLoader", "inputs": {"clip_name": CLIP_VISION_FILE}},
                "13": {
                    "class_type": "IPAdapterAdvanced",
                    "inputs": {
                        "model": ["1", 0],
                        "ipadapter": ["11", 0],
                        "image": ["10", 0],
                        "clip_vision": ["12", 0],
                        "weight": max(0.0, min(1.0, weight)),
                        "weight_type": "linear",
                        "combine_embeds": "concat",
                        "start_at": 0.0,
                        "end_at": 1.0,
                        "embeds_scaling": "V only",
                    },
                },
            }
        )
        graph["5"]["inputs"]["model"] = ["13", 0]
    return graph


def combo_options(info: Any, node: str, field: str) -> list[str]:
    """The choices of a node's list input in /object_info (old and new formats)."""
    try:
        spec = info[node]["input"]["required"][field]
    except (KeyError, TypeError):
        return []
    if not isinstance(spec, list) or not spec:
        return []
    head = spec[0]
    if isinstance(head, list):
        return [str(x) for x in head]
    if head == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict):
        return [str(x) for x in spec[1].get("options", [])]
    return []


def node_error_text(body: Any) -> str:
    """A short reason from ComfyUI's answer to a refused workflow."""
    if not isinstance(body, dict):
        return str(body)[:300]
    parts: list[str] = []
    error = body.get("error")
    if isinstance(error, dict):
        parts.append(str(error.get("message") or error.get("type") or ""))
    for node in (body.get("node_errors") or {}).values():
        for item in (node or {}).get("errors", []) if isinstance(node, dict) else []:
            if isinstance(item, dict):
                parts.append(f"{item.get('message', '')}: {item.get('details', '')}")
    return "; ".join(p for p in parts if p)[:400] or "workflow refused"


class GeneratedImage(BaseModel):
    """A picture made on the ComfyUI server, not downloaded yet."""

    download_url: str
    width: int
    height: int
    seed: int
    model: str
    prompt: str
    # Set when the provider has downloaded the picture already (online services).
    data: bytes | None = None
    extension: str = "png"


class ComfyUiProvider:
    info = ProviderInfo(
        id="comfyui",
        category="image",
        mode="local",
        name="ComfyUI (Stable Diffusion, FLUX)",
        license="ComfyUI",
        needs_key=False,
        key_url="https://github.com/comfyanonymous/ComfyUI",
        vram_mb=5120,
        default_model=DEFAULT_PRESET,
    )

    def __init__(self, http: httpx.AsyncClient, sleep: Sleep = asyncio.sleep) -> None:
        self.http = http
        self._sleep = sleep
        self._client_id = uuid.uuid4().hex

    @staticmethod
    def _base(options: dict[str, str] | None) -> str:
        return ((options or {}).get("base_url") or DEFAULT_URL).rstrip("/")

    def _unreachable(self, base: str, exc: Exception) -> ProviderError:
        return ProviderError(
            "comfyui", "unavailable", f"no ComfyUI server at {base} ({exc}); {INSTALL_HINT}"
        )

    async def _get(self, base: str, path: str, timeout: float = 15) -> Any:
        try:
            response = await self.http.get(f"{base}{path}", timeout=timeout)
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        if response.status_code != 200:
            raise ProviderError(
                "comfyui", classify_status(response.status_code), f"{path}: {response.text[:200]}"
            )
        try:
            return response.json()
        except ValueError as exc:
            raise ProviderError("comfyui", "bad_response", f"{path}: not JSON") from exc

    async def model_files(self, base: str) -> tuple[list[str], list[str]]:
        """SDXL checkpoints and GGUF unets that ComfyUI can load."""
        checkpoints = combo_options(
            await self._get(base, "/object_info/CheckpointLoaderSimple"),
            "CheckpointLoaderSimple",
            "ckpt_name",
        )
        try:
            unets = combo_options(
                await self._get(base, "/object_info/UnetLoaderGGUF"), "UnetLoaderGGUF", "unet_name"
            )
        except ProviderError:
            unets = []  # ComfyUI-GGUF is not installed: no FLUX
        return checkpoints, unets

    async def health(self, options: dict[str, str] | None = None) -> HealthStatus:
        base = self._base(options)
        stats = await self._get(base, "/system_stats")
        checkpoints, unets = await self.model_files(base)
        models = [p.id for p in PRESETS.values() if p.file in checkpoints + unets]
        models += [f for f in checkpoints + unets if f not in {p.file for p in PRESETS.values()}]
        wanted = preset_for((options or {}).get("model") or "")
        if wanted.file not in checkpoints + unets:
            return HealthStatus(
                ok=False,
                message=f"ComfyUI has no model file {wanted.file} — {INSTALL_HINT}",
                models=models,
            )
        if wanted.family == "sdxl" and not await self.has_ipadapter(base):
            # Still usable: only "similar" pictures (a reference) need IP-Adapter.
            note = " · no IP-Adapter"
        else:
            note = ""
        devices = stats.get("devices") if isinstance(stats, dict) else None
        device = devices[0].get("name", "") if isinstance(devices, list) and devices else ""
        message = f"{wanted.id} · {device}".strip(" ·") + note
        return HealthStatus(ok=True, message=message, models=models)

    async def has_ipadapter(self, base: str) -> bool:
        """Whether the IP-Adapter node and its two model files are in ComfyUI."""
        try:
            adapters = combo_options(
                await self._get(base, "/object_info/IPAdapterModelLoader"),
                "IPAdapterModelLoader",
                "ipadapter_file",
            )
            encoders = combo_options(
                await self._get(base, "/object_info/CLIPVisionLoader"),
                "CLIPVisionLoader",
                "clip_name",
            )
        except ProviderError:
            return False
        return IPADAPTER_FILE in adapters and CLIP_VISION_FILE in encoders

    async def upload(self, base: str, name: str, data: bytes) -> str:
        """Puts a reference picture into ComfyUI's input folder; returns its name there."""
        try:
            response = await self.http.post(
                f"{base}/upload/image",
                files={"image": (name, data, "application/octet-stream")},
                data={"overwrite": "true", "type": "input"},
                timeout=60,
            )
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        if response.status_code != 200:
            raise ProviderError(
                "comfyui", classify_status(response.status_code), f"upload: {response.text[:200]}"
            )
        try:
            body = response.json()
        except ValueError as exc:
            raise ProviderError("comfyui", "bad_response", "upload: not JSON") from exc
        stored = str(body.get("name") or name) if isinstance(body, dict) else name
        sub = str(body.get("subfolder") or "") if isinstance(body, dict) else ""
        return f"{sub}/{stored}" if sub else stored

    async def free(self, options: dict[str, str] | None = None) -> None:
        """Asks ComfyUI to unload its models, so other models fit in VRAM (best effort)."""
        base = self._base(options)
        try:
            await self.http.post(
                f"{base}/free", json={"unload_models": True, "free_memory": True}, timeout=15
            )
        except httpx.HTTPError as exc:
            log.info("ComfyUI did not free memory: %s", exc)

    async def _cancel(self, base: str, prompt_id: str) -> None:
        """Takes our prompt off the ComfyUI queue, or stops it if it is running."""
        try:
            queue = (await self.http.get(f"{base}/queue", timeout=10)).json()
            running = [item[1] for item in queue.get("queue_running", []) if len(item) > 1]
            if prompt_id in running:
                await self.http.post(f"{base}/interrupt", json={}, timeout=10)
            else:
                await self.http.post(f"{base}/queue", json={"delete": [prompt_id]}, timeout=10)
        except (httpx.HTTPError, ValueError, AttributeError, TypeError) as exc:
            log.info("Could not cancel ComfyUI prompt %s: %s", prompt_id, exc)

    async def generate(
        self,
        prompt: str,
        *,
        seed: int,
        width: int = WIDTH,
        height: int = HEIGHT,
        options: dict[str, str] | None = None,
        progress: Progress | None = None,
        reference: tuple[str, bytes] | None = None,
        reference_weight: float = DEFAULT_WEIGHT,
        negative: str = "",
    ) -> GeneratedImage:
        """Makes one picture and waits for it. `progress` may raise to stop (a cancelled job).

        `reference` (file name, bytes): a picture whose look the new one follows (SDXL only).
        """
        base = self._base(options)
        preset = preset_for((options or {}).get("model") or "")
        uploaded: str | None = None
        if reference is not None and preset.family == "sdxl":
            if not await self.has_ipadapter(base):
                raise ProviderError(
                    "comfyui",
                    "bad_request",
                    f"a picture like another needs IP-Adapter in ComfyUI: the node"
                    f" ComfyUI_IPAdapter_plus, models/ipadapter/{IPADAPTER_FILE} and"
                    f" models/clip_vision/{CLIP_VISION_FILE}",
                )
            uploaded = await self.upload(base, f"{PREFIX}_ref_{reference[0]}", reference[1])
        elif reference is not None:
            log.info("%s has no IP-Adapter here: the reference is not used", preset.id)
        graph = workflow(preset, prompt, seed, width, height, uploaded, reference_weight, negative)
        prompt_id = await self.submit(base, graph)
        log.info("ComfyUI prompt %s: %s seed %d, %s", prompt_id, preset.id, seed, prompt[:80])
        image = await self.wait(base, prompt_id, preset.expected_s, preset.id, progress)
        return GeneratedImage(
            download_url=self.view_url(base, image),
            width=width,
            height=height,
            seed=seed,
            model=preset.id,
            prompt=prompt,
        )

    async def submit(self, base: str, graph: dict[str, Any]) -> str:
        """Queues a workflow; returns its prompt id."""
        try:
            response = await self.http.post(
                f"{base}/prompt", json={"prompt": graph, "client_id": self._client_id}, timeout=60
            )
        except httpx.HTTPError as exc:
            raise self._unreachable(base, exc) from exc
        try:
            body = response.json()
        except ValueError:
            body = response.text
        if response.status_code != 200:
            kind = "bad_request" if response.status_code == 400 else "unavailable"
            raise ProviderError("comfyui", kind, node_error_text(body))
        prompt_id = str(body.get("prompt_id") or "") if isinstance(body, dict) else ""
        if not prompt_id:
            raise ProviderError("comfyui", "bad_response", "no prompt id")
        return prompt_id

    async def wait(
        self,
        base: str,
        prompt_id: str,
        expected_s: float,
        label: str,
        progress: Progress | None,
        extensions: tuple[str, ...] = (),
        timeout_s: float = TIMEOUT_S,
    ) -> dict[str, Any]:
        """Waits for the prompt's first output file (with one of `extensions`, if given).

        `progress` may raise to stop (a cancelled job): the prompt is then taken off the queue.
        """
        started = time.monotonic()
        try:
            while True:
                waited = time.monotonic() - started
                if waited > timeout_s:
                    raise ProviderError("comfyui", "unavailable", f"{prompt_id} took too long")
                if progress:
                    part = waited / (waited + expected_s)
                    progress(min(0.95, part), f"ComfyUI {label} {int(waited)} s")
                await self._sleep(POLL_S)
                history = await self._get(base, f"/history/{prompt_id}")
                item = history.get(prompt_id) if isinstance(history, dict) else None
                if not isinstance(item, dict):
                    continue
                status = item.get("status") if isinstance(item.get("status"), dict) else {}
                if status.get("status_str") == "error":
                    raise ProviderError("comfyui", "bad_response", self._failure(status))
                found = self.first_output(item, extensions)
                if found is None:
                    if status.get("completed"):
                        raise ProviderError("comfyui", "bad_response", "no file in the result")
                    continue
                return found
        except BaseException:
            # A cancelled job or a timeout: the result is not needed any more.
            await self._cancel_quietly(base, prompt_id)
            raise

    @staticmethod
    def view_url(base: str, output: dict[str, Any]) -> str:
        query = urlencode(
            {
                "filename": output.get("filename", ""),
                "subfolder": output.get("subfolder", ""),
                "type": output.get("type", "output"),
            }
        )
        return f"{base}/view?{query}"

    async def _cancel_quietly(self, base: str, prompt_id: str) -> None:
        try:
            await asyncio.shield(self._cancel(base, prompt_id))
        except BaseException as exc:
            log.info("ComfyUI cancel failed: %s", exc)

    @staticmethod
    def first_output(
        item: dict[str, Any], extensions: tuple[str, ...] = ()
    ) -> dict[str, Any] | None:
        """The first saved file of a finished prompt: SaveImage and SaveVideo list theirs under
        "images" (older video nodes under "gifs" or "videos")."""
        for output in (item.get("outputs") or {}).values():
            if not isinstance(output, dict):
                continue
            for key in ("images", "videos", "gifs"):
                for entry in output.get(key) or []:
                    if not isinstance(entry, dict) or not entry.get("filename"):
                        continue
                    name = str(entry["filename"]).lower()
                    if not extensions or name.endswith(extensions):
                        return entry
        return None

    @staticmethod
    def _failure(status: dict[str, Any]) -> str:
        for message in status.get("messages") or []:
            if isinstance(message, list) and len(message) > 1 and message[0] == "execution_error":
                data = message[1] if isinstance(message[1], dict) else {}
                return str(data.get("exception_message") or "generation failed")[:300]
        return "generation failed"
