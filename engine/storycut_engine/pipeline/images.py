"""Step 7: pictures generated for scenes (ADR 0042).

`image.generate` takes scenes with their image prompts (written in English by the storyboard,
`image_prompt`) and makes one picture per scene with the first enabled image generator
(ComfyUI or Pollinations); a scene may name a picture of the project as a reference, whose
look the new one follows (IP-Adapter). Each picture is downloaded into <project>/media/ at
once and returned as a new candidate of the scene, with its prompt, seed and model, so it can
be made again. Like media.search, the job only returns results; the interface writes them
into the project.
"""

from __future__ import annotations

import logging
import random
import uuid
from pathlib import Path
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..models import ModelManager
from ..providers.base import ProviderError
from ..providers.image import GeneratedImage, ImageGenerators
from ..providers.image.comfyui import HEIGHT, WIDTH
from ..providers.limits import LIMITS, report_worker, worker_label
from ..providers.media import MediaCandidate
from .media import MEDIA_DIR, download, file_stem
from .voice import project_folder

log = logging.getLogger(__name__)

MAX_PROMPT = 1500
# The look every generated scene shares when the project's style bible gives none (ADR 0046).
STYLE_TAIL = "documentary film still, highly detailed, natural light, wide 16:9 composition"
LICENSE = "Generated"


class SceneImage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    prompt: str = Field(min_length=1, max_length=MAX_PROMPT)
    # Empty: a new random seed (another variant).
    seed: int | None = Field(None, ge=0, le=2**32 - 1)
    # A picture of the project (e.g. media/x.png) whose look the new one follows (IP-Adapter).
    reference: str | None = Field(None, max_length=300)
    reference_weight: float = Field(0.6, ge=0, le=1)


class GenerateParams(BaseModel):
    model_config = ConfigDict(extra="ignore")

    directory: str
    scenes: list[SceneImage] = Field(min_length=1, max_length=50)
    # Added after every prompt; empty: STYLE_TAIL (the style bible's look, ADR 0046).
    style: str = Field("", max_length=500)
    # What the style bible forbids (anachronisms): the negative prompt where the model takes
    # one, otherwise "without ..." at the end of the prompt.
    negative: str = Field("", max_length=500)
    # A generator other than the first enabled one, e.g. a paid one for one picture (ADR 0071).
    provider: str | None = Field(None, max_length=64)
    model: str = Field("", max_length=200)
    # The most a paid generator may spend in this job, in USD: the job stops before it.
    budget_usd: float | None = Field(None, ge=0, le=1000)
    # A Short's tall frame (ADR 0087): pictures are made 9:16.
    vertical: bool = False


STYLE_TAIL_TALL = "documentary film still, highly detailed, natural light, tall 9:16 composition"


def full_prompt(prompt: str, style: str, negative: str = "") -> str:
    """The scene's prompt and the shared look, without repeating a trailing comma.

    `negative`: rules for a model without a negative prompt, added as "without ...".
    """
    head = " ".join(prompt.split()).rstrip(" ,.")
    tail = " ".join((style or STYLE_TAIL).split()).strip(" ,")
    text = f"{head}, {tail}" if tail else head
    rules = " ".join(negative.split()).strip(" ,.")
    return f"{text}, without {rules}" if rules else text


REFERENCE_TYPES = {".png", ".jpg", ".jpeg", ".webp"}
MAX_REFERENCE_BYTES = 30 * 1024 * 1024


def read_reference(folder: Path, path: str) -> tuple[str, bytes]:
    """A reference picture of the project: its name and bytes (only files inside the project)."""
    target = (folder / path).resolve()
    if not target.is_relative_to(folder.resolve()):
        raise ProviderError("comfyui", "bad_request", f"reference outside the project: {path}")
    if target.suffix.lower() not in REFERENCE_TYPES or not target.is_file():
        raise ProviderError("comfyui", "bad_request", f"no reference picture {path}")
    if target.stat().st_size > MAX_REFERENCE_BYTES:
        raise ProviderError("comfyui", "bad_request", f"reference too large: {path}")
    return target.name, target.read_bytes()


def generated_candidate(image: GeneratedImage, provider_id: str) -> MediaCandidate:
    """A generated picture as a candidate of the scene: no author, free to use (ADR 0042)."""
    return MediaCandidate(
        id=f"{provider_id}:{uuid.uuid4().hex[:12]}",
        provider=provider_id,
        kind="image",
        title=f"{image.model} · {image.seed}",
        page_url="",
        thumb_url="",
        download_url=image.download_url,
        width=image.width,
        height=image.height,
        author="",
        license=LICENSE,
        license_url=None,
        attribution="",
        prompt=image.prompt,
        seed=image.seed,
        model=image.model,
    )


def save_generated(
    folder: Path, candidate: MediaCandidate, image: GeneratedImage
) -> dict[str, Any]:
    """Writes a picture the provider has downloaded already; the same fields as download()."""
    assert image.data is not None
    out = folder / MEDIA_DIR
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"{file_stem(candidate.id)}.{image.extension}"
    part = path.with_name(path.name + ".part")
    part.write_bytes(image.data)
    part.replace(path)
    return {
        "candidate_id": candidate.id,
        "path": f"{MEDIA_DIR}/{path.name}",
        "kind": candidate.kind,
        "width": candidate.width,
        "height": candidate.height,
        "duration_us": candidate.duration_us,
    }


class SpendMeter:
    """What a paid generator spends in a job (ADR 0071): the service's balance before and after
    each picture where it tells it, otherwise the price list."""

    def __init__(self, provider: Any, options: dict[str, str], budget: float | None) -> None:
        self.provider = provider
        self.options = options
        self.budget = budget
        prices = provider.info.prices or {}
        model = options.get("model") or provider.info.default_model or ""
        self.price = prices.get(model, max(prices.values(), default=0.0))
        self.paid_for = bool(prices)
        self.spent = 0.0
        self._last: float | None = None

    async def _balance(self) -> float | None:
        read = getattr(self.provider, "balance_usd", None)
        if read is None:
            return None
        try:
            return float(await read(self.options))
        except ProviderError as exc:
            log.warning("No balance from %s: %s", self.provider.info.id, exc)
            return None

    async def start(self) -> None:
        if self.paid_for:
            self._last = await self._balance()

    async def over_budget(self) -> str | None:
        if not self.paid_for or self.budget is None:
            return None
        if self.spent + self.price > self.budget + 1e-9:
            return (
                f"budget: ${self.spent:.2f} of ${self.budget:.2f} spent, "
                f"the next picture costs about ${self.price:.3f}"
            )
        return None

    async def paid(self) -> float | None:
        """The cost of the picture just made."""
        if not self.paid_for:
            return None
        now = await self._balance() if self._last is not None else None
        cost = (
            max(0.0, self._last - now) if now is not None and self._last is not None else self.price
        )
        self._last = now if now is not None else self._last
        cost = round(cost, 4)
        self.spent = round(self.spent + cost, 4)
        return cost


# Errors that mean "this generator cannot work now", so the scene goes to the next one.
FALL_THROUGH = frozenset({"quota", "unavailable", "auth", "no_key"})


def _limits_text(passed: list[ProviderError]) -> str:
    if not passed:
        return "no image generator is available"
    return "; ".join(f"{e.provider}: {e.kind}: {e.message}" for e in passed)[:500]


def make_handlers(
    generators: ImageGenerators, http: httpx.AsyncClient, models: ModelManager | None = None
) -> dict[str, Any]:
    async def generate(ctx: JobContext) -> dict[str, Any]:
        params = GenerateParams(**ctx.params)
        folder = project_folder(params.directory)
        chain = generators.chain(params.provider, params.model)
        if not chain:
            raise ValueError(
                "no image generator is enabled — open Settings → AI providers → Image generation"
            )
        if models is not None and any(p.info.mode == "local" for p, _ in chain):
            # The generator runs in its own process: free the VRAM our idle models hold.
            await models.unload_all()
        done: dict[str, Any] = dict((ctx.checkpoint or {}).get("done", {}))
        total = len(params.scenes)
        passed: list[ProviderError] = []
        spent = 0.0
        used: set[int] = set()
        current = 0

        async def switch(index: int) -> SpendMeter | None:
            """Moves to the next generator that is not resting after a used-up limit."""
            nonlocal current
            while index < len(chain):
                provider, options = chain[index]
                if (remembered := LIMITS.blocked(provider.info.id)) is not None:
                    passed.append(remembered)
                    index += 1
                    continue
                current = index
                meter = SpendMeter(provider, options, params.budget_usd)
                meter.spent = spent
                await meter.start()
                used.add(index)
                model = options.get("model") or provider.info.default_model or ""
                report_worker(worker_label(provider.info.name, model), passed)
                return meter
            current = len(chain)
            return None

        meter = await switch(0)
        # Set when no generator is left: the other scenes would fail the same way.
        down: str | None = None if meter else _limits_text(passed)
        try:
            for index, scene in enumerate(params.scenes):
                if scene.id in done:
                    continue
                item: dict[str, Any] = {
                    "id": scene.id,
                    "candidates": [],
                    "chosen": None,
                    "error": None,
                }
                seed = scene.seed if scene.seed is not None else random.randint(0, 2**31 - 1)

                def progress(part: float, message: str, index: int = index) -> None:
                    ctx.progress((index + 0.9 * part) / total, f"{index + 1}/{total} · {message}")

                while True:
                    if down is not None or meter is None:
                        item["error"] = down
                        break
                    if (over := await meter.over_budget()) is not None:
                        # Not saved in the checkpoint: a resumed job with more budget makes it.
                        item["error"] = over
                        break
                    provider, options = chain[current]
                    # ComfyUI has a negative prompt; for the others the rules go into the prompt.
                    takes_negative = provider.info.id == "comfyui"
                    negative = params.negative if not takes_negative else ""
                    try:
                        reference = (
                            read_reference(folder, scene.reference) if scene.reference else None
                        )
                        image = await provider.generate(
                            full_prompt(
                                scene.prompt,
                                params.style or (STYLE_TAIL_TALL if params.vertical else ""),
                                negative,
                            ),
                            seed=seed,
                            width=HEIGHT if params.vertical else WIDTH,
                            height=WIDTH if params.vertical else HEIGHT,
                            options=options,
                            progress=progress,
                            reference=reference,
                            reference_weight=scene.reference_weight,
                            negative=params.negative if takes_negative else "",
                        )
                        ctx.check_cancelled()
                        candidate = generated_candidate(image, provider.info.id)
                        candidate.cost_usd = await meter.paid()
                        spent = meter.spent
                        if image.data is not None:
                            item["chosen"] = save_generated(folder, candidate, image)
                        else:
                            item["chosen"] = await download(http, folder, candidate)
                        candidate.path = item["chosen"]["path"]
                        item["candidates"] = [candidate.model_dump()]
                        break
                    except ProviderError as exc:
                        log.warning("Scene %s: no picture from %s: %s", scene.id, exc.provider, exc)
                        item["error"] = f"{exc.provider}: {exc.kind}: {exc.message}"[:500]
                        if exc.kind not in FALL_THROUGH:
                            break  # this scene's prompt is the problem, not the generator
                        LIMITS.note(exc)
                        passed.append(exc)
                        meter = await switch(current + 1)
                        if meter is None:
                            down = item["error"] = _limits_text(passed)
                            break
                        item["error"] = None
                done[scene.id] = item
                ctx.save_checkpoint({"done": done})
        finally:
            # The next job may need the VRAM (Whisper, voices): ComfyUI lets its models go.
            for i in used:
                provider, options = chain[i]
                await provider.free(options)
        if down is not None and not any(d.get("chosen") for d in done.values()):
            # Nothing was made: the job fails with the reason (no server, no model, limits).
            raise ValueError(down)
        ctx.progress(1.0, f"{total} scene(s)")
        last = chain[min(current, len(chain) - 1)][0]
        return {
            "items": [done[s.id] for s in params.scenes if s.id in done],
            "provider": last.info.id,
            "spent_usd": spent,
        }

    return {"image.generate": generate}


def register_images(
    queue: JobQueue,
    generators: ImageGenerators,
    http: httpx.AsyncClient,
    models: ModelManager | None = None,
) -> None:
    for kind, handler in make_handlers(generators, http, models).items():
        # Generation holds the GPU: one heavy job at a time.
        queue.register(kind, handler, JobPool.GPU)
