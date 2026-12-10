// Image generators of the web engine (ADR 0044): online services only, no local models.
// Mirrors engine/storycut_engine/providers/image/pollinations.py.

import type { HealthStatus, ProviderInfo } from "../../engine/types";
import { CancelledError } from "../jobQueue";
import { ProviderError, type ErrorKind } from "./llm";

export const WIDTH = 1344;
export const HEIGHT = 768;
const BASE_URL = "https://image.pollinations.ai";
const DEFAULT_MODEL = "flux";
/** Models whose pictures may not be used in monetized videos (SDXL-Turbo). */
const REFUSED_MODELS = new Set(["turbo"]);
const REFERRER = "storycut";
const RETRIES = 3;
const RETRY_WAIT_MS = 12_000;
const MAX_BYTES = 30 * 1024 * 1024;
export const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export interface ImageOptions {
  model?: string;
  base_url?: string;
  /** The provider's key: for Cloudflare, the StoryCut Worker's secret. */
  key?: string;
}

export interface GeneratedPicture {
  blob: Blob;
  extension: string;
  url: string;
  width: number;
  height: number;
  seed: number;
  model: string;
  prompt: string;
}

export interface ImageProvider {
  info: ProviderInfo;
  health(options: ImageOptions): Promise<HealthStatus>;
  generate(prompt: string, seed: number, options: ImageOptions, signal?: AbortSignal, progress?: (message: string) => void): Promise<GeneratedPicture>;
}

type Wait = (ms: number, signal?: AbortSignal) => Promise<void>;

const wait: Wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new CancelledError());
    });
  });

function modelOf(options: ImageOptions): string {
  const model = (options.model ?? "").trim() || DEFAULT_MODEL;
  if (REFUSED_MODELS.has(model)) {
    throw new ProviderError("pollinations", "bad_request", `${model} is not allowed in monetized videos; use ${DEFAULT_MODEL}`);
  }
  return model;
}

export function pictureUrl(base: string, prompt: string, seed: number, model: string): string {
  const query = new URLSearchParams({
    width: String(WIDTH),
    height: String(HEIGHT),
    seed: String(seed),
    model,
    nologo: "true",
    private: "true",
    enhance: "false",
    referrer: REFERRER,
  });
  return `${base}/prompt/${encodeURIComponent(prompt)}?${query}`;
}

export class PollinationsProvider implements ImageProvider {
  readonly info: ProviderInfo = {
    id: "pollinations",
    category: "image",
    mode: "free_api",
    name: "Pollinations (FLUX online)",
    license: "Pollinations",
    needs_key: false,
    key_url: "https://pollinations.ai",
    vram_mb: null,
    languages: null,
    default_model: DEFAULT_MODEL,
  };

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly sleep: Wait = wait,
  ) {}

  private base(options: ImageOptions): string {
    return (options.base_url?.trim() || BASE_URL).replace(/\/+$/, "");
  }

  async health(options: ImageOptions): Promise<HealthStatus> {
    const model = modelOf(options);
    let response: Response;
    try {
      response = await this.fetchFn(`${this.base(options)}/models`, { credentials: "omit", referrerPolicy: "no-referrer" });
    } catch (error) {
      throw new ProviderError("pollinations", "unavailable", `no answer (${String(error)})`);
    }
    if (response.status !== 200) throw new ProviderError("pollinations", "unavailable", `HTTP ${response.status}`);
    const listed: unknown = await response.json().catch(() => []);
    const models = Array.isArray(listed) ? listed.filter((m): m is string => typeof m === "string" && !REFUSED_MODELS.has(m)) : [];
    if (models.length && !models.includes(model)) return { ok: false, message: `no model ${model}`, models };
    return { ok: true, message: model, models };
  }

  async generate(
    prompt: string,
    seed: number,
    options: ImageOptions,
    signal?: AbortSignal,
    progress?: (message: string) => void,
  ): Promise<GeneratedPicture> {
    const model = modelOf(options);
    const url = pictureUrl(this.base(options), prompt, seed, model);
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      progress?.(`Pollinations ${model}`);
      let response: Response;
      try {
        response = await this.fetchFn(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
      } catch (error) {
        if (signal?.aborted) throw new CancelledError();
        throw new ProviderError("pollinations", "unavailable", `no answer (${String(error)})`);
      }
      if (response.status === 429 && attempt < RETRIES) {
        // Busy: anonymous use makes one picture at a time.
        progress?.("Pollinations: waiting for the queue");
        await this.sleep(RETRY_WAIT_MS * (attempt + 1), signal);
        continue;
      }
      if (response.status !== 200) {
        const status = response.status;
        const kind = status === 429 ? "quota" : status === 401 || status === 403 ? "auth" : status >= 500 ? "unavailable" : "bad_response";
        throw new ProviderError("pollinations", kind, `HTTP ${status}`);
      }
      const mediaType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const extension = IMAGE_TYPES[mediaType];
      const blob = await response.blob();
      if (!extension || blob.size === 0) throw new ProviderError("pollinations", "bad_response", `not a picture: ${mediaType}`);
      if (blob.size > MAX_BYTES) throw new ProviderError("pollinations", "bad_response", "picture too large");
      return { blob: new Blob([blob], { type: mediaType }), extension, url, width: WIDTH, height: HEIGHT, seed, model, prompt };
    }
    throw new ProviderError("pollinations", "quota", "the service stays busy");
  }
}

// -- Cloudflare through the user's StoryCut Worker (ADR 0072) ------------------------------
export const CF_SCHNELL = "@cf/black-forest-labs/flux-1-schnell";
export const CF_KLEIN = "@cf/black-forest-labs/flux-2-klein-4b";
const CF_MODELS = [CF_SCHNELL, CF_KLEIN];

/** Cuts the middle band of a picture to the frame's shape and size (PNG). */
export type FrameCutter = (blob: Blob, width: number, height: number) => Promise<Blob>;

export const cutToFrame: FrameCutter = async (blob, width, height) => {
  const picture = await createImageBitmap(blob);
  const band = Math.min(picture.height, Math.round((picture.width * height) / width));
  const top = Math.floor((picture.height - band) / 2);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas");
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, top, picture.width, band, 0, 0, width, height);
  picture.close();
  return canvas.convertToBlob({ type: "image/png" });
};

export class CloudflareWorkerProvider implements ImageProvider {
  readonly info: ProviderInfo = {
    id: "cloudflare",
    category: "image",
    mode: "free_api",
    name: "Cloudflare Workers AI (FLUX, free daily quota)",
    license: "Apache-2.0",
    needs_key: true,
    key_url: "https://dash.cloudflare.com/?to=/:account/workers-and-pages",
    vram_mb: null,
    languages: null,
    default_model: CF_SCHNELL,
  };

  constructor(
    private readonly fetchFn: typeof fetch,
    private readonly cut: FrameCutter = cutToFrame,
  ) {}

  private worker(options: ImageOptions): [string, string] {
    const base = (options.base_url ?? "").trim().replace(/\/+$/, "");
    if (!base) throw new ProviderError("cloudflare", "bad_request", "set the StoryCut Worker address (Settings → AI providers → Cloudflare → More)");
    if (!base.startsWith("https://")) throw new ProviderError("cloudflare", "bad_request", "the Worker address must start with https://");
    const token = (options.key ?? "").trim();
    if (!token) throw new ProviderError("cloudflare", "no_key", "save the Worker's STORYCUT_TOKEN as the Cloudflare key");
    return [base, token];
  }

  private async call(options: ImageOptions, path: string, init: RequestInit): Promise<Response> {
    const [base, token] = this.worker(options);
    let response: Response;
    try {
      response = await this.fetchFn(`${base}${path}`, {
        ...init,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      });
    } catch (error) {
      if (init.signal?.aborted) throw new CancelledError();
      throw new ProviderError("cloudflare", "unavailable", `no answer from the Worker (${String(error)})`);
    }
    if (response.status !== 200) {
      const body = (await response.json().catch(() => ({}))) as { kind?: string; error?: string };
      const status = response.status;
      const kinds: ErrorKind[] = ["no_key", "auth", "quota", "unavailable", "bad_request", "bad_response"];
      const fallback: ErrorKind = status === 401 || status === 403 ? "auth" : status === 429 ? "quota" : status >= 500 ? "unavailable" : "bad_response";
      const kind = kinds.find((k) => k === body.kind) ?? fallback;
      throw new ProviderError("cloudflare", kind, `Worker HTTP ${status}: ${body.error ?? ""}`.trim());
    }
    return response;
  }

  private model(options: ImageOptions): string {
    return (options.model ?? "").trim() || CF_SCHNELL;
  }

  async health(options: ImageOptions): Promise<HealthStatus> {
    await this.call(options, "/health", { method: "GET" });
    return { ok: true, message: `Worker · ${this.model(options)}`, models: CF_MODELS };
  }

  async generate(
    prompt: string,
    seed: number,
    options: ImageOptions,
    signal?: AbortSignal,
    progress?: (message: string) => void,
  ): Promise<GeneratedPicture> {
    const model = this.model(options);
    const short = model.split("/").pop() ?? model;
    progress?.(`Cloudflare ${short}`);
    const body = JSON.stringify({ prompt: prompt.slice(0, 2048), model, width: WIDTH, height: HEIGHT, seed });
    const response = await this.call(options, "/image", { method: "POST", body, signal });
    const raw = await response.blob();
    if (!raw.size || raw.size > MAX_BYTES) throw new ProviderError("cloudflare", "bad_response", "not a picture");
    let blob: Blob;
    try {
      blob = await this.cut(raw, WIDTH, HEIGHT);
    } catch (error) {
      throw new ProviderError("cloudflare", "bad_response", `not a picture (${String(error)})`);
    }
    return { blob, extension: "png", url: "", width: WIDTH, height: HEIGHT, seed, model: short, prompt };
  }
}

export function buildImageProviders(fetchFn: typeof fetch): Map<string, ImageProvider> {
  return new Map<string, ImageProvider>([
    ["pollinations", new PollinationsProvider(fetchFn)],
    ["cloudflare", new CloudflareWorkerProvider(fetchFn)],
  ]);
}
