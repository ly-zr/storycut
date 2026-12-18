// Sound of the preview through Web Audio (docs/timeline.md#предпросмотр, ADR 0011).
// Plays every clip the export mixes (audioMix.ts) with the same gain and fades. Short files
// (voice fragments, effects) are decoded into AudioBuffers and started sample-accurately at
// their place on the timeline; long ones (music, video sound) stream through <audio> elements
// routed into the same graph. While sound plays, the audio clock is the preview's clock, so
// pictures follow the voice and not the other way round. A clip at another speed streams
// through an element too, whose playback keeps the pitch, as the export's atempo does.

import { envelopeAt, type MixItem } from "./audioMix";
import { duckGain, type DuckPoint } from "./ducking";
import { envelopeRamp } from "./envelope";

/** Clips are started this far ahead of the playhead. */
const SCHEDULE_AHEAD_US = 3_000_000;
/** Files are loaded and decoded this far ahead. */
const PRELOAD_AHEAD_US = 15_000_000;
/** Files larger than this stream through an element instead of being decoded whole. */
const STREAM_BYTES = 16 * 1024 * 1024;
/** Decoded sound kept in memory (float32 samples). */
const KEEP_BYTES = 256 * 1024 * 1024;
/** A streamed element further than this from the clock is moved. */
const DRIFT_S = 0.15;
/** Scheduling never asks for a start closer than this to the audio clock. */
const MIN_LEAD_S = 0.02;

type Loaded =
  | { kind: "buffer"; buffer: AudioBuffer; bytes: number; blob: Blob; url?: string }
  | { kind: "stream"; url: string };

interface FileEntry {
  promise: Promise<void>;
  loaded: Loaded | null;
  failed: boolean;
  used: number;
}

interface Playing {
  item: MixItem;
  stop(): void;
  /** For streamed clips: kept at the clock's time on every update. */
  follow?(atUs: number): void;
}

/** Envelope corner points of a clip from `fromUs` on (local time): start, fade ends, end. */
export function envelopePoints(item: MixItem, fromUs: number): { at: number; gain: number }[] {
  const corners = [fromUs, item.fadeInUs, item.lengthUs - item.fadeOutUs, item.lengthUs];
  const points = [...new Set(corners.filter((c) => c >= fromUs && c <= item.lengthUs))].sort((a, b) => a - b);
  return points.map((at) => ({ at, gain: envelopeAt(item, at) }));
}

/**
 * Corners of the ducking gain of a clip from timeline time `fromUs` to its end: the curve's own
 * corners in between, so Web Audio's linear ramps draw exactly the curve the export applies.
 */
export function duckRamp(item: MixItem, points: readonly DuckPoint[], fromUs: number): { at: number; gain: number }[] {
  const end = item.startUs + item.lengthUs;
  const out = [{ at: fromUs, gain: duckGain(points, item.duck, fromUs) }];
  for (const p of points) {
    if (p.at > fromUs && p.at < end) out.push({ at: p.at, gain: duckGain(points, item.duck, p.at) });
  }
  out.push({ at: end, gain: duckGain(points, item.duck, end) });
  return out;
}

export class AudioMixer {
  private ctx: AudioContext | null = null;
  private output: AudioNode | null = null;
  private items: MixItem[] = [];
  private duck: readonly DuckPoint[] = [];
  private files = new Map<string, FileEntry>();
  private playing = new Map<string, Playing>();
  private clock = 0;
  private running = false;
  /** Audio clock ↔ timeline: context time `ctxStart` is timeline time `startUs`. */
  private anchor: { ctxStart: number; startUs: number } | null = null;

  constructor(private readonly load: (path: string) => Promise<Blob>) {}

  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof AudioContext === "undefined") return null;
    try {
      const ctx = new AudioContext({ latencyHint: "playback" });
      // A soft limiter: the export normalises loudness; the preview only must not clip.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.1;
      limiter.connect(ctx.destination);
      this.ctx = ctx;
      this.output = limiter;
    } catch {
      return null;
    }
    return this.ctx;
  }

  /** The clips to play and the ducking curve; a change while playing restarts what is scheduled. */
  setItems(items: MixItem[], duck: readonly DuckPoint[] = []): void {
    if (items === this.items && duck === this.duck) return;
    this.items = items;
    this.duck = duck;
    this.stopAll();
  }

  /**
   * The node a clip plays into: the output, or a gain node that follows the ducking curve from
   * timeline time `fromUs` (at context time `when`) on.
   */
  private ducked(ctx: AudioContext, item: MixItem, fromUs: number, when: number): { node: AudioNode; stop(): void } {
    if (item.duck >= 1 || !this.duck.length) return { node: this.output!, stop: () => undefined };
    const duck = ctx.createGain();
    const ramp = duckRamp(item, this.duck, fromUs);
    duck.gain.setValueAtTime(ramp[0]!.gain, when);
    for (const point of ramp.slice(1)) duck.gain.linearRampToValueAtTime(point.gain, when + (point.at - fromUs) / 1e6);
    duck.connect(this.output!);
    return { node: duck, stop: () => duck.disconnect() };
  }

  /**
   * The node a clip plays into before ducking: a gain node that follows the clip's volume
   * envelope from `local` µs into the clip (at context time `when`) on, or `next` itself.
   */
  private shaped(ctx: AudioContext, item: MixItem, local: number, when: number, next: AudioNode): { node: AudioNode; stop(): void } {
    if (!item.envelope.length) return { node: next, stop: () => undefined };
    const node = ctx.createGain();
    const ramp = envelopeRamp(item.envelope, local, item.lengthUs);
    node.gain.setValueAtTime(ramp[0]!.gain, when);
    for (const point of ramp.slice(1)) node.gain.linearRampToValueAtTime(point.gain, when + (point.at - local) / 1e6);
    node.connect(next);
    return { node, stop: () => node.disconnect() };
  }

  /** Starts playing; the clock is anchored once the context really runs. */
  start(): void {
    this.running = true;
    this.anchor = null;
    const ctx = this.context();
    if (ctx && ctx.state !== "running") void ctx.resume().catch(() => undefined);
  }

  /** Stops everything (pause or seek). */
  stop(): void {
    this.running = false;
    this.anchor = null;
    this.stopAll();
  }

  private stopAll(): void {
    for (const playing of this.playing.values()) playing.stop();
    this.playing.clear();
  }

  private contextNow(ctx: AudioContext): number {
    const stamp = typeof ctx.getOutputTimestamp === "function" ? ctx.getOutputTimestamp() : null;
    if (stamp?.contextTime && stamp.performanceTime) {
      return stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000;
    }
    return ctx.currentTime;
  }

  /**
   * The timeline time of the sound now playing. `fallbackUs` is the caller's own clock: it
   * is used until the audio context runs (autoplay rules) and anchors the audio clock then.
   */
  now(fallbackUs: number): number {
    const ctx = this.ctx;
    if (!this.running || !ctx || ctx.state !== "running") return fallbackUs;
    const at = this.contextNow(ctx);
    if (!this.anchor) {
      this.anchor = { ctxStart: at, startUs: fallbackUs };
      return fallbackUs;
    }
    return this.anchor.startUs + (at - this.anchor.ctxStart) * 1e6;
  }

  private ctxTimeOf(us: number): number {
    return this.anchor!.ctxStart + (us - this.anchor!.startUs) / 1e6;
  }

  /** Loads what is coming and starts the clips due within the schedule window. */
  update(atUs: number): void {
    const ctx = this.context();
    if (!ctx) return;
    for (const item of this.items) {
      if (item.startUs > atUs + PRELOAD_AHEAD_US) break;
      const end = item.startUs + item.lengthUs;
      if (end <= atUs) {
        this.playing.get(item.id)?.stop();
        this.playing.delete(item.id);
        continue;
      }
      const file = this.file(item.previewPath);
      if (!this.running || !this.anchor || ctx.state !== "running") continue;
      const playing = this.playing.get(item.id);
      if (playing) {
        playing.follow?.(atUs);
        continue;
      }
      if (item.startUs > atUs + SCHEDULE_AHEAD_US || !file.loaded) continue;
      const loaded = file.loaded;
      let started: Playing | null;
      if (loaded.kind === "stream") started = this.startStream(ctx, item, loaded.url, atUs);
      else if (item.speed === 1) started = this.startBuffer(ctx, item, loaded.buffer);
      else started = this.startStream(ctx, item, (loaded.url ??= URL.createObjectURL(loaded.blob)), atUs);
      if (started) this.playing.set(item.id, started);
    }
    for (const [id, playing] of this.playing) {
      if (playing.item.startUs + playing.item.lengthUs <= atUs) {
        playing.stop();
        this.playing.delete(id);
      }
    }
  }

  private startBuffer(ctx: AudioContext, item: MixItem, buffer: AudioBuffer): Playing | null {
    const when = Math.max(this.ctxTimeOf(item.startUs), ctx.currentTime + MIN_LEAD_S);
    // Timeline time at `when`, and how far into the clip that is.
    const local = Math.max(0, this.anchor!.startUs + (when - this.anchor!.ctxStart) * 1e6 - item.startUs);
    if (local >= item.lengthUs) return null;
    const offset = (item.inUs + local * item.speed) / 1e6;
    if (offset >= buffer.duration) return null;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = item.speed;
    const gain = ctx.createGain();
    const points = envelopePoints(item, local);
    gain.gain.setValueAtTime(points[0]?.gain ?? 0, when);
    for (const point of points.slice(1)) gain.gain.linearRampToValueAtTime(point.gain, when + (point.at - local) / 1e6);
    const duck = this.ducked(ctx, item, item.startUs + local, when);
    const shape = this.shaped(ctx, item, local, when, duck.node);
    source.connect(gain).connect(shape.node);
    const seconds = ((item.lengthUs - local) * item.speed) / 1e6;
    source.start(when, offset, Math.min(seconds, buffer.duration - offset));
    return {
      item,
      stop: () => {
        try {
          source.stop();
        } catch {
          // not started yet or already stopped
        }
        source.disconnect();
        gain.disconnect();
        shape.stop();
        duck.stop();
      },
    };
  }

  private startStream(ctx: AudioContext, item: MixItem, url: string, atUs: number): Playing | null {
    const el = new Audio();
    el.preload = "auto";
    el.src = url;
    el.playbackRate = item.speed;
    el.preservesPitch = true; // the default, stated: the export's atempo keeps the pitch too
    const node = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    const fromUs = Math.max(atUs, item.startUs);
    const duck = this.ducked(ctx, item, fromUs, this.ctxTimeOf(fromUs));
    const shape = this.shaped(ctx, item, fromUs - item.startUs, this.ctxTimeOf(fromUs), duck.node);
    node.connect(gain).connect(shape.node);
    const follow = (now: number) => {
      const local = now - item.startUs;
      gain.gain.value = local < 0 ? 0 : envelopeAt(item, local);
      if (local < 0) return;
      const want = (item.inUs + local * item.speed) / 1e6;
      if (el.readyState >= 1 && Math.abs(el.currentTime - want) > DRIFT_S) el.currentTime = want;
      if (el.paused && !el.ended) void el.play().catch(() => undefined);
    };
    follow(atUs);
    return {
      item,
      follow,
      stop: () => {
        el.pause();
        el.removeAttribute("src");
        node.disconnect();
        gain.disconnect();
        shape.stop();
        duck.stop();
      },
    };
  }

  private file(path: string): FileEntry {
    let entry = this.files.get(path);
    if (entry) {
      entry.used = ++this.clock;
      return entry;
    }
    const created: FileEntry = { promise: Promise.resolve(), loaded: null, failed: false, used: ++this.clock };
    created.promise = this.load(path)
      .then(async (blob) => {
        if (blob.size > STREAM_BYTES) {
          created.loaded = { kind: "stream", url: URL.createObjectURL(blob) };
          return;
        }
        const buffer = await this.context()!.decodeAudioData(await blob.arrayBuffer());
        created.loaded = { kind: "buffer", buffer, bytes: buffer.length * buffer.numberOfChannels * 4, blob };
        this.evict();
      })
      .catch((error: unknown) => {
        created.failed = true;
        console.warn(`preview sound: cannot load ${path}`, error);
      });
    this.files.set(path, created);
    return created;
  }

  private evict(): void {
    const inUse = new Set([...this.playing.values()].map((p) => p.item.previewPath));
    let total = 0;
    for (const entry of this.files.values()) if (entry.loaded?.kind === "buffer") total += entry.loaded.bytes;
    const old = [...this.files].sort((a, b) => a[1].used - b[1].used);
    for (const [path, entry] of old) {
      if (total <= KEEP_BYTES) break;
      if (entry.loaded?.kind !== "buffer" || inUse.has(path)) continue;
      total -= entry.loaded.bytes;
      if (entry.loaded.url) URL.revokeObjectURL(entry.loaded.url);
      this.files.delete(path);
    }
  }

  dispose(): void {
    this.stop();
    for (const entry of this.files.values()) if (entry.loaded?.url) URL.revokeObjectURL(entry.loaded.url);
    this.files.clear();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
