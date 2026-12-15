// Thumbnails and waveforms for the timeline canvas. The engine makes and caches them on disk
// (desktop: <project>/cache/, web: browser storage); here they are kept decoded in memory,
// a bounded number at a time, and fetched a few at once so a zoomed-out 60-minute project
// does not flood the engine.

import type { EngineApi } from "../engine/api";
import type { Waveform } from "../engine/types";
import { mediaFailed } from "./mediaStatus";

const MAX_THUMBS = 600;
const MAX_WAVES = 300;
const PARALLEL = 4;
/** Video thumbnails are asked for every half second of the source at most. */
export const THUMB_STEP_US = 500_000;

type Slot<T> = { value: T | null; failed: boolean };

export class TimelineMedia {
  private thumbs = new Map<string, Slot<ImageBitmap>>();
  private waves = new Map<string, Slot<Waveform>>();
  private queue: { key: string; run: () => Promise<void> }[] = [];
  private running = 0;
  private disposed = false;

  constructor(
    private readonly client: EngineApi,
    private readonly directory: string,
    private readonly onReady: () => void,
  ) {}

  get canThumbnail(): boolean {
    return !!this.client.thumbnail;
  }

  get canWaveform(): boolean {
    return !!this.client.waveform;
  }

  /** A thumbnail when it is ready; asks for it otherwise. */
  thumbnail(path: string, kind: "image" | "video", sourceUs: number, height: number): ImageBitmap | null {
    const client = this.client;
    if (!client.thumbnail) return null;
    const at = kind === "video" ? Math.floor(Math.max(0, sourceUs) / THUMB_STEP_US) * THUMB_STEP_US : 0;
    const key = `${path}|${kind}|${at}|${height}`;
    return this.get(this.thumbs, MAX_THUMBS, key, async () => {
      try {
        const blob = await client.thumbnail!(this.directory, path, kind, at, height);
        return await createImageBitmap(blob);
      } catch (e) {
        // A file the engine cannot read is shown as not loaded on its clip (ADR 0091).
        mediaFailed(path, e);
        throw e;
      }
    });
  }

  /** The nearest ready thumbnail of the same file and height, to show while others load. */
  anyThumbnail(path: string, kind: "image" | "video", height: number): ImageBitmap | null {
    const prefix = `${path}|${kind}|`;
    for (const [key, slot] of this.thumbs) {
      if (slot.value && key.startsWith(prefix) && key.endsWith(`|${height}`)) return slot.value;
    }
    return null;
  }

  waveform(path: string): Waveform | null {
    const client = this.client;
    if (!client.waveform) return null;
    return this.get(this.waves, MAX_WAVES, path, () => client.waveform!(this.directory, path));
  }

  private get<T>(map: Map<string, Slot<T>>, limit: number, key: string, load: () => Promise<T>): T | null {
    const slot = map.get(key);
    if (slot) {
      // Recently used entries move to the end; the oldest are dropped first.
      map.delete(key);
      map.set(key, slot);
      return slot.value;
    }
    const fresh: Slot<T> = { value: null, failed: false };
    map.set(key, fresh);
    this.enqueue(key, async () => {
      try {
        const value = await load();
        if (this.disposed || map.get(key) !== fresh) {
          if (value instanceof ImageBitmap) value.close();
          return;
        }
        fresh.value = value;
        this.onReady();
      } catch {
        fresh.failed = true; // stays in the map, so it is not asked again
      }
    });
    while (map.size > limit) {
      const [oldest, old] = map.entries().next().value as [string, Slot<T>];
      map.delete(oldest);
      if (old.value instanceof ImageBitmap) old.value.close();
    }
    return null;
  }

  private enqueue(key: string, run: () => Promise<void>): void {
    // The newest requests are for what is on screen now: they go first.
    this.queue.unshift({ key, run });
    // Old requests scrolled out of view long ago: forget them, so they are asked again later.
    while (this.queue.length > 200) {
      const dropped = this.queue.pop()!;
      this.thumbs.delete(dropped.key);
      this.waves.delete(dropped.key);
    }
    this.pump();
  }

  private pump(): void {
    while (this.running < PARALLEL && this.queue.length && !this.disposed) {
      const task = this.queue.shift()!;
      this.running++;
      void task.run().finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
    for (const slot of this.thumbs.values()) slot.value?.close();
    this.thumbs.clear();
    this.waves.clear();
  }
}
