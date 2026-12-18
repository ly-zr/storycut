"""Step 6: the storyboard.

The interface splits the voice-over into scenes of 5вЂ“8 seconds at phrase boundaries (by word
timings, see app/src/lib/storyboard.ts) and submits `storyboard.describe` with the scenes of
one chapter (or a part of it). The text model plans one shot per scene: what is in the frame,
search queries for archives and stocks, a prompt for image generation, the kind of shot and
its motion (ADR 0006). The web engine mirrors this module in app/src/web/pipeline/storyboard.ts.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field, create_model, field_validator

from ..jobs.models import JobPool
from ..jobs.queue import JobContext, JobQueue
from ..prompts import render
from ..providers.llm import LlmChain
from ..providers.llm.structured import generate_structured
from .writing import Topic, language_name, messages, topic_block

SHOT_TYPES = ("archive_photo", "painting", "footage", "map", "generated", "graphic")
MOTIONS = ("ken_burns", "parallax", "static")
# Camera directions of the AI director (ADR 0119), given only where the words point at a detail.
CAMERA_MOVES = (
    "zoom_in",
    "zoom_out",
    "pan_left",
    "pan_right",
    "pan_up",
    "pan_down",
    "diagonal",
    "pan_zoom",
)
CAMERA_FOCUS = (
    "center",
    "left",
    "right",
    "top",
    "bottom",
    "top_left",
    "top_right",
    "bottom_left",
    "bottom_right",
)


def clean_camera(value: Any) -> dict[str, Any] | None:
    """The director's camera for a scene, or None when it gave none (the usual automatic motion)."""
    if not isinstance(value, dict):
        return None
    word = lambda v: _clean_text(v).lower().replace(" ", "_").replace("-", "_")  # noqa: E731
    move, focus = word(value.get("move")), word(value.get("focus"))
    out: dict[str, Any] = {}
    if move in CAMERA_MOVES:
        out["move"] = move
    if focus in CAMERA_FOCUS:
        out["focus"] = focus
    if value.get("highlight") is True and "focus" in out:
        out["highlight"] = True
    return out or None


MAX_SCENES_PER_JOB = 40
MAX_QUERIES = 4
MAX_ENTITIES = 3


class SceneText(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    text: str = Field(min_length=1, max_length=3000)
    duration_us: int = Field(0, ge=0)


class DescribeParams(BaseModel):
    # The interface also sends what it needs to apply the result.
    model_config = ConfigDict(extra="ignore")

    language: str = "en"
    topic: dict[str, Any] = Field(default_factory=lambda: {"title": "(untitled)"})
    title: str = ""
    genre: str = "documentary"
    style: str = "dramatic"
    chapter_title: str = ""
    previous: str = ""
    # Moving or still pictures first (narration.media): a hint for the shot types and queries.
    media: str = "mixed"
    scenes: list[SceneText] = Field(min_length=1, max_length=MAX_SCENES_PER_JOB)


def _clean_text(value: Any) -> str:
    return " ".join(str(value or "").split())


class SceneVisual(BaseModel):
    visual_description: str = Field(min_length=1)
    search_queries: list[str] = Field(min_length=1)
    # Named people, monuments, buildings, events the frame must show (looked up in Wikidata).
    entities: list[str] = Field(default_factory=list)
    image_prompt: str = ""
    shot_type: str = "archive_photo"
    motion: str = "ken_burns"
    camera: dict[str, Any] | None = None

    @field_validator("camera", mode="before")
    @classmethod
    def _camera(cls, value: Any) -> dict[str, Any] | None:
        return clean_camera(value)

    @field_validator("visual_description", "image_prompt", mode="before")
    @classmethod
    def _text(cls, value: Any) -> str:
        return _clean_text(value)

    @field_validator("search_queries", mode="before")
    @classmethod
    def _queries(cls, value: Any) -> list[str]:
        items = value if isinstance(value, list) else [value]
        out: list[str] = []
        for item in items:
            query = _clean_text(item)[:100]
            if query and query.lower() not in (q.lower() for q in out):
                out.append(query)
        return out[:MAX_QUERIES]

    @field_validator("entities", mode="before")
    @classmethod
    def _entities(cls, value: Any) -> list[str]:
        items = value if isinstance(value, list) else [value] if value else []
        out: list[str] = []
        for item in items:
            name = _clean_text(item)[:80]
            if name and name.lower() not in (n.lower() for n in out):
                out.append(name)
        return out[:MAX_ENTITIES]

    @field_validator("shot_type", mode="before")
    @classmethod
    def _shot(cls, value: Any) -> str:
        text = _clean_text(value).lower().replace(" ", "_").replace("-", "_")
        return text if text in SHOT_TYPES else "archive_photo"

    @field_validator("motion", mode="before")
    @classmethod
    def _motion(cls, value: Any) -> str:
        text = _clean_text(value).lower().replace(" ", "_").replace("-", "_")
        return text if text in MOTIONS else "ken_burns"


def answer_model(count: int) -> type[BaseModel]:
    """An answer with at least `count` scenes (extra ones are dropped)."""
    return create_model(  # type: ignore[call-overload,no-any-return]
        "StoryboardAnswer",
        scenes=(list[SceneVisual], Field(min_length=count)),
    )


def seconds(duration_us: int) -> str:
    # Integer math, so the web engine prints the same text.
    tenths = (duration_us + 50_000) // 100_000
    return f"{tenths // 10}.{tenths % 10}"


MEDIA_HINTS = {
    "video": (
        "The channel prefers moving pictures: choose footage whenever real video of such a"
        " scene can exist (nature, landscapes, cities, crowds, objects, work, weather,"
        " re-enactments, modern events), and write its search queries for stock video sites:"
        " what moves in the frame and the scenery, not names. Keep painting, map and"
        " archive_photo for what no camera could film.\n"
    ),
    "photo": "The channel prefers still pictures: use footage only for events filmed on camera.\n",
}


def describe_prompt(params: dict[str, Any]) -> str:
    p = DescribeParams(**params)
    scenes = "\n".join(
        f"{index + 1}. [{seconds(s.duration_us)} s] {_clean_text(s.text)}"
        for index, s in enumerate(p.scenes)
    )
    previous = _clean_text(p.previous)
    return render(
        "storyboard",
        topic=topic_block(Topic(**p.topic)),
        title=_clean_text(p.title) or "(untitled)",
        genre=p.genre.replace("_", " "),
        style=p.style.replace("_", " "),
        chapter_title=_clean_text(p.chapter_title),
        count=len(p.scenes),
        scenes=scenes,
        previous=(f"The shot right before scene 1: {previous}\n" if previous else ""),
        media_hint=MEDIA_HINTS.get(p.media, ""),
        language_name=language_name(p.language),
    )


def make_handlers(chain: LlmChain) -> dict[str, Any]:
    async def describe(ctx: JobContext) -> dict[str, Any]:
        params = DescribeParams(**ctx.params)
        count = len(params.scenes)
        ctx.progress(0.05, f"planning {count} scene(s)")
        answer, provider = await generate_structured(
            chain,
            messages(params.language, describe_prompt(ctx.params)),
            answer_model(count),
            temperature=0.7,
            max_tokens=max(4096, count * 400),
        )
        visuals: list[SceneVisual] = answer.scenes[:count]  # type: ignore[attr-defined]
        return {
            "scenes": [
                {"id": scene.id, **visual.model_dump()}
                for scene, visual in zip(params.scenes, visuals, strict=True)
            ],
            "provider": provider,
        }

    return {"storyboard.describe": describe}


def register_storyboard(queue: JobQueue, chain: LlmChain) -> None:
    for kind, handler in make_handlers(chain).items():
        queue.register(kind, handler, JobPool.CPU)
