// Step 7 of the web engine: visuals from archives and stocks (media.search / media.download).
// Mirrors engine/storycut_engine/pipeline/media.py: same params, ranking and results. Files go
// into the "media" collection under "<project id>/media/<name>", the web twin of the project
// folder; answers of sources are cached for a day in the "cache" collection.

import type { MediaCandidate } from "../../engine/types";
import { CancelledError, type JobHandler } from "../jobQueue";
import { ProviderError } from "../providers/llm";
import { licenseAllowed, type MediaKind, type MediaProvider, type SearchRequest } from "../providers/media";
import type { KeyValueStore } from "../storage";

export const MEDIA_DIR = "media";
export const CACHE_TTL_S = 24 * 3600;
export const PER_SCENE = 6;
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

type Obj = Record<string, unknown>;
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
  { queryIndex, sourceIndex, preferred }: { queryIndex: number; sourceIndex: number; preferred: MediaKind },
): number {
  let value = -candidate.rank - 3 * queryIndex - 1.5 * sourceIndex;
  // Unknown size (museum APIs, ADR 0047): neither a bonus nor a penalty for shape and size.
  if (candidate.width && candidate.height) {
    const ratio = candidate.width / candidate.height;
    if (ratio >= 1.3 && ratio <= 2.0) value += 4;
    else if (ratio >= 1.0) value += 1;
    else value -= 4;
    if (candidate.width >= 1920) value += 3;
    else if (candidate.width >= 1280) value += 1;
    else if (candidate.width < 1000) value -= 3;
  }
  if (candidate.license === "PD" || candidate.license === "CC0") value += 2;
  if (candidate.kind === preferred) value += 3;
  return value;
}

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
interface SceneQuery {
  id: string;
  queries: string[];
  shot_type: string;
  avoid: string[];
}

function toScene(value: unknown): SceneQuery {
  const s = isObj(value) ? value : {};
  const id = String(s.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("scene id: invalid");
  const queries = Array.isArray(s.queries) ? s.queries.map(String) : [];
  if (queries.length < 1 || queries.length > 6) throw new Error("scene queries: 1–6 expected");
  const avoid = Array.isArray(s.avoid) ? s.avoid.map(String) : [];
  if (avoid.length > 500) throw new Error("scene avoid: at most 500");
  return { id, queries, shot_type: typeof s.shot_type === "string" ? s.shot_type : "archive_photo", avoid };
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

  constructor(
    list: MediaSourceList,
    private readonly cache: SearchCache,
    private readonly signal?: AbortSignal,
  ) {
    const { sources, skipped } = list.usable();
    this.sources = sources;
    this.skipped = skipped;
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

  /** Ranked candidates; sources are asked until `want` of them are not in `avoid`. */
  async find(scene: SceneQuery, want: number, avoid: Set<string> = new Set()): Promise<MediaCandidate[]> {
    const kinds = KINDS_FOR_SHOT[scene.shot_type] ?? ["image"];
    const scored = new Map<string, [number, MediaCandidate]>();
    const errors: string[] = [];
    const enough = () => [...scored.keys()].filter((id) => !avoid.has(id)).length >= want;

    const queries = scene.queries.filter((q) => q.trim());
    outer: for (const [queryIndex, query] of queries.entries()) {
      for (const kind of kinds) {
        for (const [sourceIndex, [provider, key]] of this.sources.entries()) {
          const id = provider.info.id;
          if (!provider.kinds.includes(kind) || id in this.failed) continue;
          const request: SearchRequest = { query: query.trim(), kind, limit: SEARCH_LIMIT };
          let found: MediaCandidate[];
          try {
            found = await this.ask(provider, key, request);
          } catch (error) {
            if (!(error instanceof ProviderError)) throw error;
            errors.push(`${id}: ${error.kind} (${error.detail.slice(0, 120)})`);
            continue;
          }
          for (const candidate of found) {
            if (!usable(candidate) || scored.has(candidate.id)) continue;
            scored.set(candidate.id, [score(candidate, { queryIndex, sourceIndex, preferred: kinds[0]! }), candidate]);
          }
          if (enough()) break;
        }
        if (enough()) break outer;
      }
    }
    if (!scored.size) {
      // Sources that failed earlier in this job are the likely reason for an empty result.
      const reasons = errors.length ? errors : Object.entries(this.failed).map(([id, why]) => `${id}: ${why}`);
      if (reasons.length) throw new ProviderError("media", "unavailable", reasons.slice(0, 6).join("; "));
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
): Record<string, JobHandler> {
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

    const finder = new SceneSearch(list, cache, ctx.signal);
    if (!finder.sources.length) throw new Error("no media source is enabled — open Settings → AI providers");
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
        const found = await finder.find(scene, perScene, avoid);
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
    return { items: scenes.map((s) => done[s.id]!), skipped: finder.skipped, failed: finder.failed };
  };

  const downloadOne: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const candidate = toCandidate(ctx.params.candidate);
    ctx.progress(0.1, candidate.provider);
    return download(fetchFn, store, projectId, candidate, ctx.signal);
  };

  return { "media.search": search, "media.download": downloadOne };
}
