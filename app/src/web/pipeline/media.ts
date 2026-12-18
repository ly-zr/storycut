// Step 7 of the web engine: visuals from archives and stocks (media.search / media.download).
// Mirrors engine/storycut_engine/pipeline/media.py: same params, ranking and results. Files go
// into the "media" collection under "<project id>/media/<name>", the web twin of the project
// folder; answers of sources are cached for a day in the "cache" collection. With a ranker on
// (CLIP, ADR 0050) the best candidates are ranked again by what their previews show.

import { lookup, namesIt, type Entity } from "../providers/wikidata";
import type { MediaCandidate } from "../../engine/types";
import { CancelledError, type JobHandler } from "../jobQueue";
import { ProviderError } from "../providers/llm";
import { licenseAllowed, wikimedia, wikimediaFiles, type MediaKind, type MediaProvider, type SearchRequest } from "../providers/media";
import { dot, unit, type Ranker, type RankerList } from "../providers/ranking";
import type { KeyValueStore } from "../storage";

export const MEDIA_DIR = "media";
export const CACHE_TTL_S = 24 * 3600;
export const PER_SCENE = 3;
const SEARCH_LIMIT = 20;
const MIN_WIDTH = 640;
const MAX_SCENES = 50;
export const MAX_BYTES: Record<MediaKind, number> = { image: 40 * 1024 * 1024, video: 400 * 1024 * 1024, audio: 80 * 1024 * 1024 };
export const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
};
/** Some servers send files as "application/octet-stream": the name tells then. */
const URL_EXTENSIONS: Partial<Record<MediaKind, string[]>> = { audio: ["mp3", "ogg"], video: ["mp4"] };

/** The extension of the download URL, if it is a known one for the candidate's kind. */
export function urlExtension(candidate: MediaCandidate): string | null {
  const name = candidate.download_url.split("?")[0]!.split("/").pop()!.toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  return (URL_EXTENSIONS[candidate.kind] ?? []).includes(ext) ? ext : null;
}
/** Kinds of media to look for, in order, by kind of shot. */
const KINDS_FOR_SHOT: Record<string, MediaKind[]> = { footage: ["video", "image"] };
/** Shots that are pictures by nature: no video is looked for them even when video is preferred. */
const STILL_SHOTS = new Set(["painting", "map", "graphic"]);
/** Extra points of a video when the project prefers video (narration.media = "video"). */
export const VIDEO_BONUS = 12;
export type MediaPreference = "video" | "mixed" | "photo";

/** Kinds of media to look for, in order: the project's preference changes the shot's own. */
export function kindsFor(shotType: string, prefer: MediaPreference = "mixed"): MediaKind[] {
  if (prefer === "video") return STILL_SHOTS.has(shotType) ? ["image"] : ["video", "image"];
  if (prefer === "photo") return shotType === "footage" ? ["image", "video"] : ["image"];
  return KINDS_FOR_SHOT[shotType] ?? ["image"];
}

type Obj = Record<string, unknown>;
type Fetch = typeof fetch;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The usable media sources of the user's settings, in order, and why others are skipped. */
export interface MediaSourceList {
  usable(): { sources: [MediaProvider, string | null][]; skipped: Record<string, string> };
}

// -- search cache ---------------------------------------------------------------------------
interface CachedAnswer {
  saved_at: number;
  items: MediaCandidate[];
}

export class SearchCache {
  constructor(
    private readonly store: KeyValueStore,
    private readonly ttlS = CACHE_TTL_S,
    private readonly now: () => number = () => Date.now() / 1000,
  ) {}

  private key(provider: string, request: SearchRequest): string {
    let key = `media:${provider}|${request.kind}|${request.limit}|${request.query.trim().toLowerCase()}`;
    if (request.min_duration_s != null || request.max_duration_s != null) {
      key += `|${request.min_duration_s ?? "None"}|${request.max_duration_s ?? "None"}`;
    }
    return key;
  }

  async get(provider: string, request: SearchRequest): Promise<MediaCandidate[] | null> {
    const data = await this.store.get<CachedAnswer>("cache", this.key(provider, request)).catch(() => undefined);
    if (!data || !Array.isArray(data.items) || this.now() - data.saved_at > this.ttlS) return null;
    return data.items;
  }

  async put(provider: string, request: SearchRequest, items: MediaCandidate[]): Promise<void> {
    await this.store.put<CachedAnswer>("cache", this.key(provider, request), { saved_at: this.now(), items });
  }

  /** Drops expired answers, so the cache does not grow without end. */
  async prune(): Promise<void> {
    for (const [key, value] of await this.store.entries<CachedAnswer>("cache", "media:")) {
      if (this.now() - (value?.saved_at ?? 0) > this.ttlS) await this.store.delete("cache", key);
    }
  }
}

// -- ranking --------------------------------------------------------------------------------
/** Higher is better: relevance first, then 16:9 landscape, resolution and license. */
export function score(
  candidate: MediaCandidate,
  { queryIndex, sourceIndex, preferred, bonus = 3, vertical = false }: { queryIndex: number; sourceIndex: number; preferred: MediaKind; bonus?: number; vertical?: boolean },
): number {
  let value = -candidate.rank - 3 * queryIndex - 1.5 * sourceIndex;
  // Unknown size (museum APIs, ADR 0047): neither a bonus nor a penalty for shape and size.
  if (candidate.width && candidate.height && vertical) {
    // A Short (ADR 0087) wants tall pictures; wide ones are cropped and lose detail.
    const ratio = candidate.width / candidate.height;
    if (ratio <= 0.8) value += 4;
    else if (ratio <= 1.05) value += 1;
    else if (ratio > 2.0) value -= 3;
    if (candidate.height >= 1920) value += 3;
    else if (candidate.height >= 1280) value += 1;
    else if (candidate.height < 1000) value -= 3;
  } else if (candidate.width && candidate.height) {
    const ratio = candidate.width / candidate.height;
    if (ratio >= 1.3 && ratio <= 2.0) value += 4;
    else if (ratio >= 1.0) value += 1;
    else value -= 4;
    if (candidate.width >= 1920) value += 3;
    else if (candidate.width >= 1280) value += 1;
    else if (candidate.width < 1000) value -= 3;
  }
  if (candidate.license === "PD" || candidate.license === "CC0") value += 2;
  if (candidate.kind === preferred) value += bonus;
  return value;
}

// -- ranking by meaning (CLIP, ADR 0050) ------------------------------------------------------
// Candidates whose previews are compared. The desktop engine compares 16; in the browser CLIP
// runs in WebAssembly next to the interface, so fewer keep the page responsive.
const CLIP_TOP = 8;
export const CLIP_WEIGHT = 100; // points per unit of cosine similarity above the scene's mean
const RANK_RELIEF = 0.7; // share of the provider's own rank penalty that CLIP replaces
const THUMB_MAX_BYTES = 6 * 1024 * 1024;
const THUMB_CONCURRENCY = 6;
const EMBEDDINGS_KEPT = 20_000;

/** Whether most letters are Latin: the English CLIP model does not read other scripts. */
export function latinText(text: string): boolean {
  const letters = [...text].filter((c) => /\p{L}/u.test(c));
  return letters.length > 0 && letters.filter((c) => c <= "\u024f").length >= 0.7 * letters.length;
}

/** English texts the pictures of a scene are compared with: its shot, else its queries. */
export function matchTexts(scene: SceneQuery): string[] {
  let texts = scene.describe.map((t) => t.trim()).filter((t) => t && latinText(t));
  if (!texts.length) texts = scene.queries.map((q) => q.trim()).filter((q) => q && latinText(q));
  // A shot of a named thing is compared with a text that has its name (ADR 0093).
  const names = (scene.entities ?? []).filter(latinText);
  if (names.length) {
    const joined = names.join(", ");
    const named = names.map((n) => n.toLowerCase());
    texts = texts.map((t) => (named.some((n) => t.toLowerCase().includes(n)) ? t : `${joined}: ${t}`));
    if (!texts.length) texts = [joined];
  }
  return texts.slice(0, 4);
}

/** Stock sites caption pictures loosely: one of them must name a scene's entity (ADR 0093). */
export const STOCK_SOURCES = new Set(["pexels", "pixabay"]);
/** Points that put an entity's own pictures (Wikidata) and its Commons category first. */
const ENTITY_IMAGE_BONUS = 40;
const ENTITY_CATEGORY_BONUS = 20;

// A candidate CLIP checked is dropped, not offered, when it does not show the scene:
// below an absolute floor (unrelated pictures sit near 0.15–0.20) or far behind the best one.
export const CLIP_FLOOR = 0.2;
export const CLIP_BEHIND = 0.06;

/** Whether a checked candidate is close enough to the scene to be offered at all. */
export const fitsScene = (similarity: number, best: number) => similarity >= CLIP_FLOOR && similarity >= best - CLIP_BEHIND;

/** A candidate's score after CLIP: what it sees replaces most of the source's own order. */
export const clipValue = (value: number, candidate: MediaCandidate, similarity: number, mean: number) =>
  value + RANK_RELIEF * candidate.rank + CLIP_WEIGHT * (similarity - mean);

export const unknownSize = (c: MediaCandidate) => c.kind === "image" && c.width === 0 && c.height === 0;

export const usable = (c: MediaCandidate) => licenseAllowed(c.license) && (c.width >= MIN_WIDTH || unknownSize(c));

/** Pixel size of a downloaded picture, [0, 0] if the browser cannot read it. */
export async function imageSize(blob: Blob): Promise<[number, number]> {
  if (typeof createImageBitmap !== "function") return [0, 0];
  try {
    const bitmap = await createImageBitmap(blob);
    const size: [number, number] = [bitmap.width, bitmap.height];
    bitmap.close();
    return size;
  } catch {
    return [0, 0];
  }
}

// -- download -------------------------------------------------------------------------------
export function fileStem(candidateId: string): string {
  return candidateId.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "media";
}

/** A project media file in browser storage: the key of "<project folder>/<path>". */
export const mediaKey = (projectId: string, path: string) => `${projectId}/${path}`;

export interface DownloadedAsset extends Obj {
  candidate_id: string;
  path: string;
  kind: MediaKind;
  width: number;
  height: number;
  duration_us: number | null;
}

async function readLimited(response: Response, limit: number, provider: string, signal?: AbortSignal): Promise<Blob> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > limit) throw new ProviderError(provider, "bad_response", `file is over ${limit >> 20} MB`);
  if (!response.body) return response.blob();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    if (signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      throw new CancelledError();
    }
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError(provider, "bad_response", `file is over ${limit >> 20} MB`);
    }
    chunks.push(value);
  }
  return new Blob(chunks as BlobPart[]);
}

/** Downloads a candidate into the project's media (once) and returns its asset fields. */
export async function download(
  fetchFn: typeof fetch,
  store: KeyValueStore,
  projectId: string,
  candidate: MediaCandidate,
  signal?: AbortSignal,
): Promise<DownloadedAsset> {
  const stem = fileStem(candidate.id);
  const prefix = mediaKey(projectId, `${MEDIA_DIR}/${stem}.`);
  const existing = (await store.keys("media", prefix))[0];
  let path: string;
  if (existing) {
    path = existing.slice(projectId.length + 1);
  } else {
    let response: Response;
    try {
      // No referrer and no cookies: stocks and archives get nothing about the page.
      response = await fetchFn(candidate.download_url, { signal, referrerPolicy: "no-referrer", credentials: "omit" });
    } catch (error) {
      if (signal?.aborted) throw new CancelledError();
      // A CORS refusal looks the same as a network failure.
      throw new ProviderError(candidate.provider, "unavailable", `download failed: ${String(error)}`);
    }
    if (response.status !== 200) {
      throw new ProviderError(candidate.provider, "unavailable", `download failed: HTTP ${response.status}`);
    }
    let mediaType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    let ext = EXTENSIONS[mediaType];
    if (!ext && (mediaType === "application/octet-stream" || mediaType === "")) {
      ext = urlExtension(candidate) ?? undefined;
      if (ext) mediaType = `${candidate.kind}/${ext === "mp3" ? "mpeg" : ext}`;
    }
    if (!ext || !mediaType.startsWith(candidate.kind)) {
      throw new ProviderError(candidate.provider, "bad_response", `unexpected file type: ${mediaType}`);
    }
    const blob = await readLimited(response, MAX_BYTES[candidate.kind], candidate.provider, signal);
    if (blob.size === 0) throw new ProviderError(candidate.provider, "bad_response", "empty file");
    path = `${MEDIA_DIR}/${stem}.${ext}`;
    await store.put("media", mediaKey(projectId, path), new Blob([blob], { type: mediaType }));
  }
  let { width, height } = candidate;
  if (unknownSize(candidate)) {
    const blob = await store.get<Blob>("media", mediaKey(projectId, path));
    if (blob) [width, height] = await imageSize(blob);
  }
  return {
    candidate_id: candidate.id,
    path,
    kind: candidate.kind,
    width,
    height,
    duration_us: candidate.duration_us,
  };
}

// -- params ---------------------------------------------------------------------------------
export interface SceneQuery {
  id: string;
  queries: string[];
  shot_type: string;
  /** The project's choice between moving and still pictures (narration.media). */
  prefer?: MediaPreference;
  avoid: string[];
  /** English texts of the shot (the image prompt, ADR 0050) its pictures are compared with. */
  describe: string[];
  /** "More" (ADR 0091): candidates already shown, left out of the answer altogether. */
  exclude?: string[];
  /** Named people, monuments, buildings, events of the shot (Wikidata, ADR 0093). */
  entities?: string[];
}

function toScene(value: unknown): SceneQuery {
  const s = isObj(value) ? value : {};
  const id = String(s.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("scene id: invalid");
  const queries = Array.isArray(s.queries) ? s.queries.map(String) : [];
  if (queries.length < 1 || queries.length > 6) throw new Error("scene queries: 1–6 expected");
  const avoid = Array.isArray(s.avoid) ? s.avoid.map(String) : [];
  if (avoid.length > 500) throw new Error("scene avoid: at most 500");
  const describe = Array.isArray(s.describe) ? s.describe.map(String) : [];
  if (describe.length > 4) throw new Error("scene describe: at most 4");
  const prefer: MediaPreference = s.prefer === "video" || s.prefer === "photo" ? s.prefer : "mixed";
  const exclude = Array.isArray(s.exclude) ? s.exclude.map(String) : [];
  if (exclude.length > 1000) throw new Error("scene exclude: at most 1000");
  const entities = Array.isArray(s.entities) ? s.entities.map(String).filter((e) => e.trim()) : [];
  if (entities.length > 3) throw new Error("scene entities: at most 3");
  return { id, queries, shot_type: typeof s.shot_type === "string" ? s.shot_type : "archive_photo", prefer, avoid, describe, exclude, entities };
}

export function toCandidate(value: unknown): MediaCandidate {
  if (!isObj(value)) throw new Error("candidate: object expected");
  for (const field of ["id", "provider", "page_url", "thumb_url", "download_url", "license"]) {
    if (typeof value[field] !== "string") throw new Error(`candidate ${field}: string expected`);
  }
  if (value.kind !== "image" && value.kind !== "video" && value.kind !== "audio") throw new Error("candidate kind: image, video or audio");
  if (!Number.isInteger(value.width) || !Number.isInteger(value.height)) throw new Error("candidate size: integers expected");
  return {
    title: "",
    duration_us: null,
    author: "",
    license_url: null,
    attribution: "",
    rank: 0,
    tags: [],
    ...value,
  } as unknown as MediaCandidate;
}

// -- search ---------------------------------------------------------------------------------
/** Finds and ranks candidates for scenes; remembers sources that failed in this job. */
export class SceneSearch {
  readonly sources: [MediaProvider, string | null][];
  readonly skipped: Record<string, string>;
  readonly failed: Record<string, string> = {};
  rankingError: string | null = null;

  constructor(
    list: MediaSourceList,
    private readonly cache: SearchCache,
    private readonly signal?: AbortSignal,
    private ranker: Ranker | null = null,
    private readonly fetchFn: Fetch | null = null,
    /** Preview vectors by candidate id (null: the preview could not be read). */
    private readonly embeddings: Map<string, Float32Array | null> = new Map(),
  ) {
    const { sources, skipped } = list.usable();
    this.sources = sources;
    this.skipped = skipped;
  }

  /** Wikidata answers by name, for the whole job (scenes repeat their people). */
  private readonly entities = new Map<string, Entity>();

  /** The scene's named things in Wikidata; those it does not know are left out. */
  async resolve(names: string[]): Promise<Entity[]> {
    if (!this.fetchFn) return [];
    const out: Entity[] = [];
    for (const name of names) {
      const key = name.toLowerCase();
      if (!this.entities.has(key)) this.entities.set(key, await lookup(this.fetchFn, name, this.signal));
      const entity = this.entities.get(key)!;
      if (entity.qid) out.push(entity);
    }
    return out;
  }

  /** An entity's own pictures and the files of its Commons category, scored first. */
  async entityCandidates(entities: Entity[], limit: number): Promise<[number, MediaCandidate][]> {
    if (!this.fetchFn || !entities.length) return [];
    const commons = this.sources.find(([p]) => p.info.id === "wikimedia")?.[0] ?? wikimedia(this.fetchFn);
    const out: [number, MediaCandidate][] = [];
    for (const entity of entities) {
      try {
        for (const c of await wikimediaFiles(this.fetchFn, entity.images, this.signal)) out.push([ENTITY_IMAGE_BONUS - c.rank, c]);
        if (entity.category) {
          const request: SearchRequest = { query: `incategory:"${entity.category}"`, kind: "image", limit };
          for (const c of await this.ask(commons, null, request)) out.push([ENTITY_CATEGORY_BONUS - 0.5 * c.rank, c]);
        }
      } catch (error) {
        if (this.signal?.aborted) throw new CancelledError();
        console.warn(`Commons pictures of ${entity.name} failed:`, error);
      }
    }
    return out;
  }

  get ranking(): Ranker | null {
    return this.ranker;
  }

  /** Gets the ranker ready (downloads the model once); without it ranking is skipped. */
  async prepare(progress?: (share: number, what: string) => void): Promise<void> {
    if (!this.ranker) return;
    try {
      await this.ranker.ensure(progress, this.signal);
    } catch (error) {
      if (error instanceof CancelledError || this.signal?.aborted) throw new CancelledError();
      console.warn("Ranking is off for this job:", error);
      this.rankingError = (error instanceof ProviderError ? `${error.kind}: ${error.detail}` : String(error)).slice(0, 300);
      this.ranker = null;
    }
  }

  private async thumb(candidate: MediaCandidate): Promise<Blob | null> {
    if (!this.fetchFn) return null;
    try {
      const response = await this.fetchFn(candidate.thumb_url, {
        signal: this.signal,
        referrerPolicy: "no-referrer",
        credentials: "omit",
      });
      const type = response.headers.get("content-type") ?? "";
      if (response.status !== 200 || !type.startsWith("image/")) return null;
      const blob = await response.blob();
      return blob.size <= THUMB_MAX_BYTES ? blob : null;
    } catch {
      // Many archives give no CORS to their files: such a preview is just not compared.
      return null;
    }
  }

  /**
   * Adds CLIP's opinion to the scores of the best candidates (in place). When CLIP has judged
   * them, candidates that do not show the scene, and those it did not look at, are removed.
   */
  async rerank(scene: SceneQuery, scored: Map<string, [number, MediaCandidate]>, keep: Set<string> = new Set()): Promise<void> {
    const ranker = this.ranker;
    const texts = matchTexts(scene);
    if (!ranker || !texts.length || scored.size < 2) return;
    const top = [...scored.values()].sort((a, b) => b[0] - a[0]).slice(0, CLIP_TOP);
    const todo = top.map(([, c]) => c).filter((c) => !this.embeddings.has(c.id) && c.thumb_url);
    const previews: (Blob | null)[] = [];
    for (let i = 0; i < todo.length; i += THUMB_CONCURRENCY) {
      previews.push(...(await Promise.all(todo.slice(i, i + THUMB_CONCURRENCY).map((c) => this.thumb(c)))));
    }
    if (this.signal?.aborted) throw new CancelledError();
    const got = todo.flatMap((c, i) => (previews[i] ? [[c, previews[i]!] as const] : []));
    const vectors = got.length ? await ranker.embedImages(got.map(([, blob]) => blob)) : [];
    got.forEach(([c], i) => this.embeddings.set(c.id, vectors[i] ?? null));
    const textVectors = await ranker.embedTexts(texts);
    const target = unit(textVectors.reduce((sum, v) => sum.map((x, i) => x + v[i]!), new Float32Array(textVectors[0]!.length)));
    const similarity = new Map<string, number>();
    for (const [, c] of top) {
      const vector = this.embeddings.get(c.id);
      if (vector) similarity.set(c.id, dot(vector, target));
    }
    if (similarity.size < 2) return;
    const mean = [...similarity.values()].reduce((a, b) => a + b, 0) / similarity.size;
    const best = Math.max(...similarity.values());
    for (const id of [...scored.keys()]) {
      const sim = similarity.get(id);
      // The entity's own picture stays, whatever CLIP thinks of it.
      if (keep.has(id) && (sim === undefined || !fitsScene(sim, best))) continue;
      if (sim === undefined || !fitsScene(sim, best)) {
        scored.delete(id);
        continue;
      }
      const [value, candidate] = scored.get(id)!;
      scored.set(id, [clipValue(value, candidate, sim, mean), candidate]);
    }
  }

  async ask(provider: MediaProvider, key: string | null, request: SearchRequest): Promise<MediaCandidate[]> {
    const id = provider.info.id;
    const cached = await this.cache.get(id, request);
    if (cached) return cached;
    let found: MediaCandidate[];
    try {
      found = await provider.search(request, key, this.signal);
    } catch (error) {
      if (this.signal?.aborted) throw new CancelledError();
      // A refused key or an exhausted quota will not recover within this job.
      if (error instanceof ProviderError && ["auth", "quota", "no_key"].includes(error.kind)) {
        this.failed[id] = `${error.kind}: ${error.detail}`.slice(0, 300);
      }
      throw error;
    }
    await this.cache.put(id, request, found);
    return found;
  }

  /**
   * Ranked candidates; sources are asked until `want` of them are not in `avoid`. With `more`
   * every query of every source is asked with a longer list (the next page), and candidates in
   * `scene.exclude` (already shown) are left out.
   */
  async find(scene: SceneQuery, want: number, avoid: Set<string> = new Set(), vertical = false, more = 0): Promise<MediaCandidate[]> {
    const excluded = new Set(scene.exclude ?? []);
    const limit = SEARCH_LIMIT * (more + 1);
    const kinds = kindsFor(scene.shot_type, scene.prefer);
    const bonus = scene.prefer === "video" && kinds[0] === "video" ? VIDEO_BONUS : 3;
    const scored = new Map<string, [number, MediaCandidate]>();
    const errors: string[] = [];
    const enough = () => !more && [...scored.keys()].filter((id) => !avoid.has(id)).length >= want;

    const entities = scene.entities?.length ? await this.resolve(scene.entities) : [];
    const own = new Set<string>();
    for (const [value, candidate] of await this.entityCandidates(entities, limit)) {
      if (usable(candidate) && !excluded.has(candidate.id) && !scored.has(candidate.id)) {
        scored.set(candidate.id, [value, candidate]);
        own.add(candidate.id);
      }
    }

    const queries = scene.queries.filter((q) => q.trim());
    outer: for (const [queryIndex, query] of queries.entries()) {
      for (const kind of kinds) {
        for (const [sourceIndex, [provider, key]] of this.sources.entries()) {
          const id = provider.info.id;
          if (!provider.kinds.includes(kind) || id in this.failed) continue;
          const request: SearchRequest = { query: query.trim(), kind, limit };
          let found: MediaCandidate[];
          try {
            found = await this.ask(provider, key, request);
          } catch (error) {
            if (!(error instanceof ProviderError)) throw error;
            errors.push(`${id}: ${error.kind} (${error.detail.slice(0, 120)})`);
            continue;
          }
          for (const candidate of found) {
            if (!usable(candidate) || scored.has(candidate.id) || excluded.has(candidate.id)) continue;
            // A stock picture of something else (ADR 0093).
            if (entities.length && STOCK_SOURCES.has(id) && !namesIt(candidate.title, entities)) continue;
            scored.set(candidate.id, [score(candidate, { queryIndex, sourceIndex, preferred: kinds[0]!, bonus, vertical }), candidate]);
          }
          if (enough()) break;
        }
        if (enough()) break outer;
      }
    }
    if (!scored.size && !(more && !errors.length)) {
      // Sources that failed earlier in this job are the likely reason for an empty result.
      const reasons = errors.length ? errors : Object.entries(this.failed).map(([id, why]) => `${id}: ${why}`);
      if (reasons.length) throw new ProviderError("media", "unavailable", reasons.slice(0, 6).join("; "));
    }
    try {
      await this.rerank(scene, scored, own);
    } catch (error) {
      // A broken model or file must not break the search.
      if (error instanceof CancelledError || this.signal?.aborted) throw new CancelledError();
      console.warn(`CLIP ranking failed for scene ${scene.id}:`, error);
      this.rankingError = String(error).slice(0, 300);
    }
    // A stable sort keeps the order of equal scores, as in Python.
    return [...scored.values()].sort((a, b) => b[0] - a[0]).map(([, c]) => c);
  }
}

// -- jobs -----------------------------------------------------------------------------------
interface SceneResult extends Obj {
  id: string;
  candidates: MediaCandidate[];
  chosen: DownloadedAsset | null;
  error: string | null;
}

export function mediaHandlers(
  list: MediaSourceList,
  cache: SearchCache,
  store: KeyValueStore,
  fetchFn: typeof fetch,
  projectIdOf: (directory: string) => string,
  rankers: RankerList | null = null,
): Record<string, JobHandler> {
  // Preview vectors live as long as the engine: searches of nearby scenes share candidates.
  const embeddings = new Map<string, Float32Array | null>();
  const downloadFirst = async (projectId: string, ranked: MediaCandidate[], signal: AbortSignal) => {
    // A broken file falls back to the next candidate (up to 3).
    let last: unknown = null;
    for (const candidate of ranked.slice(0, 3)) {
      try {
        return await download(fetchFn, store, projectId, candidate, signal);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        console.warn(`Could not download ${candidate.id}:`, error.message);
        last = error;
      }
    }
    throw last;
  };

  const search: JobHandler = async (ctx) => {
    const params = ctx.params;
    const projectId = projectIdOf(String(params.directory ?? ""));
    if (!Array.isArray(params.scenes) || params.scenes.length < 1 || params.scenes.length > MAX_SCENES) {
      throw new Error(`scenes: 1–${MAX_SCENES} scenes expected`);
    }
    const scenes = params.scenes.map(toScene);
    const perScene = Number(params.per_scene ?? PER_SCENE);
    if (!Number.isInteger(perScene) || perScene < 1 || perScene > 24) throw new Error("per_scene: 1–24");
    const wantDownload = params.download !== false;
    const more = Number(params.more ?? 0);
    if (!Number.isInteger(more) || more < 0 || more > 10) throw new Error("more: 0–10");

    if (embeddings.size > EMBEDDINGS_KEPT) embeddings.clear();
    const finder = new SceneSearch(list, cache, ctx.signal, rankers?.active() ?? null, fetchFn, embeddings);
    if (!finder.sources.length) throw new Error("no media source is enabled — open Settings → AI providers");
    await finder.prepare((share, what) => ctx.progress(0.1 * share, `${what}: ${Math.round(share * 100)}%`));
    const done: Record<string, SceneResult> = { ...((ctx.checkpoint?.done as Record<string, SceneResult>) ?? {}) };
    // Media chosen earlier in this job are not repeated in the following scenes.
    const used = new Set(Object.values(done).flatMap((d) => (d.chosen ? [d.chosen.candidate_id] : [])));
    const total = scenes.length;
    for (const [index, scene] of scenes.entries()) {
      if (scene.id in done) continue;
      ctx.progress(index / total, `scene ${index + 1}/${total}`);
      const item: SceneResult = { id: scene.id, candidates: [], chosen: null, error: null };
      try {
        const avoid = new Set([...scene.avoid, ...used]);
        const found = await finder.find(scene, perScene, avoid, ctx.params.vertical === true, more);
        const fresh = found.filter((c) => !avoid.has(c.id));
        const ranked = [...fresh, ...found.filter((c) => avoid.has(c.id))].slice(0, perScene);
        item.candidates = ranked;
        if (!ranked.length) item.error = "nothing found";
        else if (wantDownload) {
          item.chosen = await downloadFirst(projectId, ranked, ctx.signal);
          used.add(item.chosen.candidate_id);
        }
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        item.error = `${error.provider}: ${error.kind}: ${error.detail}`.slice(0, 500);
      }
      if (ctx.signal.aborted) throw new CancelledError();
      done[scene.id] = item;
      await ctx.saveCheckpoint({ done });
    }
    ctx.progress(1, `${total} scene(s)`);
    return {
      items: scenes.map((s) => done[s.id]!),
      skipped: finder.skipped,
      failed: finder.failed,
      ranking_error: finder.rankingError,
    };
  };

  const downloadOne: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const candidate = toCandidate(ctx.params.candidate);
    ctx.progress(0.1, candidate.provider);
    return download(fetchFn, store, projectId, candidate, ctx.signal);
  };

  return { "media.search": search, "media.download": downloadOne };
}
