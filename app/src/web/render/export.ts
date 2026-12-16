// Export in the web version (render.export): the twin of engine/storycut_engine/render.
// Frames are drawn by the same compositors as the preview (WebGL 2, or canvas without it), encoded by WebCodecs (H.264)
// and muxed into MP4 by mp4-muxer. Sound is mixed block by block like the Python engine,
// measured (BS.1770 integrated loudness) and brought to -14 LUFS, then encoded (AAC, or Opus
// where the browser has no AAC encoder). The file goes into the site's private storage (OPFS)
// and the interface offers it for download (ADR 0009).

import { FileSystemWritableFileStreamTarget, Muxer } from "mp4-muxer";
import type { Clip, Project } from "../../engine/types";
import { HEADROOM, mixItems, STEMS, type Stem } from "../../lib/audioMix";
import { duckCurve, timelineDuck, type DuckPoint } from "../../lib/ducking";
import { envelopeCurve, type EnvelopeCorner } from "../../lib/envelope";
import { clipEnd, clipsAt, Compositor, sourceTime, type FrameSource } from "../../lib/compositor";
import { LutCache, lutPaths } from "../../lib/filters";
import { GlCompositor, type PictureCompositor } from "../../lib/glCompositor";
import { drawSubtitles, hasSubtitles, loadSubtitleFonts, subtitleTrack, toSrt } from "../../lib/subtitles";
import { drawGraphics, graphicClips, loadGraphicsAssets, themeOf } from "../../motion/graphics";
import { isSoundPath, soundFile } from "../../motion/sound/sound";
import { CancelledError, type JobHandler } from "../jobQueue";
import { mediaKey } from "../pipeline/media";
import type { KeyValueStore } from "../storage";
import { integratedLoudness, LoudnessMeter } from "./loudness";
import { wavHeader } from "./wav";
import { oriented } from "../../lib/frame";

export const RENDERS_DIR = "renders";
const RATE = 48_000;
const CHANNELS = 2;
const BLOCK_S = 10;
const TARGET_LUFS = -14;
const TARGET_PEAK_DB = -1;
/** Parts shown in the progress ("3/20"), as in the desktop export; nothing is cached by part. */
const PART_SECONDS = 180;
const KEYFRAME_S = 2;

interface Preset {
  id: "youtube_1080p" | "youtube_1440p" | "youtube_4k" | "draft_720p";
  width: number;
  height: number;
  videoKbps: number;
  audioKbps: number;
  /** File name ending after the video's name, as in the desktop export. */
  suffix: string;
}

/** The desktop presets (render/encode.py) but the master copy: browsers have no ProRes encoder. */
export const PRESETS: Record<string, Preset> = {
  youtube_1080p: { id: "youtube_1080p", width: 1920, height: 1080, videoKbps: 12_000, audioKbps: 320, suffix: "" },
  youtube_1440p: { id: "youtube_1440p", width: 2560, height: 1440, videoKbps: 24_000, audioKbps: 320, suffix: "_1440p" },
  youtube_4k: { id: "youtube_4k", width: 3840, height: 2160, videoKbps: 45_000, audioKbps: 320, suffix: "_4k" },
  draft_720p: { id: "draft_720p", width: 1280, height: 720, videoKbps: 4_000, audioKbps: 192, suffix: "_draft" },
};

const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`COM${n}`, `LPT${n}`])]);

/** Audio-only presets (ADR 0098): the stem they keep (null: everything) and the file suffix. */
export const AUDIO_PRESETS: Record<string, { stem: string | null; suffix: string }> = {
  audio_voice: { stem: "voice", suffix: "_voice" },
  audio_mix: { stem: null, suffix: "_audio" },
};

/** A file name Windows accepts, made from the project title (as in the Python engine). */
export function safeName(title: string): string {
  let name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim();
  name = name.replace(/^\.+|\.+$/g, "").trim().slice(0, 80).trim();
  if (!name) name = "video";
  if (RESERVED.has(name.toUpperCase().split(".")[0]!)) name = `_${name}`;
  return name;
}

export const frameTime = (index: number, fps: number) => Math.round((index * 1_000_000) / fps);
export const frameCount = (durationUs: number, fps: number) => Math.max(1, Math.ceil((durationUs * fps) / 1_000_000));

export function mainClips(project: Project): Clip[] {
  return project.timeline.tracks
    .filter((t) => t.kind === "main_video" && !t.hidden)
    .flatMap((t) => t.clips.filter((c) => c.asset_id !== null))
    .sort((a, b) => a.start_us - b.start_us);
}

export const FADE_IN_US = 500_000;
export const FADE_OUT_US = 1_500_000;

/** The export option "Fade in and out" (ADR 0091, mirrors add_end_fades): changes the clips in place. */
export function addEndFades(clips: Clip[]): void {
  if (!clips.length) return;
  const first = clips.reduce((a, b) => (b.start_us < a.start_us ? b : a));
  const last = clips.reduce((a, b) => (clipEnd(b) > clipEnd(a) ? b : a));
  first.fade_in_us = Math.max(first.fade_in_us, FADE_IN_US);
  last.fade_out_us = Math.max(last.fade_out_us, FADE_OUT_US);
}

export function timelineDuration(project: Project): number {
  return Math.max(project.timeline.duration_us, ...project.timeline.tracks.flatMap((t) => t.clips.map(clipEnd)));
}

interface AssetRef {
  kind: string;
  path: string;
}
const assetOf = (project: Project, id: string | null) =>
  id ? ((project.assets as Record<string, AssetRef | undefined>)[id] ?? null) : null;

// -- OPFS -----------------------------------------------------------------------------------
async function opfsDir(parts: string[], create: boolean): Promise<FileSystemDirectoryHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
}

/** A finished render of the project, from the site's private storage. */
export async function readRender(projectId: string, path: string): Promise<Blob> {
  const parts = path.split("/");
  const name = parts.pop()!;
  const dir = await opfsDir(["storycut", projectId, ...parts], false);
  return (await dir.getFileHandle(name)).getFile();
}

/** Removes the renders of a deleted project. */
export async function removeRenders(projectId: string): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return;
  try {
    const root = await opfsDir(["storycut"], false);
    await root.removeEntry(projectId, { recursive: true });
  } catch {
    // nothing stored
  }
}

// -- sound ----------------------------------------------------------------------------------
interface AudioItem {
  path: string;
  start: number; // samples
  inUs: number;
  length: number; // samples
  speed: number;
  gain: number;
  fadeIn: number; // samples
  fadeOut: number;
  /** Lowest gain under the voice; 1 — no ducking (ADR 0032). */
  duck: number;
  /** Volume envelope (ADR 0034). */
  envelope: EnvelopeCorner[];
  stem: Stem;
}

export function audioItems(project: Project): AudioItem[] {
  return mixItems(project).map((item) => ({
    path: item.path,
    start: Math.round((item.startUs * RATE) / 1e6),
    inUs: item.inUs,
    length: Math.max(1, Math.round((item.lengthUs * RATE) / 1e6)),
    speed: item.speed,
    gain: item.gain,
    fadeIn: Math.round((item.fadeInUs * RATE) / 1e6),
    fadeOut: Math.round((item.fadeOutUs * RATE) / 1e6),
    duck: item.duck,
    envelope: item.envelope,
    stem: item.stem ?? "effects",
  }));
}

/** The clip's samples on the timeline (stereo, 48 kHz) with gain and fades. */
async function decodeItem(store: KeyValueStore, projectId: string, item: AudioItem, duck: DuckPoint[]): Promise<[Float32Array, Float32Array]> {
  // Sounds of graphics are synthesized, not stored (ADR 0030).
  const blob = isSoundPath(item.path) ? await soundFile(item.path) : await store.get<Blob>("media", mediaKey(projectId, item.path));
  if (!blob) throw new Error(`audio file not found: ${item.path}`);
  // decodeAudioData resamples to the context's rate.
  const context = new OfflineAudioContext(CHANNELS, 1, RATE);
  const buffer = await context.decodeAudioData(await blob.arrayBuffer());
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
  const outL = new Float32Array(item.length);
  const outR = new Float32Array(item.length);
  const first = (item.inUs * RATE) / 1e6;
  const ducking = duckCurve(duck, item.duck, item.start, item.length, RATE);
  const shaped = envelopeCurve(item.envelope, item.length, RATE);
  for (let i = 0; i < item.length; i++) {
    // Speed by resampling (the desktop keeps the pitch with atempo; voice clips run at 1×).
    const at = Math.floor(first + i * item.speed);
    if (at >= left.length) break;
    let gain = item.gain;
    if (i < item.fadeIn) gain *= i / item.fadeIn;
    const fromEnd = item.length - i;
    if (fromEnd <= item.fadeOut) gain *= (fromEnd - 1) / item.fadeOut;
    if (ducking) gain *= ducking[i]!;
    if (shaped) gain *= shaped[i]!;
    outL[i] = left[at]! * gain;
    outR[i] = right[at]! * gain;
  }
  return [outL, outR];
}

/** Mixes the timeline block by block; decoded clips are kept only while they sound. */
class Mixer {
  private next = 0;
  private active: { start: number; samples: [Float32Array, Float32Array] }[] = [];

  constructor(
    private readonly store: KeyValueStore,
    private readonly projectId: string,
    private readonly items: AudioItem[],
    private readonly duck: DuckPoint[],
  ) {}

  async block(b0: number, b1: number): Promise<[Float32Array, Float32Array]> {
    while (this.next < this.items.length && this.items[this.next]!.start < b1) {
      const item = this.items[this.next++]!;
      this.active.push({ start: item.start, samples: await decodeItem(this.store, this.projectId, item, this.duck) });
    }
    const left = new Float32Array(b1 - b0);
    const right = new Float32Array(b1 - b0);
    for (const { start, samples } of this.active) {
      const lo = Math.max(b0, start);
      const hi = Math.min(b1, start + samples[0].length);
      for (let i = lo; i < hi; i++) {
        left[i - b0]! += samples[0][i - start]!;
        right[i - b0]! += samples[1][i - start]!;
      }
    }
    this.active = this.active.filter((a) => a.start + a.samples[0].length > b1);
    for (let i = 0; i < left.length; i++) {
      left[i]! *= HEADROOM;
      right[i]! *= HEADROOM;
    }
    return [left, right];
  }
}

// -- encoders -------------------------------------------------------------------------------
const VIDEO_CODECS: Record<Preset["id"], string[]> = {
  // High, Main, Baseline at level 4.0 (1080p30) / 3.1 (720p30).
  youtube_1080p: ["avc1.640028", "avc1.4d0028", "avc1.420028"],
  // Level 5.0 holds 1440p30, 5.1 holds 2160p30. HEVC first for 4K, as on the desktop
  // (Main profile, level 5.1); browsers without a HEVC encoder fall back to H.264.
  youtube_1440p: ["avc1.640032", "avc1.4d0032"],
  youtube_4k: ["hvc1.1.6.L153.B0", "avc1.640033", "avc1.4d0033"],
  draft_720p: ["avc1.64001f", "avc1.4d001f", "avc1.42001f"],
};

const isHevc = (codec: string) => codec.startsWith("hvc1") || codec.startsWith("hev1");

async function videoConfig(preset: Preset, fps: number): Promise<VideoEncoderConfig> {
  for (const codec of VIDEO_CODECS[preset.id]) {
    const config: VideoEncoderConfig = {
      codec,
      width: preset.width,
      height: preset.height,
      bitrate: preset.videoKbps * 1000,
      framerate: fps,
      ...(isHevc(codec) ? { hevc: { format: "hevc" } } : { avc: { format: "avc" } }),
    } as VideoEncoderConfig;
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // a browser that does not know the codec string throws instead of answering
    }
  }
  throw new Error(`this browser cannot encode ${preset.width}×${preset.height} video (WebCodecs)`);
}

async function audioConfig(preset: Preset): Promise<[AudioEncoderConfig, "aac" | "opus"]> {
  const base = { sampleRate: RATE, numberOfChannels: CHANNELS };
  const aac: AudioEncoderConfig = { ...base, codec: "mp4a.40.2", bitrate: preset.audioKbps * 1000 };
  if ((await AudioEncoder.isConfigSupported(aac)).supported) return [aac, "aac"];
  const opus: AudioEncoderConfig = { ...base, codec: "opus", bitrate: Math.min(256, preset.audioKbps) * 1000 };
  if ((await AudioEncoder.isConfigSupported(opus)).supported) return [opus, "opus"];
  throw new Error("this browser cannot encode audio (WebCodecs)");
}

/** Waits until the encoder's queue is short, so frames do not pile up in memory. */
async function drain(encoder: VideoEncoder | AudioEncoder, max: number): Promise<void> {
  while (encoder.encodeQueueSize > max) {
    await new Promise<void>((resolve) => encoder.addEventListener("dequeue", () => resolve(), { once: true }));
  }
}

// -- pictures -------------------------------------------------------------------------------
/** Decoded sources of the clips on screen; dropped when their clips end. */
class Sources {
  private readonly images = new Map<string, ImageBitmap>();
  private readonly videos = new Map<string, { video: HTMLVideoElement; url: string }>();

  constructor(
    private readonly store: KeyValueStore,
    private readonly projectId: string,
    private readonly project: Project,
    private readonly maxW: number,
    private readonly maxH: number,
  ) {}

  private async blob(path: string): Promise<Blob> {
    const blob = await this.store.get<Blob>("media", mediaKey(this.projectId, path));
    if (!blob) throw new Error(`media file not found: ${path}`);
    return blob;
  }

  /** The clip's picture at timeline time `t`, decoded and (for videos) seeked. */
  async frame(clip: Clip, t: number): Promise<FrameSource | null> {
    const asset = assetOf(this.project, clip.asset_id);
    if (!asset) return null;
    if (asset.kind === "image") {
      let bitmap = this.images.get(asset.path);
      if (!bitmap) {
        const blob = await this.blob(asset.path);
        const full = await createImageBitmap(blob);
        // Pictures larger than twice the frame are scaled down once (the zoom never needs more).
        const scale = Math.min(1, (2 * this.maxW) / full.width, (2 * this.maxH) / full.height);
        if (scale < 1) {
          bitmap = await createImageBitmap(blob, {
            resizeWidth: Math.round(full.width * scale),
            resizeHeight: Math.round(full.height * scale),
            resizeQuality: "high",
          });
          full.close();
        } else bitmap = full;
        this.images.set(asset.path, bitmap);
      }
      return { image: bitmap, width: bitmap.width, height: bitmap.height };
    }
    if (asset.kind === "video") {
      let entry = this.videos.get(asset.path);
      if (!entry) {
        const video = document.createElement("video");
        video.muted = true;
        video.preload = "auto";
        const url = URL.createObjectURL(await this.blob(asset.path));
        video.src = url;
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve();
          video.onerror = () => reject(new Error(`cannot decode video: ${asset.path}`));
        });
        entry = { video, url };
        this.videos.set(asset.path, entry);
      }
      const { video } = entry;
      const target = Math.min(Math.max(0, video.duration - 0.001), sourceTime(clip, t) / 1e6);
      if (Math.abs(video.currentTime - target) > 0.001) {
        await new Promise<void>((resolve) => {
          video.addEventListener("seeked", () => resolve(), { once: true });
          video.currentTime = target;
        });
      }
      return { image: video, width: video.videoWidth, height: video.videoHeight };
    }
    return null;
  }

  /** Drops sources that no clip from `t` on needs. */
  release(clips: Clip[], fromIndex: number): void {
    const needed = new Set<string>();
    for (let i = Math.max(0, fromIndex - 3); i < Math.min(clips.length, fromIndex + 3); i++) {
      const asset = assetOf(this.project, clips[i]!.asset_id);
      if (asset) needed.add(asset.path);
    }
    for (const [path, bitmap] of this.images) {
      if (!needed.has(path)) {
        bitmap.close();
        this.images.delete(path);
      }
    }
    for (const [path, { video, url }] of this.videos) {
      if (!needed.has(path)) {
        video.removeAttribute("src");
        URL.revokeObjectURL(url);
        this.videos.delete(path);
      }
    }
  }

  dispose(): void {
    this.release([], 0);
  }
}

// -- the job --------------------------------------------------------------------------------
export function exportHandler(
  store: KeyValueStore,
  loadProject: (projectId: string) => Promise<Project>,
  projectIdOf: (directory: string) => string,
): JobHandler {
  return async (ctx) => {
    const started = performance.now();
    const check = () => {
      if (ctx.signal.aborted) throw new CancelledError();
    };
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const audioOnly = AUDIO_PRESETS[String(ctx.params.preset ?? "")];
    if (audioOnly) return exportAudio(ctx, store, await loadProject(projectId), projectId, audioOnly, started, check);
    if (typeof VideoEncoder === "undefined" || typeof AudioEncoder === "undefined") {
      throw new Error("this browser has no WebCodecs: export works in Chrome or Edge");
    }
    const named = PRESETS[String(ctx.params.preset ?? "youtube_1080p")];
    if (!named) throw new Error(`unknown preset: ${String(ctx.params.preset)}`);
    const project = await loadProject(projectId);
    // A Short renders a tall frame (ADR 0087).
    const [width, height] = oriented([named.width, named.height], project.settings.resolution);
    const preset: Preset = { ...named, width, height };
    const fps = project.settings.fps;
    const duration = timelineDuration(project);
    const clips = mainClips(project);
    // `!(x > 0)` also catches NaN from a malformed clip.
    if (!(duration > 0) || !clips.length) throw new Error("the timeline is empty: assemble the video first");
    if (ctx.params.fade === true) addEndFades(clips);

    // 1. Loudness of the whole mix (measured while mixing, like ebur128 in the desktop export).
    const items = audioItems(project);
    const duck = timelineDuck(project.timeline);
    const totalSamples = Math.ceil((duration * RATE) / 1e6);
    const blockSamples = RATE * BLOCK_S;
    const gain = await mixGain(new Mixer(store, projectId, items, duck), totalSamples, blockSamples, (f) => ctx.progress(0.06 * f, "audio"), check);
    ctx.progress(0.06, "loudness");

    // 2. Encoders and the file.
    const [vConfig, aSetup] = await Promise.all([videoConfig(preset, fps), audioConfig(preset)]);
    const [aConfig, audioCodec] = aSetup;
    const name = safeName(String(ctx.params.name ?? "") || project.title);
    const suffix = preset.suffix;
    const relative = `${RENDERS_DIR}/${name}/${name}${suffix}.mp4`;
    const dir = await opfsDir(["storycut", projectId, RENDERS_DIR, name], true);
    const handle = await dir.getFileHandle(`${name}${suffix}.mp4`, { create: true });
    const writable = await handle.createWritable();
    const muxer = new Muxer({
      target: new FileSystemWritableFileStreamTarget(writable),
      video: { codec: isHevc(vConfig.codec) ? "hevc" : "avc", width: preset.width, height: preset.height, frameRate: fps },
      audio: { codec: audioCodec, numberOfChannels: CHANNELS, sampleRate: RATE },
      fastStart: false,
      firstTimestampBehavior: "offset",
    });
    let failure: unknown = null;
    const videoEncoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => (failure = e) });
    const audioEncoder = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: (e) => (failure = e) });
    videoEncoder.configure(vConfig);
    audioEncoder.configure(aConfig);

    const makeCanvas = () => {
      const c = document.createElement("canvas");
      c.width = preset.width;
      c.height = preset.height;
      return c;
    };
    // WebGL 2 where available (filters on the GPU), the canvas compositor otherwise.
    let canvas = makeCanvas();
    let compositor: PictureCompositor | null = GlCompositor.create(canvas);
    if (!compositor) {
      canvas = makeCanvas(); // a canvas that tried WebGL cannot give a 2D context
      compositor = new Compositor(canvas.getContext("2d", { alpha: false, willReadFrequently: true })!);
    }
    // Graphics and subtitles are drawn over the composed frame on a 2D canvas (the picture may
    // be WebGL), with the preview's own code (ADR 0016, 0018).
    const subtitled = hasSubtitles(project.timeline);
    const subtitleClips = subtitled ? subtitleTrack(project.timeline)!.clips : [];
    const graphics = graphicClips(project.timeline);
    let overlay: CanvasRenderingContext2D | null = null;
    if (subtitled || graphics.length) {
      await Promise.all([loadSubtitleFonts(), loadGraphicsAssets(themeOf(project.timeline), graphics, project.language)]);
      overlay = makeCanvas().getContext("2d", { alpha: false })!;
    }
    const luts = new LutCache(async (path) => {
      const blob = await store.get<Blob>("media", mediaKey(projectId, path));
      if (!blob) throw new Error(`LUT file not found: ${path}`);
      return blob;
    });
    await luts.preload(lutPaths(clips));
    const sources = new Sources(store, projectId, project, preset.width, preset.height);
    const frames = frameCount(duration, fps);
    const parts = Math.max(1, Math.ceil(frames / (PART_SECONDS * fps)));
    const mixer = new Mixer(store, projectId, items, duck);
    let frame = 0;
    let finished = false;
    try {
      // 3. Sound and picture block by block, so the file interleaves them.
      for (let b0 = 0; b0 < totalSamples || frame < frames; b0 += blockSamples) {
        if (b0 < totalSamples) {
          const b1 = Math.min(totalSamples, b0 + blockSamples);
          const [left, right] = await mixer.block(b0, b1);
          const planar = new Float32Array(left.length * 2);
          for (let i = 0; i < left.length; i++) {
            planar[i] = Math.max(-1, Math.min(1, left[i]! * gain));
            planar[left.length + i] = Math.max(-1, Math.min(1, right[i]! * gain));
          }
          const data = new AudioData({
            format: "f32-planar",
            sampleRate: RATE,
            numberOfFrames: left.length,
            numberOfChannels: CHANNELS,
            timestamp: Math.round((b0 * 1e6) / RATE),
            data: planar,
          });
          audioEncoder.encode(data);
          data.close();
        }
        const untilUs = Math.round(((b0 + blockSamples) * 1e6) / RATE);
        while (frame < frames && frameTime(frame, fps) < untilUs) {
          check();
          if (failure) throw failure;
          const t = frameTime(frame, fps);
          const active = clipsAt(clips, t);
          const decoded = new Map<Clip, FrameSource | null>();
          for (const clip of active) decoded.set(clip, await sources.frame(clip, t));
          compositor.draw(clips, t, (clip) => decoded.get(clip) ?? null, (path) => luts.get(path));
          let picture: HTMLCanvasElement = canvas;
          if (overlay && (clipsAt(subtitleClips, t).length || clipsAt(graphics, t).length)) {
            overlay.drawImage(canvas, 0, 0);
            drawGraphics(overlay, project.timeline, project.language, t, fps, preset.width, preset.height);
            drawSubtitles(overlay, project.timeline, t, preset.width, preset.height);
            picture = overlay.canvas;
          }
          const video = new VideoFrame(picture, { timestamp: t, duration: frameTime(frame + 1, fps) - t });
          videoEncoder.encode(video, { keyFrame: frame % (KEYFRAME_S * fps) === 0 });
          video.close();
          await drain(videoEncoder, 4);
          if (frame % fps === 0) {
            const index = clips.findIndex((c) => clipEnd(c) > t);
            sources.release(clips, index < 0 ? clips.length : index);
            const part = Math.min(parts, Math.floor(frame / (PART_SECONDS * fps)) + 1);
            ctx.progress(0.08 + (0.89 * frame) / frames, `${part}/${parts}`);
          }
          frame++;
        }
        await drain(audioEncoder, 2);
      }
      ctx.progress(0.97, "joining");
      await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
      if (failure) throw failure;
      muxer.finalize();
      await writable.close();
      finished = true;
    } finally {
      compositor.dispose?.();
      sources.dispose();
      if (videoEncoder.state !== "closed") videoEncoder.close();
      if (audioEncoder.state !== "closed") audioEncoder.close();
      if (!finished) {
        await writable.abort().catch(() => undefined);
        await dir.removeEntry(handle.name).catch(() => undefined);
      }
    }
    const size = (await handle.getFile()).size;
    // The subtitles as a file for YouTube, next to the video.
    const srt = toSrt(project.timeline);
    let subtitlesPath: string | null = null;
    if (srt) {
      const srtHandle = await dir.getFileHandle(`${name}${suffix}.srt`, { create: true });
      const srtWritable = await srtHandle.createWritable();
      await srtWritable.write(new Blob([srt], { type: "application/x-subrip" }));
      await srtWritable.close();
      subtitlesPath = `${RENDERS_DIR}/${name}/${name}${suffix}.srt`;
    }
    // 4. Stems: each mixed apart with the gain of the whole mix (ADR 0067).
    const stems: string[] = [];
    if (ctx.params.stems) {
      ctx.progress(0.98, "stems");
      const stemsDir = await opfsDir(["storycut", projectId, RENDERS_DIR, name, "stems"], true);
      for (const stem of STEMS) {
        const own = items.filter((item) => item.stem === stem);
        const file = `${name}_${stem}.wav`;
        if (!own.length) {
          await stemsDir.removeEntry(file).catch(() => undefined);
          continue;
        }
        await writeStem(stemsDir, file, new Mixer(store, projectId, own, duck), totalSamples, blockSamples, gain, check);
        stems.push(`${RENDERS_DIR}/${name}/stems/${file}`);
      }
    }
    return {
      path: relative,
      absolute_path: "",
      preset: preset.id,
      encoder: `webcodecs:${vConfig.codec}`,
      encoder_note: null,
      duration_us: duration,
      size_bytes: size,
      parts,
      reused_parts: 0,
      seconds: Math.round((performance.now() - started) / 100) / 10,
      audio_codec: audioCodec,
      subtitles_path: subtitlesPath,
      stems,
    };
  };
}

/**
 * The first pass over a mix: the gain to -14 LUFS, limited so the sample peak stays under
 * -1 dBFS; a silent mix stays silent.
 */
async function mixGain(mixer: Mixer, totalSamples: number, blockSamples: number, progress: (f: number) => void, check: () => void): Promise<number> {
  const meter = new LoudnessMeter(RATE);
  let peak = 0;
  for (let b0 = 0; b0 < totalSamples; b0 += blockSamples) {
    check();
    const b1 = Math.min(totalSamples, b0 + blockSamples);
    const [left, right] = await mixer.block(b0, b1);
    meter.add(left, right);
    for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!));
    progress(b1 / totalSamples);
  }
  const lufs = integratedLoudness(meter.energies());
  let gain = 1 / HEADROOM;
  if (Number.isFinite(lufs) && lufs > -70) {
    gain = 10 ** ((TARGET_LUFS - lufs) / 20);
    if (peak > 0) gain = Math.min(gain, 10 ** (TARGET_PEAK_DB / 20) / peak);
  }
  return gain;
}

/**
 * Only the sound, for another video editor (ADR 0098): a 32-bit float WAV file the length of
 * the timeline at -14 LUFS. MP3 needs FFmpeg: the desktop engine writes it.
 */
async function exportAudio(
  ctx: Parameters<JobHandler>[0],
  store: KeyValueStore,
  project: Project,
  projectId: string,
  preset: { stem: string | null; suffix: string },
  started: number,
  check: () => void,
): Promise<Record<string, unknown>> {
  const duration = timelineDuration(project);
  if (!(duration > 0)) throw new Error("the timeline is empty: assemble the video first");
  const items = audioItems(project).filter((item) => preset.stem === null || item.stem === preset.stem);
  if (!items.length) throw new Error(preset.stem ? "there is no voice-over on the timeline" : "the timeline has no sound");
  const duck = timelineDuck(project.timeline);
  const totalSamples = Math.ceil((duration * RATE) / 1e6);
  const blockSamples = RATE * BLOCK_S;
  const gain = await mixGain(new Mixer(store, projectId, items, duck), totalSamples, blockSamples, (f) => ctx.progress(0.5 * f, "audio"), check);
  ctx.progress(0.5, "loudness");
  const name = safeName(String(ctx.params.name ?? "") || project.title);
  const dir = await opfsDir(["storycut", projectId, RENDERS_DIR, name], true);
  const file = `${name}${preset.suffix}.wav`;
  await writeStem(dir, file, new Mixer(store, projectId, items, duck), totalSamples, blockSamples, gain, check);
  const srt = toSrt(project.timeline);
  const srtFile = `${name}${preset.suffix}.srt`;
  if (srt) {
    const srtWritable = await (await dir.getFileHandle(srtFile, { create: true })).createWritable();
    await srtWritable.write(new Blob([srt], { type: "application/x-subrip" }));
    await srtWritable.close();
  } else {
    await dir.removeEntry(srtFile).catch(() => undefined);
  }
  return {
    path: `${RENDERS_DIR}/${name}/${file}`,
    absolute_path: "",
    preset: String(ctx.params.preset),
    encoder: "pcm_f32le",
    encoder_note: null,
    duration_us: duration,
    size_bytes: (await (await dir.getFileHandle(file)).getFile()).size,
    parts: 0,
    reused_parts: 0,
    seconds: Math.round((performance.now() - started) / 100) / 10,
    subtitles_path: srt ? `${RENDERS_DIR}/${name}/${srtFile}` : null,
    stems: [],
  };
}

/** One stem as a 32-bit float WAV file the length of the video (not clipped: float). */
async function writeStem(
  dir: FileSystemDirectoryHandle,
  file: string,
  mixer: Mixer,
  totalSamples: number,
  blockSamples: number,
  gain: number,
  check: () => void,
): Promise<void> {
  const handle = await dir.getFileHandle(file, { create: true });
  const writable = await handle.createWritable();
  let finished = false;
  try {
    await writable.write(wavHeader(totalSamples, CHANNELS, RATE));
    for (let b0 = 0; b0 < totalSamples; b0 += blockSamples) {
      check();
      const b1 = Math.min(totalSamples, b0 + blockSamples);
      const [left, right] = await mixer.block(b0, b1);
      const interleaved = new Float32Array(left.length * 2);
      for (let i = 0; i < left.length; i++) {
        interleaved[2 * i] = left[i]! * gain;
        interleaved[2 * i + 1] = right[i]! * gain;
      }
      // WAV is little-endian, like every platform browsers run on.
      await writable.write(interleaved);
    }
    await writable.close();
    finished = true;
  } finally {
    if (!finished) {
      await writable.abort().catch(() => undefined);
      await dir.removeEntry(file).catch(() => undefined);
    }
  }
}
