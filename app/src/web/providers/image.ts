// Image generators of the web engine (ADR 0044): online services only, no local models.
// Mirrors engine/storycut_engine/providers/image/pollinations.py.

import type { HealthStatus, ProviderInfo } from "../../engine/types";
import { CancelledError } from "../jobQueue";
import { ProviderError } from "./llm";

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

export function buildImageProviders(fetchFn: typeof fetch): Map<string, ImageProvider> {
  return new Map([["pollinations", new PollinationsProvider(fetchFn)]]);
}
