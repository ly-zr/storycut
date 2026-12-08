// Step 9 of the web engine: ambience beds (sfx.ambience / sfx.search / sfx.download).
// Mirrors engine/storycut_engine/pipeline/sfx.py: same params, prompt, ranking and results
// (ADR 0036). Freesound answers cross-origin requests, so the web version has the same source.

import catalog from "../../../../engine/storycut_engine/prompts/ambience.json";
import type { MediaCandidate } from "../../engine/types";
import { CancelledError, type JobHandler } from "../jobQueue";
import { generateStructured, ProviderError, type LlmChain } from "../providers/llm";
import { soundLicenseAllowed, type MediaProvider, type SearchRequest } from "../providers/media";
import { render } from "../prompts";
import type { KeyValueStore } from "../storage";
import { download, mediaKey, SceneSearch, toCandidate, type MediaSourceList, type SearchCache } from "./media";
import { measureBlob, type MusicFile } from "./music";
import { messages, toTopic, topicBlock } from "./writing";

/** Scenes of one chapter read by sfx.ambience (a 20-minute chapter). */
export const MAX_SCENES = 200;
export const MAX_BEDS = 6;
export const MAX_KINDS_PER_SEARCH = 30;
export const PER_KIND = 6;
const SEARCH_LIMIT = 30;
/** Recordings shorter than this repeat too often; longer ones are not needed. */
export const MIN_SOUND_S = 20;
export const MAX_SOUND_S = 900;
const DOWNLOAD_TRIES = 3;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");

export interface AmbienceKind {
  id: string;
  use: string;
  [source: string]: unknown;
}

export const KINDS: Record<string, AmbienceKind> = Object.fromEntries((catalog.kinds as AmbienceKind[]).map((k) => [k.id, k]));

export function queriesFor(source: string, kind: string): string[] {
  const value = KINDS[kind]?.[source];
  return Array.isArray(value) ? value.map(String) : [];
}

function number(value: unknown): number {
  if (typeof value === "number") return Number.isInteger(value) ? value : 0;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return 0;
}

const kindOf = (value: unknown): string => {
  const key = clean(value).toLowerCase().replace(/[ -]/g, "_");
  return key in KINDS ? key : "";
};

// -- sfx.ambience -----------------------------------------------------------------------------

interface SceneText {
  id: string;
  text: string;
}

function toScenes(value: unknown): SceneText[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SCENES) {
    throw new Error(`scenes: 1–${MAX_SCENES} scenes expected`);
  }
  return value.map((v) => {
    const s = isObj(v) ? v : {};
    const id = str(s.id);
    const text = str(s.text);
    if (!ID.test(id)) throw new Error("scene id: invalid");
    if (!text || text.length > 3000) throw new Error("scene text: 1–3000 characters");
    return { id, text };
  });
}

export interface AmbienceBedFound {
  from_scene_id: string;
  to_scene_id: string;
  kind: string;
}

/** Stretches of scenes with a known ambience, in order, not overlapping (the earlier wins). */
export function cleanBeds(items: unknown[], sceneIds: string[]): AmbienceBedFound[] {
  const count = sceneIds.length;
  const found: [number, number, string][] = [];
  for (const item of items) {
    if (!isObj(item)) continue;
    const kind = kindOf(item.kind);
    let first = number(item.from);
    let last = number(item.to) || first;
    if (first > last) [first, last] = [last, first];
    if (!kind || first < 1 || last > count) continue;
    found.push([first, last, kind]);
  }
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const kept: [number, number, string][] = [];
  for (const [first, last, kind] of found) {
    const prev = kept[kept.length - 1];
    if (prev && first <= prev[1]) continue;
    if (prev && prev[2] === kind && first === prev[1] + 1) {
      prev[1] = last;
      continue;
    }
    kept.push([first, last, kind]);
  }
  return kept.slice(0, MAX_BEDS).map(([a, b, kind]) => ({ from_scene_id: sceneIds[a - 1]!, to_scene_id: sceneIds[b - 1]!, kind }));
}

export function ambiencePrompt(params: Obj): string {
  const scenes = toScenes(params.scenes);
  return render("ambience", {
    topic: topicBlock(toTopic(params.topic ?? { title: "(untitled)" })),
    title: clean(params.title) || "(untitled)",
    genre: str(params.genre ?? "documentary").replace(/_/g, " "),
    style: str(params.style ?? "dramatic").replace(/_/g, " "),
    chapter_title: clean(params.chapter_title),
    count: scenes.length,
    scenes: scenes.map((s, i) => `${i + 1}. ${clean(s.text)}`).join("\n"),
    kinds: Object.values(KINDS)
      .map((k) => `- ${k.id} — ${k.use}`)
      .join("\n"),
    max_beds: MAX_BEDS,
  });
}

const bedsAnswer = (value: unknown): unknown[] => {
  if (!isObj(value)) throw new Error("an object with beds expected");
  return Array.isArray(value.beds) ? value.beds : [];
};

// -- sfx.search -------------------------------------------------------------------------------

interface KindNeed {
  kind: string;
  avoid: string[];
}

function toNeeds(value: unknown): KindNeed[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_KINDS_PER_SEARCH) {
    throw new Error(`kinds: 1–${MAX_KINDS_PER_SEARCH} kinds expected`);
  }
  return value.map((v) => {
    const k = isObj(v) ? v : {};
    const kind = str(k.kind);
    if (!ID.test(kind)) throw new Error("kind: invalid");
    const avoid = Array.isArray(k.avoid) ? k.avoid.map(String) : [];
    if (avoid.length > 500) throw new Error("kind avoid: at most 500");
    return { kind, avoid };
  });
}

/** Higher is better: relevance, then CC0 (no attribution needed) and length. */
export function soundScore(candidate: MediaCandidate, { queryIndex, sourceIndex }: { queryIndex: number; sourceIndex: number }): number {
  let value = -0.5 * candidate.rank - 3 * queryIndex - 1.5 * sourceIndex;
  if (candidate.license === "PD" || candidate.license === "CC0") value += 2;
  const length = candidate.duration_us ?? 0;
  if (length >= 60_000_000) value += 2;
  else if (length >= 30_000_000) value += 1;
  return value;
}

/** Finds and ranks recordings for a kind of ambience in the sound sources. */
export async function findSounds(search: SceneSearch, kind: string, want: number): Promise<MediaCandidate[]> {
  const sources = search.sources.filter(([p]) => p.kinds.includes("sound")) as [MediaProvider, string | null][];
  const scored = new Map<string, [number, MediaCandidate]>();
  const errors: string[] = [];
  for (const [sourceIndex, [provider, key]] of sources.entries()) {
    const id = provider.info.id;
    if (id in search.failed) continue;
    for (const [queryIndex, query] of queriesFor(id, kind).entries()) {
      const request: SearchRequest = { query, kind: "sound", limit: SEARCH_LIMIT, min_duration_s: MIN_SOUND_S, max_duration_s: MAX_SOUND_S };
      let found: MediaCandidate[];
      try {
        found = await search.ask(provider, key, request);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        errors.push(`${id}: ${error.kind} (${error.detail.slice(0, 120)})`);
        break;
      }
      for (const candidate of found) {
        if (scored.has(candidate.id) || !soundLicenseAllowed(candidate.license)) continue;
        scored.set(candidate.id, [soundScore(candidate, { queryIndex, sourceIndex }), candidate]);
      }
      if (scored.size >= want * 2) break;
    }
  }
  if (!scored.size && errors.length) throw new ProviderError("sfx", "unavailable", errors.slice(0, 6).join("; "));
  return [...scored.values()].sort((a, b) => b[0] - a[0]).map(([, c]) => c);
}

interface KindResult extends Obj {
  kind: string;
  candidates: MediaCandidate[];
  file: MusicFile | null;
  error: string | null;
}

export function sfxHandlers(
  chain: LlmChain,
  list: MediaSourceList,
  cache: SearchCache,
  store: KeyValueStore,
  fetchFn: typeof fetch,
  projectIdOf: (directory: string) => string,
  measure: (blob: Blob) => Promise<number | null> = measureBlob,
): Record<string, JobHandler> {
  const fetchSound = async (projectId: string, candidate: MediaCandidate, signal: AbortSignal): Promise<MusicFile> => {
    const file = await download(fetchFn, store, projectId, candidate, signal);
    const blob = await store.get<Blob>("media", mediaKey(projectId, file.path));
    return { ...file, loudness_lufs: blob ? await measure(blob) : null };
  };

  const ambience: JobHandler = async (ctx) => {
    const scenes = toScenes(ctx.params.scenes);
    const prompt = ambiencePrompt(ctx.params);
    ctx.progress(0.05, `reading ${scenes.length} scene(s)`);
    const [items, provider] = await generateStructured(chain, messages(str(ctx.params.language || "en"), prompt), bedsAnswer, {
      temperature: 0.3,
      maxTokens: 1024,
      signal: ctx.signal,
    });
    return { beds: cleanBeds(items, scenes.map((s) => s.id)), provider };
  };

  const search: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const needs = toNeeds(ctx.params.kinds);
    const perKind = Number(ctx.params.per_kind ?? PER_KIND);
    if (!Number.isInteger(perKind) || perKind < 1 || perKind > 24) throw new Error("per_kind: 1–24");
    const finder = new SceneSearch(list, cache, ctx.signal);
    if (!finder.sources.some(([p]) => p.kinds.includes("sound"))) {
      if ("freesound" in finder.skipped) throw new Error("Freesound needs a free API key — open Settings → AI providers → Media sources");
      throw new Error("no sound source is enabled — open Settings → AI providers");
    }
    const done: Record<string, KindResult> = { ...((ctx.checkpoint?.done as Record<string, KindResult>) ?? {}) };
    // A recording chosen for one kind is not chosen for another.
    const used = new Set(
      Object.values(done)
        .map((d) => d.file?.candidate_id)
        .filter((id): id is string => !!id),
    );
    const total = needs.length;
    for (const [index, need] of needs.entries()) {
      if (need.kind in done) continue;
      ctx.progress(index / total, `${need.kind} (${index + 1}/${total})`);
      const item: KindResult = { kind: need.kind, candidates: [], file: null, error: null };
      try {
        const ranked = await findSounds(finder, need.kind, perKind);
        const avoid = new Set([...need.avoid, ...used]);
        const order = [...ranked.filter((c) => !avoid.has(c.id)), ...ranked.filter((c) => avoid.has(c.id))];
        item.candidates = order.slice(0, perKind);
        if (!ranked.length) item.error = "nothing found";
        for (const candidate of order.slice(0, DOWNLOAD_TRIES)) {
          try {
            item.file = await fetchSound(projectId, candidate, ctx.signal);
          } catch (error) {
            if (!(error instanceof ProviderError)) throw error;
            console.warn(`Could not download ${candidate.id}:`, error.message);
            item.error = `${error.provider}: ${error.kind}: ${error.detail}`.slice(0, 500);
            continue;
          }
          item.error = null;
          used.add(candidate.id);
          break;
        }
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        item.error = `${error.provider}: ${error.kind}: ${error.detail}`.slice(0, 500);
      }
      if (ctx.signal.aborted) throw new CancelledError();
      done[need.kind] = item;
      await ctx.saveCheckpoint({ done });
    }
    ctx.progress(1, `${total} kind(s)`);
    return { items: needs.map((n) => done[n.kind]!), skipped: finder.skipped, failed: finder.failed };
  };

  const downloadOne: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const candidate = toCandidate(ctx.params.candidate);
    ctx.progress(0.1, candidate.provider);
    return fetchSound(projectId, candidate, ctx.signal);
  };

  return { "sfx.ambience": ambience, "sfx.search": search, "sfx.download": downloadOne };
}
