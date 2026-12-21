// Step 8 of the web engine: suggestions of motion graphics from the script (overlays.suggest).
// Mirrors engine/storycut_engine/pipeline/overlays.py: same params, prompt and result.

import catalogData from "../../../../engine/storycut_engine/prompts/overlay_catalog.json";
import type { JobHandler } from "../jobQueue";
import { render } from "../prompts";
import { generateStructured, type LlmChain } from "../providers/llm";
import { MAX_SCENES_PER_JOB } from "./storyboard";
import { languageName, messages, toTopic, topicBlock } from "./writing";

const MAX_ANCHOR = 80;
const MAX_VALUE = 600;

export interface CatalogTemplate {
  id: string;
  kind: string;
  use: string;
  params: Record<string, string>;
  /** The graphics template it makes, when the entry is an alias (steps_list → bullet_list). */
  template?: string;
  /** Texts set by the entry itself, not by the model (the style of a list). */
  fixed?: Record<string, string>;
}

/** Templates the model may suggest, by id: their kind and texts. */
export const OVERLAY_CATALOG: Record<string, CatalogTemplate> = Object.fromEntries(
  (catalogData.templates as unknown as CatalogTemplate[]).map((t) => [t.id, t]),
);

export const catalogText = (): string =>
  Object.values(OVERLAY_CATALOG)
    .map((tpl) => {
      const texts = Object.entries(tpl.params)
        .map(([key, hint]) => `"${key}": ${hint}`)
        .join("; ");
      return `- ${tpl.id} (${tpl.kind}) — ${tpl.use}. Texts: ${texts}`;
    })
    .join("\n");

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value or "").split()). */
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");

interface SceneText {
  id: string;
  text: string;
}

function toScenes(value: unknown): SceneText[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SCENES_PER_JOB) {
    throw new Error(`scenes: 1–${MAX_SCENES_PER_JOB} scenes expected`);
  }
  return value.map((v) => {
    const s = isObj(v) ? v : {};
    const id = str(s.id);
    const text = str(s.text);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("scene id: invalid");
    if (!text || text.length > 3000) throw new Error("scene text: 1–3000 characters");
    return { id, text };
  });
}

/** A Short wants graphics in nearly every scene, big and simple (ADR 0089). */
export const SHORT_RULE =
  "\n- This is a vertical Short of under a minute: scenes last 1.5 to 3 seconds and the viewer must be held every second. Give a graphic to nearly every scene, as big and simple as possible: one number, one date, one place, one short term, or a list of at most 3 short items. Keep every text to a few words.";

export function suggestPrompt(params: Obj): string {
  const scenes = toScenes(params.scenes);
  return render("overlays", {
    topic: topicBlock(toTopic(params.topic ?? { title: "(untitled)" })),
    title: clean(params.title) || "(untitled)",
    genre: str(params.genre ?? "documentary").replace(/_/g, " "),
    style: str(params.style ?? "dramatic").replace(/_/g, " "),
    chapter_title: clean(params.chapter_title),
    count: scenes.length,
    scenes: scenes.map((s, i) => `${i + 1}. ${clean(s.text)}`).join("\n"),
    catalog: catalogText(),
    language_name: languageName(str(params.language || "en")),
    format_rule: params.format === "short" ? SHORT_RULE : "",
  });
}

/** A text of a template: lines kept (with their indent), blank lines and ends dropped. */
function textOf(value: unknown): string {
  if (typeof value === "boolean" || value == null) return "";
  const text = Array.isArray(value) ? value.map(textOf).join("\n") : String(value);
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim());
  if (lines.length === 1) return clean(lines[0]).slice(0, MAX_VALUE);
  return lines.join("\n").slice(0, MAX_VALUE);
}

function sceneNumber(value: unknown): number {
  if (typeof value === "number") return Number.isInteger(value) ? value : 0;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return 0;
}

export interface Suggestion {
  scene_id: string;
  kind: string;
  template_id: string;
  anchor: string;
  params: Record<string, string>;
}

/** Valid suggestions, at most one per scene (the first), in scene order. */
export function cleanSuggestions(items: unknown[], sceneIds: string[]): Suggestion[] {
  const byScene = new Map<number, Suggestion>();
  for (const item of items) {
    if (!isObj(item)) continue;
    const n = sceneNumber(item.scene);
    if (n < 1 || n > sceneIds.length || byScene.has(n)) continue;
    const templateId = clean(item.template).toLowerCase().replace(/[ -]/g, "_");
    const spec = OVERLAY_CATALOG[templateId];
    if (!spec) continue;
    const raw = isObj(item.params) ? item.params : {};
    const params = Object.fromEntries(Object.keys(spec.params).map((key) => [key, textOf(raw[key])]));
    if (!Object.values(params).some(Boolean)) continue;
    byScene.set(n, {
      scene_id: sceneIds[n - 1]!,
      kind: spec.kind,
      template_id: spec.template ?? templateId,
      anchor: clean(item.anchor).slice(0, MAX_ANCHOR),
      params: { ...params, ...spec.fixed },
    });
  }
  return [...byScene.keys()].sort((a, b) => a - b).map((n) => byScene.get(n)!);
}

const suggestAnswer = (value: unknown): unknown[] => {
  if (!isObj(value)) throw new Error("an object with overlays expected");
  return Array.isArray(value.overlays) ? value.overlays : [];
};

export function overlaysHandlers(chain: LlmChain): Record<string, JobHandler> {
  return {
    "overlays.suggest": async (ctx) => {
      const scenes = toScenes(ctx.params.scenes);
      const prompt = suggestPrompt(ctx.params);
      ctx.progress(0.05, `reading ${scenes.length} scene(s)`);
      const [items, provider] = await generateStructured(chain, messages(str(ctx.params.language || "en"), prompt), suggestAnswer, {
        temperature: 0.4,
        maxTokens: Math.max(2048, scenes.length * 200),
        signal: ctx.signal,
      });
      return { overlays: cleanSuggestions(items, scenes.map((s) => s.id)), provider };
    },
  };
}
