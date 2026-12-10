// Rankers of found media in the web engine (ADR 0050): CLIP ViT-B/32 in WebAssembly, the twin of
// engine/storycut_engine/providers/ranking/clip.py. The same ONNX files (MIT, 8-bit, 145 MB, a
// pinned revision) are fetched once into the "cache" collection and run by onnxruntime-web.

import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import type { HealthStatus, ProviderInfo } from "../../engine/types";
import { CancelledError } from "../jobQueue";
import type { KeyValueStore } from "../storage";
import { ClipTokenizer, END } from "./clipTokenizer";
import { ProviderError } from "./llm";

type Fetch = typeof fetch;
type Ort = typeof import("onnxruntime-web/wasm");
type Session = Awaited<ReturnType<Ort["InferenceSession"]["create"]>>;

export const REVISION = "6b7c523703ae26e39be4b03774966f8571c7f523";
export const BASE_URL = `https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/${REVISION}/`;
const TEXT_MODEL = "onnx/text_model_quantized.onnx";
const VISION_MODEL = "onnx/vision_model_quantized.onnx";
/** File → size in bytes: a file of another size is fetched again. */
export const FILES: Record<string, number> = {
  [TEXT_MODEL]: 64_504_507,
  [VISION_MODEL]: 89_117_001,
  "vocab.json": 862_328,
  "merges.txt": 524_619,
};
const SIZE = 224;
/** Pictures per run of the vision model: short runs let the page repaint between them. */
const IMAGE_CHUNK = 2;
/** Gives the browser a moment to draw and handle input between heavy steps. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const MEAN = [0.48145466, 0.4578275, 0.40821073];
const STD = [0.26862954, 0.26130258, 0.27577711];

export type RankProgress = (share: number, what: string) => void;

/** A model that tells how well pictures fit English texts: unit vectors of both. */
export interface Ranker {
  readonly info: ProviderInfo;
  ensure(progress?: RankProgress, signal?: AbortSignal): Promise<void>;
  embedTexts(texts: string[]): Promise<Float32Array[]>;
  /** A vector per picture; null for pictures the browser cannot read. */
  embedImages(images: Blob[]): Promise<(Float32Array | null)[]>;
  health(): Promise<HealthStatus>;
}

export interface RankerList {
  active(): Ranker | null;
}

export function unit(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const x of vector) norm += x * x;
  norm = Math.max(Math.sqrt(norm), 1e-8);
  return vector.map((x) => x / norm);
}

export const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * b[i]!, 0);

/** A 3x224x224 input: shortest side to 224, centre crop, CLIP's normalization. */
async function preprocess(blob: Blob): Promise<Float32Array | null> {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return null;
  }
  try {
    const { width, height } = bitmap;
    if (width < 8 || height < 8) return null;
    const side = Math.min(width, height);
    const canvas = new OffscreenCanvas(SIZE, SIZE);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, SIZE, SIZE);
    const { data } = context.getImageData(0, 0, SIZE, SIZE);
    const out = new Float32Array(3 * SIZE * SIZE);
    const plane = SIZE * SIZE;
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 4 + c]! / 255 - MEAN[c]!) / STD[c]!;
    }
    return out;
  } finally {
    bitmap.close();
  }
}

export class ClipRanker implements Ranker {
  readonly info: ProviderInfo = {
    id: "clip",
    category: "ranking",
    mode: "local",
    name: "CLIP ViT-B/32 (in the browser)",
    license: "MIT",
    needs_key: false,
    key_url: "https://huggingface.co/Xenova/clip-vit-base-patch32",
    vram_mb: null,
    languages: null,
    default_model: null,
  };
  private loading: Promise<void> | null = null;
  private text: Session | null = null;
  private vision: Session | null = null;
  private ort: Ort | null = null;
  private tokenizer: ClipTokenizer | null = null;

  constructor(
    private readonly store: KeyValueStore,
    private readonly fetchFn: Fetch,
    private readonly loadOrt: () => Promise<Ort> = () => import("onnxruntime-web/wasm"),
  ) {}

  private cacheKey = (name: string) => `clip:${REVISION.slice(0, 12)}:${name}`;

  /** The model files, fetched into the "cache" collection the first time. */
  private async files(progress?: RankProgress, signal?: AbortSignal): Promise<Record<string, Blob>> {
    const out: Record<string, Blob> = {};
    const missing: string[] = [];
    for (const [name, size] of Object.entries(FILES)) {
      const cached = await this.store.get<Blob>("cache", this.cacheKey(name)).catch(() => undefined);
      if (cached && cached.size === size) out[name] = cached;
      else missing.push(name);
    }
    const total = missing.reduce((sum, name) => sum + FILES[name]!, 0) || 1;
    let done = 0;
    for (const name of missing) {
      let response: Response;
      try {
        response = await this.fetchFn(BASE_URL + name, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
      } catch (error) {
        if (signal?.aborted) throw new CancelledError();
        throw new ProviderError("clip", "unavailable", `${name}: ${String(error)}`);
      }
      if (response.status !== 200) throw new ProviderError("clip", "unavailable", `${name}: HTTP ${response.status}`);
      const chunks: Uint8Array[] = [];
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          if (signal?.aborted) {
            await reader.cancel().catch(() => undefined);
            throw new CancelledError();
          }
          const { done: end, value } = await reader.read();
          if (end) break;
          chunks.push(value);
          done += value.byteLength;
          progress?.(Math.min(done / total, 1), "CLIP");
        }
      } else {
        chunks.push(new Uint8Array(await response.arrayBuffer()));
      }
      const blob = new Blob(chunks as BlobPart[]);
      if (blob.size !== FILES[name]) throw new ProviderError("clip", "bad_response", `${name}: unexpected size`);
      await this.store.put("cache", this.cacheKey(name), blob);
      out[name] = blob;
    }
    return out;
  }

  ensure(progress?: RankProgress, signal?: AbortSignal): Promise<void> {
    if (this.vision) return Promise.resolve();
    // One download and load at a time; a failure lets the next call try again.
    this.loading ??= this.load(progress, signal).finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async load(progress?: RankProgress, signal?: AbortSignal): Promise<void> {
    const files = await this.files(progress, signal);
    const ort = await this.loadOrt();
    ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
    const vocab = JSON.parse(await files["vocab.json"]!.text()) as Record<string, number>;
    const merges = (await files["merges.txt"]!.text()).split("\n");
    const bytes = async (name: string) => new Uint8Array(await files[name]!.arrayBuffer());
    try {
      this.text = await ort.InferenceSession.create(await bytes(TEXT_MODEL), { executionProviders: ["wasm"] });
      this.vision = await ort.InferenceSession.create(await bytes(VISION_MODEL), { executionProviders: ["wasm"] });
    } catch (error) {
      throw new ProviderError("clip", "unavailable", error instanceof Error ? error.message : String(error));
    }
    this.ort = ort;
    this.tokenizer = new ClipTokenizer(vocab, merges);
  }

  async embedTexts(texts: string[]): Promise<Float32Array[]> {
    if (!this.text || !this.ort || !this.tokenizer) throw new Error("CLIP is not loaded");
    const rows = texts.map((t) => this.tokenizer!.encode(t));
    const width = Math.max(...rows.map((r) => r.length));
    // Padding with the end token: the model pools the first end token (argmax of ids).
    const ids = new BigInt64Array(rows.length * width).fill(BigInt(END));
    rows.forEach((row, i) => row.forEach((id, j) => (ids[i * width + j] = BigInt(id))));
    const input = new this.ort.Tensor("int64", ids, [rows.length, width]);
    const { text_embeds } = await this.text.run({ input_ids: input });
    const data = text_embeds!.data as Float32Array;
    return rows.map((_, i) => unit(data.slice(i * 512, (i + 1) * 512)));
  }

  async embedImages(images: Blob[]): Promise<(Float32Array | null)[]> {
    if (!this.vision || !this.ort) throw new Error("CLIP is not loaded");
    const out: (Float32Array | null)[] = images.map(() => null);
    const plane = 3 * SIZE * SIZE;
    // In small runs, one after another: a run of 16 pictures froze the page for seconds.
    for (let from = 0; from < images.length; from += IMAGE_CHUNK) {
      const indexes = images.slice(from, from + IMAGE_CHUNK).map((_, i) => from + i);
      const inputs: (Float32Array | null)[] = [];
      for (const index of indexes) inputs.push(await preprocess(images[index]!));
      const good = indexes.filter((_, i) => inputs[i]);
      if (good.length) {
        const batch = new Float32Array(good.length * plane);
        let row = 0;
        inputs.forEach((x) => x && batch.set(x, row++ * plane));
        const input = new this.ort.Tensor("float32", batch, [good.length, 3, SIZE, SIZE]);
        const { image_embeds } = await this.vision.run({ pixel_values: input });
        const data = image_embeds!.data as Float32Array;
        good.forEach((index, r) => (out[index] = unit(data.slice(r * 512, (r + 1) * 512))));
      }
      await breathe();
    }
    return out;
  }

  async health(): Promise<HealthStatus> {
    await this.ensure();
    const [vector] = await this.embedTexts(["a photo of a castle"]);
    if (!vector || vector.length !== 512) return { ok: false, message: "CLIP answered nothing", models: [] };
    return { ok: true, message: "CLIP ViT-B/32 (WebAssembly)", models: [] };
  }
}
