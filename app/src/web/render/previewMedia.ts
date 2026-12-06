// Media for the editor in the web version (ADR 0010): timeline thumbnails, waveforms and
// picture proxies, made in the page and cached in browser storage next to the project's
// media ("<project id>/cache/…", "<project id>/proxies/…") — the twin of
// engine/storycut_engine/render/preview_media.py. Videos get no proxy here: re-encoding in
// the browser would cost more than it saves.

import type { Waveform } from "../../engine/types";
import type { JobContext, JobHandler } from "../jobQueue";
import { mediaKey } from "../pipeline/media";
import type { KeyValueStore } from "../storage";
import { mixDown, peaksFromSamples, PEAKS_PER_SECOND } from "../../lib/peaks";

export const PROXY_IMAGE_MAX = 1280;
const THUMB_HEIGHTS = [48, 72, 96, 144];
const CACHE_VERSION = 1;
const BROWSER_IMAGES = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;

/** FNV-1a: short stable names for cache entries. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function proxyName(path: string, suffix: string): string {
  const name = path.split("/").pop() ?? "media";
  const stem = (name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name).slice(0, 60) || "media";
  return `proxies/${stem}-${shortHash(path)}.${suffix}`;
}

export const thumbHeight = (height: number): number => THUMB_HEIGHTS.find((h) => h >= height) ?? THUMB_HEIGHTS.at(-1)!;

/** Picture operations of the page; replaced in tests (no canvas there). */
export interface PictureOps {
  /** A picture fitted into `maxW`×`maxH` (never enlarged), as JPEG, with the source size. */
  resize(blob: Blob, maxW: number, maxH: number): Promise<{ jpeg: Blob; width: number; height: number }>;
  /** A JPEG frame of a video at a time, `height` pixels high. */
  videoFrame(blob: Blob, atUs: number, height: number): Promise<Blob>;
  /** Mono samples of an audio file. */
  decodeAudio(blob: Blob): Promise<{ samples: Float32Array; sampleRate: number }>;
  /** Size of a picture or video and length of a video or sound (media.import, ADR 0015). */
  probe(blob: Blob, kind: "image" | "video" | "audio"): Promise<MediaProbe>;
}

export interface MediaProbe {
  width: number | null;
  height: number | null;
  duration_us: number | null;
}

/** Reads the metadata of a video or sound with a media element. */
async function elementProbe(blob: Blob, kind: "video" | "audio"): Promise<MediaProbe> {
  const url = URL.createObjectURL(blob);
  const element = document.createElement(kind);
  element.preload = "metadata";
  try {
    await new Promise<void>((resolve, reject) => {
      element.onloadedmetadata = () => resolve();
      element.onerror = () => reject(new Error(`cannot read the ${kind}`));
      element.src = url;
    });
    const seconds = element.duration;
    const video = kind === "video" ? (element as HTMLVideoElement) : null;
    if (video && (!video.videoWidth || !video.videoHeight)) throw new Error("the video has no picture size");
    return {
      width: video ? video.videoWidth : null,
      height: video ? video.videoHeight : null,
      duration_us: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1e6) : null,
    };
  } finally {
    element.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

async function toJpeg(source: CanvasImageSource, width: number, height: number, quality: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  return canvas.convertToBlob({ type: "image/jpeg", quality });
}

export const pagePictureOps: PictureOps = {
  async resize(blob, maxW, maxH) {
    const bitmap = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, maxW / bitmap.width, maxH / bitmap.height);
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      return { jpeg: await toJpeg(bitmap, w, h, 0.85), width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  },
  async videoFrame(blob, atUs, height) {
    const url = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error("cannot decode the video"));
        video.src = url;
      });
      const want = Math.min(atUs / 1e6, Math.max(0, video.duration - 0.05));
      if (want > 0) {
        await new Promise<void>((resolve) => {
          video.onseeked = () => resolve();
          video.currentTime = want;
        });
      }
      const width = Math.max(1, Math.round((video.videoWidth / Math.max(1, video.videoHeight)) * height));
      return await toJpeg(video, width, height, 0.78);
    } finally {
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    }
  },
  async decodeAudio(blob) {
    // 8 kHz is plenty for peaks, and decodeAudioData resamples to the context's rate.
    const context = new OfflineAudioContext(1, 1, 8000);
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    return { samples: mixDown(channels), sampleRate: buffer.sampleRate };
  },
  async probe(blob, kind) {
    if (kind !== "image") return elementProbe(blob, kind);
    // Like the render, the picture is measured as shown: EXIF rotation applied.
    const bitmap = await createImageBitmap(blob);
    try {
      return { width: bitmap.width, height: bitmap.height, duration_us: null };
    } finally {
      bitmap.close();
    }
  },
};

async function readFile(store: KeyValueStore, projectId: string, path: string): Promise<Blob> {
  if (!path || path.split("/").some((part) => part === ".." || part === "")) throw new Error(`bad media path: ${path}`);
  const blob = await store.get<Blob>("media", mediaKey(projectId, path));
  if (!blob) throw new Error(`media file not found: ${path}`);
  return blob;
}

const cacheKey = (path: string, size: number, ...request: unknown[]): string =>
  shortHash(JSON.stringify([CACHE_VERSION, path, size, request])) + shortHash(`${path}|${request.join("|")}`);

export async function thumbnail(
  store: KeyValueStore,
  ops: PictureOps,
  projectId: string,
  path: string,
  kind: "image" | "video",
  atUs: number,
  height: number,
): Promise<Blob> {
  const source = await readFile(store, projectId, path);
  const h = thumbHeight(height);
  const at = kind === "video" ? Math.floor(Math.max(0, atUs) / 500_000) * 500_000 : 0;
  const key = mediaKey(projectId, `cache/thumbs/${cacheKey(path, source.size, kind, at, h)}.jpg`);
  const cached = await store.get<Blob>("media", key);
  if (cached) return cached;
  const jpeg = kind === "video" ? await ops.videoFrame(source, at, h) : (await ops.resize(source, h * 4, h)).jpeg;
  await store.put("media", key, jpeg);
  return jpeg;
}

export async function waveform(store: KeyValueStore, ops: PictureOps, projectId: string, path: string): Promise<Waveform> {
  const source = await readFile(store, projectId, path);
  const key = mediaKey(projectId, `cache/waves/${cacheKey(path, source.size, PEAKS_PER_SECOND)}.bin`);
  const cached = await store.get<Blob>("media", key);
  if (cached) return { rate: PEAKS_PER_SECOND, peaks: new Uint8Array(await cached.arrayBuffer()) };
  const { samples, sampleRate } = await ops.decodeAudio(source);
  const peaks = peaksFromSamples(samples, sampleRate);
  await store.put("media", key, new Blob([peaks]));
  return { rate: PEAKS_PER_SECOND, peaks };
}

interface ProxyAsset {
  id: string;
  kind: "image" | "video";
  path: string;
  width?: number | null;
  height?: number | null;
}

/** media.proxy: picture proxies in browser storage; {asset id: proxy path | null}. */
export function proxyHandler(store: KeyValueStore, ops: PictureOps, projectIdOf: (directory: string) => string): JobHandler {
  return async (ctx: JobContext) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const assets = (ctx.params.assets ?? []) as ProxyAsset[];
    const proxies: Record<string, string | null> = {};
    const errors: Record<string, string> = {};
    for (const [index, asset] of assets.entries()) {
      if (ctx.signal.aborted) throw new Error("cancelled");
      ctx.progress(index / Math.max(1, assets.length), `${index + 1}/${assets.length}`);
      try {
        if (asset.kind !== "image") {
          proxies[asset.id] = null;
          continue;
        }
        const big = asset.width && asset.height ? Math.max(asset.width, asset.height) > PROXY_IMAGE_MAX : true;
        if (BROWSER_IMAGES.test(asset.path) && !big) {
          proxies[asset.id] = null;
          continue;
        }
        const rel = proxyName(asset.path, "jpg");
        const key = mediaKey(projectId, rel);
        if (!(await store.get<Blob>("media", key))) {
          const source = await readFile(store, projectId, asset.path);
          const { jpeg, width, height } = await ops.resize(source, PROXY_IMAGE_MAX, PROXY_IMAGE_MAX);
          if (BROWSER_IMAGES.test(asset.path) && Math.max(width, height) <= PROXY_IMAGE_MAX) {
            proxies[asset.id] = null; // the size was unknown and turned out small
            continue;
          }
          await store.put("media", key, jpeg);
        }
        proxies[asset.id] = rel;
      } catch (error) {
        errors[asset.id] = String((error as Error).message ?? error).slice(0, 300);
      }
    }
    ctx.progress(1, `${assets.length} file(s)`);
    return { proxies, errors };
  };
}
