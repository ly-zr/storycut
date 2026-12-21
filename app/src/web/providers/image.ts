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
  /** A Short's tall 9:16 picture instead of a 16:9 one (ADR 0087). */
  tall?: boolean;
}

/** The size of a picture: 16:9, or 9:16 for a Short. */
export const frameOf = (options: ImageOptions): [number, number] => (options.tall ? [HEIGHT, WIDTH] : [WIDTH, HEIGHT]);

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
  /** Paid services: the balance in USD, read before and after each picture (ADR 0071). */
  balanceUsd?(options: ImageOptions, signal?: AbortSignal): Promise<number>;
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

export function pictureUrl(base: string, prompt: string, seed: number, model: string, [width, height]: [number, number] = [WIDTH, HEIGHT]): string {
  const query = new URLSearchParams({
    width: String(width),
    height: String(height),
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
    const url = pictureUrl(this.base(options), prompt, seed, model, frameOf(options));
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
      return { blob: new Blob([blob], { type: mediaType }), extension, url, width: frameOf(options)[0], height: frameOf(options)[1], seed, model, prompt };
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
  // A tall frame (a Short) keeps the middle columns instead of the middle rows.
  const cols = Math.min(picture.width, Math.round((picture.height * width) / height));
  const left = Math.floor((picture.width - cols) / 2);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas");
  context.imageSmoothingQuality = "high";
  if (width >= height) context.drawImage(picture, 0, top, picture.width, band, 0, 0, width, height);
  else context.drawImage(picture, left, 0, cols, picture.height, 0, 0, width, height);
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

  /** One authorized call to the Worker; shared with kie.ai, which goes through the same Worker. */
  async request(options: ImageOptions, path: string, init: RequestInit): Promise<Response> {
    return this.call(options, path, init);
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
    const [width, height] = frameOf(options);
    const body = JSON.stringify({ prompt: prompt.slice(0, 2048), model, width, height, seed });
    const response = await this.call(options, "/image", { method: "POST", body, signal });
    const raw = await response.blob();
    if (!raw.size || raw.size > MAX_BYTES) throw new ProviderError("cloudflare", "bad_response", "not a picture");
    let blob: Blob;
    try {
      blob = await this.cut(raw, width, height);
    } catch (error) {
      throw new ProviderError("cloudflare", "bad_response", `not a picture (${String(error)})`);
    }
    return { blob, extension: "png", url: "", width, height, seed, model: short, prompt };
  }
}

// -- kie.ai through the user's StoryCut Worker (ADR 0076) -----------------------------------
// The kie.ai key is the Worker secret KIE_API_KEY; the page holds only the Worker's token.
// Mirrors engine/storycut_engine/providers/image/kie.py: same models, fields and prices.
export const KIE_USD_PER_CREDIT = 0.005;
const KIE_POLL_MS = 4_000;
const KIE_TIMEOUT_MS = 300_000;
type KieInput = (prompt: string, seed: number, tall?: boolean) => Record<string, unknown>;
/** Model id → input builder and approximate USD per picture; the first is the default. */
export const KIE_MODELS: Record<string, [KieInput, number]> = {
  "google/nano-banana": [(prompt, _seed, tall) => ({ prompt, output_format: "png", image_size: tall ? "9:16" : "16:9" }), 0.02],
  "bytedance/seedream-v4-text-to-image": [
    (prompt, seed, tall) => ({ prompt, image_size: tall ? "portrait_16_9" : "landscape_16_9", image_resolution: "1K", max_images: 1, seed }),
    0.025,
  ],
  "ideogram/v3-text-to-image": [(prompt, _seed, tall) => ({ prompt, rendering_speed: "TURBO", image_size: tall ? "portrait_16_9" : "landscape_16_9" }), 0.0175],
};
const KIE_DEFAULT = Object.keys(KIE_MODELS)[0]!;

export class KieWorkerProvider implements ImageProvider {
  readonly info: ProviderInfo = {
    id: "kie_image",
    category: "image",
    mode: "user_key",
    name: "kie.ai (paid: Nano Banana, Seedream…) via the StoryCut Worker",
    license: "kie.ai",
    needs_key: true,
    key_url: "https://kie.ai/pricing",
    vram_mb: null,
    languages: null,
    default_model: KIE_DEFAULT,
    prices: Object.fromEntries(Object.entries(KIE_MODELS).map(([m, [, price]]) => [m, price])),
    price_unit: "image",
  };

  private readonly worker: CloudflareWorkerProvider;

  constructor(
    fetchFn: typeof fetch,
    private readonly sleep: Wait = wait,
    private readonly now: () => number = Date.now,
  ) {
    this.worker = new CloudflareWorkerProvider(fetchFn);
  }

  private async call(options: ImageOptions, path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.worker.request(options, path, init);
    } catch (error) {
      if (error instanceof ProviderError) throw new ProviderError("kie_image", error.kind, error.detail);
      throw error;
    }
  }

  private model(options: ImageOptions): string {
    return (options.model ?? "").trim() || KIE_DEFAULT;
  }

  /** What is left on kie.ai, in USD: read before and after work to know the real cost. */
  async balanceUsd(options: ImageOptions, signal?: AbortSignal): Promise<number> {
    const body = (await (await this.call(options, "/kie/credit", { method: "GET", signal })).json()) as { credits?: unknown };
    const credits = Number(body.credits);
    if (!Number.isFinite(credits)) throw new ProviderError("kie_image", "bad_response", "no balance");
    return Math.round(credits * KIE_USD_PER_CREDIT * 10_000) / 10_000;
  }

  async health(options: ImageOptions): Promise<HealthStatus> {
    const usd = await this.balanceUsd(options);
    return { ok: true, message: `${this.model(options)} · ≈ $${usd}`, models: Object.keys(KIE_MODELS) };
  }

  async generate(
    prompt: string,
    seed: number,
    options: ImageOptions,
    signal?: AbortSignal,
    progress?: (message: string) => void,
  ): Promise<GeneratedPicture> {
    const model = this.model(options);
    const build: KieInput = KIE_MODELS[model]?.[0] ?? ((p, _s, tall) => ({ prompt: p, aspect_ratio: tall ? "9:16" : "16:9" }));
    const body = JSON.stringify({ model, input: build(prompt, seed, !!options.tall) });
    const created = (await (await this.call(options, "/kie/task", { method: "POST", body, signal })).json()) as { taskId?: unknown };
    const taskId = String(created.taskId ?? "");
    if (!taskId) throw new ProviderError("kie_image", "bad_response", "no task id");
    const started = this.now();
    let urls: string[] = [];
    for (;;) {
      const info = (await (await this.call(options, `/kie/task?id=${encodeURIComponent(taskId)}`, { method: "GET", signal })).json()) as {
        state?: string;
        urls?: unknown;
        error?: string;
        detail?: string;
      };
      if (info.state === "success") {
        urls = Array.isArray(info.urls) ? info.urls.map(String) : [];
        break;
      }
      if (info.state === "fail") throw new ProviderError("kie_image", "bad_response", `kie.ai: ${info.error ?? "failed"}`);
      if (this.now() - started > KIE_TIMEOUT_MS) throw new ProviderError("kie_image", "unavailable", `task ${taskId} timed out`);
      progress?.(`kie.ai ${model}: ${info.detail || "waiting"}`);
      await this.sleep(KIE_POLL_MS, signal);
    }
    if (!urls[0]) throw new ProviderError("kie_image", "bad_response", "the task has no result files");
    const file = await this.call(options, `/kie/file?url=${encodeURIComponent(urls[0])}`, { method: "GET", signal });
    const mediaType = (file.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const extension = IMAGE_TYPES[mediaType];
    const blob = await file.blob();
    if (!extension || !blob.size || blob.size > MAX_BYTES) throw new ProviderError("kie_image", "bad_response", `not a picture: ${mediaType}`);
    return { blob: new Blob([blob], { type: mediaType }), extension, url: urls[0], width: frameOf(options)[0], height: frameOf(options)[1], seed, model, prompt };
  }
}

export function buildImageProviders(fetchFn: typeof fetch): Map<string, ImageProvider> {
  return new Map<string, ImageProvider>([
    ["pollinations", new PollinationsProvider(fetchFn)],
    ["cloudflare", new CloudflareWorkerProvider(fetchFn)],
    ["kie_image", new KieWorkerProvider(fetchFn)],
  ]);
}
