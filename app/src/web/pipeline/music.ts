// Step 9 of the web engine: background music of the chapters (music.plan / music.moments /
// music.search / music.download). Mirrors engine/storycut_engine/pipeline/music.py: same params, prompt,
// ranking and results. The web version has only Wikimedia Commons recordings (Incompetech
// sends no CORS headers); loudness is measured here (ITU-R BS.1770), where the desktop uses
// FFmpeg's ebur128 filter.

import moodsData from "../../../../engine/storycut_engine/prompts/music_moods.json";
import type { MediaCandidate } from "../../engine/types";
import { CancelledError, type JobHandler } from "../jobQueue";
import { generateStructured, ProviderError, type LlmChain } from "../providers/llm";
import { musicLicenseAllowed, type MediaProvider, type SearchRequest } from "../providers/media";
import type { KeyValueStore } from "../storage";
import { download, mediaKey, SceneSearch, toCandidate, type DownloadedAsset, type MediaSourceList, type SearchCache } from "./media";
import { musicLine } from "../../lib/genres";
import { render } from "../prompts";
import { languageName, messages, toTopic, topicBlock } from "./writing";

export const MAX_CHAPTERS_PER_PLAN = 40;
export const MAX_CHAPTERS_PER_SEARCH = 20;
export const MAX_CHAPTER_TEXT = 4000;
export const PER_CHAPTER = 8;
const SEARCH_LIMIT = 20;
/** Pieces laid one after another to cover a long chapter. */
export const MAX_TRACKS = 4;
/** Neighbouring pieces overlap by this much (a crossfade), so each covers its length minus it. */
export const CROSSFADE_US = 3_000_000;
export const DEFAULT_MOOD = "calm";
export const DEFAULT_STYLE = "orchestral";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Scenes of one chapter read by music.moments (a 20-minute chapter). */
export const MAX_SCENES_PER_MOMENTS = 200;
const MOMENT_KINDS = ["swell", "pause"];
const MAX_ANCHOR = 80;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value or "").split()). */
const clean = (v: unknown): string => str(v || "").split(/\s+/).filter(Boolean).join(" ");

export interface MoodEntry {
  id: string;
  use: string;
  [source: string]: unknown;
}

export const MOODS: Record<string, MoodEntry> = Object.fromEntries((moodsData.moods as MoodEntry[]).map((m) => [m.id, m]));
export const STYLES: Record<string, MoodEntry> = Object.fromEntries((moodsData.styles as MoodEntry[]).map((m) => [m.id, m]));

/**
 * Search queries of a source for a mood in a style. A text query (Incompetech) joins the
 * mood's words with the style's; a list of queries (Wikimedia) of the style replaces the mood's.
 */
export function queriesFor(source: string, mood: string, style: string): string[] {
  const m = MOODS[mood] ?? MOODS[DEFAULT_MOOD]!;
  const s = STYLES[style] ?? STYLES[DEFAULT_STYLE]!;
  const own = m[source];
  const extra = s[source];
  if (typeof own === "string" || typeof extra === "string") {
    const words = [own, extra].filter((w): w is string => typeof w === "string").join(" ");
    return words ? [words] : [];
  }
  if (Array.isArray(extra)) return extra.map(String);
  return Array.isArray(own) ? own.map(String) : [];
}

// -- music.plan -------------------------------------------------------------------------------

interface ChapterText {
  id: string;
  title: string;
  text: string;
}

function toChapters(value: unknown): ChapterText[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CHAPTERS_PER_PLAN) {
    throw new Error(`chapters: 1–${MAX_CHAPTERS_PER_PLAN} chapters expected`);
  }
  return value.map((v) => {
    const c = isObj(v) ? v : {};
    const id = str(c.id);
    if (!ID.test(id)) throw new Error("chapter id: invalid");
    const text = str(c.text);
    if (text.length > MAX_CHAPTER_TEXT) throw new Error(`chapter text: at most ${MAX_CHAPTER_TEXT} characters`);
    return { id, title: str(c.title), text };
  });
}

const catalogLines = (items: Record<string, MoodEntry>): string =>
  Object.values(items)
    .map((item) => `- ${item.id} — ${item.use}`)
    .join("\n");

export function planPrompt(params: Obj): string {
  const chapters = toChapters(params.chapters);
  return render("music", {
    topic: topicBlock(toTopic(params.topic ?? { title: "(untitled)" })),
    title: clean(params.title) || "(untitled)",
    genre: str(params.genre ?? "documentary").replace(/_/g, " "),
    style: str(params.style ?? "dramatic").replace(/_/g, " "),
    genre_music: musicLine(str(params.genre ?? "documentary")),
    chapters: chapters.map((c, i) => `${i + 1}. ${clean(c.title) || "(untitled)"}: ${clean(c.text)}`).join("\n"),
    moods: catalogLines(MOODS),
    styles: catalogLines(STYLES),
    language_name: languageName(str(params.language || "en")),
  });
}

function number(value: unknown): number {
  if (typeof value === "number") return Number.isInteger(value) ? value : 0;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return 0;
}

const choice = (value: unknown, known: Record<string, unknown>): string => {
  const key = clean(value).toLowerCase().replace(/[ -]/g, "_");
  return key in known ? key : "";
};

export interface ChapterPlan {
  chapter_id: string;
  mood: string;
  style: string;
}

/** A mood and a style for every chapter, in order; what the model missed gets defaults. */
export function cleanPlan(items: unknown[], chapterIds: string[]): ChapterPlan[] {
  const given = new Map<number, [string, string]>();
  for (const item of items) {
    if (!isObj(item)) continue;
    const n = number(item.chapter);
    if (n < 1 || n > chapterIds.length || given.has(n)) continue;
    given.set(n, [choice(item.mood, MOODS), choice(item.style, STYLES)]);
  }
  const firstStyle =
    [...given.keys()]
      .sort((a, b) => a - b)
      .map((n) => given.get(n)![1])
      .find(Boolean) ?? DEFAULT_STYLE;
  return chapterIds.map((id, i) => {
    const [mood, style] = given.get(i + 1) ?? ["", ""];
    return { chapter_id: id, mood: mood || DEFAULT_MOOD, style: style || firstStyle };
  });
}

const planAnswer = (value: unknown): unknown[] => {
  if (!isObj(value)) throw new Error("an object with chapters expected");
  return Array.isArray(value.chapters) ? value.chapters : [];
};

// -- music.moments ----------------------------------------------------------------------------

interface SceneText {
  id: string;
  text: string;
}

function toScenes(value: unknown): SceneText[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SCENES_PER_MOMENTS) {
    throw new Error(`scenes: 1–${MAX_SCENES_PER_MOMENTS} scenes expected`);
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

export function momentsPrompt(params: Obj): string {
  const scenes = toScenes(params.scenes);
  return render("music_moments", {
    topic: topicBlock(toTopic(params.topic ?? { title: "(untitled)" })),
    title: clean(params.title) || "(untitled)",
    genre: str(params.genre ?? "documentary").replace(/_/g, " "),
    style: str(params.style ?? "dramatic").replace(/_/g, " "),
    chapter_title: clean(params.chapter_title),
    count: scenes.length,
    scenes: scenes.map((s, i) => `${i + 1}. ${clean(s.text)}`).join("\n"),
  });
}

export interface MusicMomentFound {
  scene_id: string;
  kind: string;
  anchor: string;
}

/** At most one swell and one pause, in different scenes, in scene order. */
export function cleanMoments(items: unknown[], sceneIds: string[]): MusicMomentFound[] {
  const chosen = new Map<string, [number, string]>();
  for (const item of items) {
    if (!isObj(item)) continue;
    const kind = clean(item.kind).toLowerCase();
    const n = number(item.scene);
    if (!MOMENT_KINDS.includes(kind) || chosen.has(kind) || n < 1 || n > sceneIds.length) continue;
    if ([...chosen.values()].some(([m]) => m === n)) continue;
    chosen.set(kind, [n, clean(item.anchor).slice(0, MAX_ANCHOR)]);
  }
  return [...chosen.entries()]
    .sort((a, b) => a[1][0] - b[1][0] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([kind, [n, anchor]]) => ({ scene_id: sceneIds[n - 1]!, kind, anchor }));
}

const momentsAnswer = (value: unknown): unknown[] => {
  if (!isObj(value)) throw new Error("an object with moments expected");
  return Array.isArray(value.moments) ? value.moments : [];
};

// -- loudness ---------------------------------------------------------------------------------

/** K-weighting of ITU-R BS.1770 at 48 kHz: a high shelf (b0 b1 b2 a1 a2)… */
const SHELF = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585] as const;
/** …then a high pass. */
const HIGH_PASS = [1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621] as const;

/**
 * Integrated loudness (LUFS) of 48 kHz audio: K-weighted mean square of 400 ms blocks every
 * 100 ms, gated at -70 LUFS and 10 LU under the mean. Null for silence or under 400 ms.
 */
export function integratedLoudness(channels: Float32Array[], rate = 48000): number | null {
  const hop = Math.round(rate / 10);
  const length = Math.min(...channels.map((c) => c.length));
  const segments = Math.floor(length / hop);
  if (!channels.length || segments < 4) return null;
  // Squares of the filtered samples, summed over channels, per 100 ms.
  const sums = new Float64Array(segments);
  for (const channel of channels) {
    const [b0, b1, b2, a1, a2] = SHELF;
    const [c0, c1, c2, d1, d2] = HIGH_PASS;
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    let u1 = 0;
    let u2 = 0;
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < segments * hop; i++) {
      const x = channel[i]!;
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      const z = c0 * y + c1 * u1 + c2 * u2 - d1 * z1 - d2 * z2;
      u2 = u1;
      u1 = y;
      z2 = z1;
      z1 = z;
      sums[Math.floor(i / hop)]! += z * z;
    }
  }
  const blockLength = 4 * hop;
  const powers: number[] = [];
  for (let j = 0; j + 4 <= segments; j++) powers.push((sums[j]! + sums[j + 1]! + sums[j + 2]! + sums[j + 3]!) / blockLength);
  const loudness = (p: number) => -0.691 + 10 * Math.log10(p);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const absolute = powers.filter((p) => p > 0 && loudness(p) > -70);
  if (!absolute.length) return null;
  const relative = loudness(mean(absolute)) - 10;
  const gated = absolute.filter((p) => loudness(p) > relative);
  return gated.length ? loudness(mean(gated)) : null;
}

/** Decodes a file at 48 kHz (stereo) in the page and measures it; null where it cannot. */
export async function measureBlob(blob: Blob): Promise<number | null> {
  if (typeof OfflineAudioContext === "undefined") return null;
  try {
    const context = new OfflineAudioContext(2, 1, 48000);
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    return integratedLoudness(channels, buffer.sampleRate);
  } catch (error) {
    console.warn("Could not measure the loudness:", error);
    return null;
  }
}

// -- music.search -----------------------------------------------------------------------------

interface ChapterNeed {
  id: string;
  mood: string;
  style: string;
  duration_us: number;
  avoid: string[];
}

function toNeeds(value: unknown): ChapterNeed[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CHAPTERS_PER_SEARCH) {
    throw new Error(`chapters: 1–${MAX_CHAPTERS_PER_SEARCH} chapters expected`);
  }
  return value.map((v) => {
    const c = isObj(v) ? v : {};
    const id = str(c.id);
    if (!ID.test(id)) throw new Error("chapter id: invalid");
    const duration = c.duration_us ?? 0;
    if (!Number.isInteger(duration) || (duration as number) < 0) throw new Error("chapter duration_us: integer ≥ 0");
    const avoid = Array.isArray(c.avoid) ? c.avoid.map(String) : [];
    if (avoid.length > 500) throw new Error("chapter avoid: at most 500");
    return {
      id,
      mood: typeof c.mood === "string" ? c.mood : DEFAULT_MOOD,
      style: typeof c.style === "string" ? c.style : DEFAULT_STYLE,
      duration_us: duration as number,
      avoid,
    };
  });
}

/** Higher is better: relevance, then public domain (fewer Content ID claims) and length. */
export function musicScore(candidate: MediaCandidate, { queryIndex, sourceIndex, needUs }: { queryIndex: number; sourceIndex: number; needUs: number }): number {
  let value = -0.5 * candidate.rank - 3 * queryIndex - 1.5 * sourceIndex;
  if (candidate.license === "PD" || candidate.license === "CC0") value += 2;
  const length = candidate.duration_us ?? 0;
  if (length >= 120_000_000) value += 2;
  if (needUs && length >= needUs) value += 1;
  return value;
}

/** Pieces to lay one after another until the chapter is covered; unused pieces first. */
export function pick(ranked: MediaCandidate[], needUs: number, avoid: Set<string>): MediaCandidate[] {
  const order = [...ranked.filter((c) => !avoid.has(c.id)), ...ranked.filter((c) => avoid.has(c.id))];
  const chosen: MediaCandidate[] = [];
  let covered = 0;
  for (const candidate of order) {
    if (chosen.length && covered >= needUs) break;
    if (chosen.length >= MAX_TRACKS) break;
    chosen.push(candidate);
    covered += Math.max(0, (candidate.duration_us ?? 0) - CROSSFADE_US);
  }
  return chosen;
}

/** Finds and ranks pieces for a mood in the music sources. */
export async function findMusic(search: SceneSearch, need: ChapterNeed, want: number): Promise<MediaCandidate[]> {
  const sources = search.sources.filter(([p]) => p.kinds.includes("audio")) as [MediaProvider, string | null][];
  const scored = new Map<string, [number, MediaCandidate]>();
  const errors: string[] = [];
  for (const [sourceIndex, [provider, key]] of sources.entries()) {
    const id = provider.info.id;
    if (id in search.failed) continue;
    for (const [queryIndex, query] of queriesFor(id, need.mood, need.style).entries()) {
      const request: SearchRequest = { query, kind: "audio", limit: SEARCH_LIMIT };
      let found: MediaCandidate[];
      try {
        found = await search.ask(provider, key, request);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        errors.push(`${id}: ${error.kind} (${error.detail.slice(0, 120)})`);
        break;
      }
      for (const candidate of found) {
        if (scored.has(candidate.id) || !musicLicenseAllowed(candidate.license)) continue;
        scored.set(candidate.id, [musicScore(candidate, { queryIndex, sourceIndex, needUs: need.duration_us }), candidate]);
      }
      if (scored.size >= want * 2) break;
    }
  }
  if (!scored.size && errors.length) throw new ProviderError("music", "unavailable", errors.slice(0, 6).join("; "));
  return [...scored.values()].sort((a, b) => b[0] - a[0]).map(([, c]) => c);
}

export interface MusicFile extends DownloadedAsset {
  loudness_lufs: number | null;
}

interface ChapterResult extends Obj {
  id: string;
  candidates: MediaCandidate[];
  tracks: MusicFile[];
  error: string | null;
}

export function musicHandlers(
  chain: LlmChain,
  list: MediaSourceList,
  cache: SearchCache,
  store: KeyValueStore,
  fetchFn: typeof fetch,
  projectIdOf: (directory: string) => string,
  measure: (blob: Blob) => Promise<number | null> = measureBlob,
): Record<string, JobHandler> {
  const fetchTrack = async (projectId: string, candidate: MediaCandidate, signal: AbortSignal): Promise<MusicFile> => {
    const file = await download(fetchFn, store, projectId, candidate, signal);
    const blob = await store.get<Blob>("media", mediaKey(projectId, file.path));
    return { ...file, loudness_lufs: blob ? await measure(blob) : null };
  };

  const plan: JobHandler = async (ctx) => {
    const chapters = toChapters(ctx.params.chapters);
    const prompt = planPrompt(ctx.params);
    ctx.progress(0.05, `reading ${chapters.length} chapter(s)`);
    const [items, provider] = await generateStructured(chain, messages(str(ctx.params.language || "en"), prompt), planAnswer, {
      temperature: 0.4,
      maxTokens: Math.max(1024, chapters.length * 60),
      signal: ctx.signal,
    });
    return { chapters: cleanPlan(items, chapters.map((c) => c.id)), provider };
  };

  const findMoments: JobHandler = async (ctx) => {
    const scenes = toScenes(ctx.params.scenes);
    const prompt = momentsPrompt(ctx.params);
    ctx.progress(0.05, `reading ${scenes.length} scene(s)`);
    const [items, provider] = await generateStructured(chain, messages(str(ctx.params.language || "en"), prompt), momentsAnswer, {
      temperature: 0.3,
      maxTokens: 1024,
      signal: ctx.signal,
    });
    return { moments: cleanMoments(items, scenes.map((s) => s.id)), provider };
  };

  const search: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const needs = toNeeds(ctx.params.chapters);
    const perChapter = Number(ctx.params.per_chapter ?? PER_CHAPTER);
    if (!Number.isInteger(perChapter) || perChapter < 1 || perChapter > 24) throw new Error("per_chapter: 1–24");
    const finder = new SceneSearch(list, cache, ctx.signal);
    if (!finder.sources.some(([p]) => p.kinds.includes("audio"))) {
      throw new Error("no music source is enabled — open Settings → AI providers");
    }
    const done: Record<string, ChapterResult> = { ...((ctx.checkpoint?.done as Record<string, ChapterResult>) ?? {}) };
    // Pieces chosen earlier in this job are not repeated in the following chapters.
    const used = new Set(Object.values(done).flatMap((d) => d.tracks.map((t) => t.candidate_id)));
    const total = needs.length;
    for (const [index, need] of needs.entries()) {
      if (need.id in done) continue;
      ctx.progress(index / total, `chapter ${index + 1}/${total}`);
      const item: ChapterResult = { id: need.id, candidates: [], tracks: [], error: null };
      try {
        const ranked = await findMusic(finder, need, perChapter);
        const chosen = pick(ranked, need.duration_us, new Set([...need.avoid, ...used]));
        const shown = [...chosen, ...ranked.filter((c) => !chosen.includes(c))];
        item.candidates = shown.slice(0, Math.max(perChapter, chosen.length));
        if (!ranked.length) item.error = "nothing found";
        for (const candidate of chosen) {
          try {
            item.tracks.push(await fetchTrack(projectId, candidate, ctx.signal));
            used.add(candidate.id);
          } catch (error) {
            if (!(error instanceof ProviderError)) throw error;
            console.warn(`Could not download ${candidate.id}:`, error.message);
            item.error = `${error.provider}: ${error.kind}: ${error.detail}`.slice(0, 500);
          }
          if (ctx.signal.aborted) throw new CancelledError();
        }
        if (item.tracks.length) item.error = null;
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        item.error = `${error.provider}: ${error.kind}: ${error.detail}`.slice(0, 500);
      }
      if (ctx.signal.aborted) throw new CancelledError();
      done[need.id] = item;
      await ctx.saveCheckpoint({ done });
    }
    ctx.progress(1, `${total} chapter(s)`);
    return { items: needs.map((n) => done[n.id]!), skipped: finder.skipped, failed: finder.failed };
  };

  const downloadOne: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const candidate = toCandidate(ctx.params.candidate);
    ctx.progress(0.1, candidate.provider);
    return fetchTrack(projectId, candidate, ctx.signal);
  };

  return { "music.plan": plan, "music.moments": findMoments, "music.search": search, "music.download": downloadOne };
}
