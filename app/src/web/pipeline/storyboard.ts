// Step 6 of the web engine: the storyboard (storyboard.describe).
// Mirrors engine/storycut_engine/pipeline/storyboard.py: same params, prompt and result.

import type { JobHandler } from "../jobQueue";
import { render } from "../prompts";
import { generateStructured, type LlmChain } from "../providers/llm";
import { languageName, messages, toTopic, topicBlock } from "./writing";

export const SHOT_TYPES = ["archive_photo", "painting", "footage", "map", "generated", "graphic"];
export const MOTIONS = ["ken_burns", "parallax", "static"];
export const MAX_SCENES_PER_JOB = 40;
const MAX_QUERIES = 4;
const MAX_ENTITIES = 3;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value or "").split()). */
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");

interface SceneText {
  id: string;
  text: string;
  duration_us: number;
}

function toScenes(value: unknown): SceneText[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SCENES_PER_JOB) {
    throw new Error(`scenes: 1–${MAX_SCENES_PER_JOB} scenes expected`);
  }
  return value.map((v) => {
    const s = isObj(v) ? v : {};
    const id = str(s.id);
    const text = str(s.text);
    const duration = Number(s.duration_us ?? 0);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("scene id: invalid");
    if (!text || text.length > 3000) throw new Error("scene text: 1–3000 characters");
    if (!Number.isInteger(duration) || duration < 0) throw new Error("scene duration_us: invalid");
    return { id, text, duration_us: duration };
  });
}

/** Integer math, as in Python: 6_449_999 µs → "6.4". */
export function seconds(durationUs: number): string {
  const tenths = Math.floor((durationUs + 50_000) / 100_000);
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

/** Moving or still pictures first (narration.media): a hint for the shot types and queries. */
export const MEDIA_HINTS: Record<string, string> = {
  video:
    "The channel prefers moving pictures: choose footage whenever real video of such a" +
    " scene can exist (nature, landscapes, cities, crowds, objects, work, weather," +
    " re-enactments, modern events), and write its search queries for stock video sites:" +
    " what moves in the frame and the scenery, not names. Keep painting, map and" +
    " archive_photo for what no camera could film.\n",
  photo: "The channel prefers still pictures: use footage only for events filmed on camera.\n",
};

export function describePrompt(params: Obj): string {
  const scenes = toScenes(params.scenes);
  const previous = clean(params.previous);
  return render("storyboard", {
    topic: topicBlock(toTopic(params.topic ?? { title: "(untitled)" })),
    title: clean(params.title) || "(untitled)",
    genre: str(params.genre ?? "documentary").replace(/_/g, " "),
    style: str(params.style ?? "dramatic").replace(/_/g, " "),
    chapter_title: clean(params.chapter_title),
    count: scenes.length,
    scenes: scenes.map((s, i) => `${i + 1}. [${seconds(s.duration_us)} s] ${clean(s.text)}`).join("\n"),
    previous: previous ? `The shot right before scene 1: ${previous}\n` : "",
    media_hint: params.media === "video" || params.media === "photo" ? MEDIA_HINTS[params.media]! : "",
    language_name: languageName(str(params.language || "en")),
  });
}

export interface SceneVisual {
  visual_description: string;
  search_queries: string[];
  /** Named people, monuments, buildings, events the frame must show (looked up in Wikidata). */
  entities: string[];
  image_prompt: string;
  shot_type: string;
  motion: string;
  camera: SceneCamera | null;
}

/** Camera directions of the AI director (ADR 0119), given only where the words point at a detail. */
export interface SceneCamera {
  move?: string;
  focus?: string;
  highlight?: boolean;
}
const CAMERA_MOVES = ["zoom_in", "zoom_out", "pan_left", "pan_right", "pan_up", "pan_down", "diagonal", "pan_zoom"];
const CAMERA_FOCUS = ["center", "left", "right", "top", "bottom", "top_left", "top_right", "bottom_left", "bottom_right"];

export function cleanCamera(value: unknown): SceneCamera | null {
  if (!isObj(value)) return null;
  const move = normalizedWord(value.move);
  const focus = normalizedWord(value.focus);
  const out: SceneCamera = {};
  if (CAMERA_MOVES.includes(move)) out.move = move;
  if (CAMERA_FOCUS.includes(focus)) out.focus = focus;
  if (value.highlight === true && out.focus) out.highlight = true;
  return Object.keys(out).length ? out : null;
}

const normalizedWord = (v: unknown) => clean(v).toLowerCase().replace(/[ -]/g, "_");

export function toSceneVisual(value: unknown): SceneVisual {
  const v = isObj(value) ? value : {};
  const description = clean(v.visual_description);
  if (!description) throw new Error("visual_description: required");
  const queries: string[] = [];
  for (const item of Array.isArray(v.search_queries) ? v.search_queries : [v.search_queries]) {
    const query = clean(item).slice(0, 100);
    if (query && !queries.some((q) => q.toLowerCase() === query.toLowerCase())) queries.push(query);
  }
  if (!queries.length) throw new Error("search_queries: at least one");
  const entities: string[] = [];
  for (const item of Array.isArray(v.entities) ? v.entities : v.entities ? [v.entities] : []) {
    const name = clean(item).slice(0, 80);
    if (name && !entities.some((n) => n.toLowerCase() === name.toLowerCase())) entities.push(name);
  }
  const shot = normalizedWord(v.shot_type);
  const motion = normalizedWord(v.motion);
  return {
    visual_description: description,
    search_queries: queries.slice(0, MAX_QUERIES),
    entities: entities.slice(0, MAX_ENTITIES),
    image_prompt: clean(v.image_prompt),
    shot_type: SHOT_TYPES.includes(shot) ? shot : "archive_photo",
    motion: MOTIONS.includes(motion) ? motion : "ken_burns",
    camera: cleanCamera(v.camera),
  };
}

export const storyboardAnswer = (count: number) => (value: unknown): SceneVisual[] => {
  const scenes = isObj(value) ? value.scenes : undefined;
  if (!Array.isArray(scenes) || scenes.length < count) throw new Error(`scenes: expected ${count} scenes`);
  return scenes.slice(0, count).map(toSceneVisual);
};

export function storyboardHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "storyboard.describe": async (ctx) => {
      const scenes = toScenes(ctx.params.scenes);
      const prompt = describePrompt(ctx.params);
      ctx.progress(0.05, `planning ${scenes.length} scene(s)`);
      const [visuals, provider] = await generateStructured(
        chain,
        messages(str(ctx.params.language || "en"), prompt),
        storyboardAnswer(scenes.length),
        { temperature: 0.7, maxTokens: Math.max(4096, scenes.length * 400), signal: ctx.signal },
      );
      return { scenes: scenes.map((s, i) => ({ id: s.id, ...visuals[i]! })), provider };
    },
  };
}
