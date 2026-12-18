// Where the media files of the open project are on their way to the editor (ADR 0091): the
// preview and the timeline load them from the engine, a large video can take a while, and a
// file that never arrived (an interrupted download, a deleted file) would otherwise show as a
// black frame. The preview writes here what it loads; the timeline adds thumbnails that failed;
// both draw "Loading… n%" or "File not loaded" with a way to replace it.

import type { TFunction } from "i18next";

export type MediaState = { state: "loading"; progress: number | null } | { state: "failed"; error: string } | { state: "ready" };

const states = new Map<string, MediaState>();
const listeners = new Set<() => void>();
let version = 0;
let pending = false;

/** Listeners hear of changes at most once a frame (progress comes in many small steps). */
function changed(): void {
  version++;
  if (pending) return;
  pending = true;
  const run = () => {
    pending = false;
    for (const l of [...listeners]) l();
  };
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(run);
  else queueMicrotask(run);
}

/** The state of a file (path relative to the project folder); undefined when not asked for. */
export const mediaState = (path: string): MediaState | undefined => states.get(path);

export function setMediaState(path: string, state: MediaState): void {
  const old = states.get(path);
  if (old && JSON.stringify(old) === JSON.stringify(state)) return;
  states.set(path, state);
  changed();
}

/** A file is loading: its share 0..1 when the size is known. */
export const mediaLoading = (path: string, progress: number | null = null): void =>
  setMediaState(path, { state: "loading", progress: progress === null ? null : Math.round(Math.max(0, Math.min(1, progress)) * 100) / 100 });

export const mediaFailed = (path: string, error: unknown): void =>
  setMediaState(path, { state: "failed", error: error instanceof Error ? error.message : String(error) });

export const mediaReady = (path: string): void => setMediaState(path, { state: "ready" });

/** Forgets every state (another project is opened, or the file is to be loaded again). */
export function clearMediaStates(path?: string): void {
  if (path === undefined) states.clear();
  else states.delete(path);
  changed();
}

/** For useSyncExternalStore: a number that changes with every change. */
export const mediaStatesVersion = (): number => version;

export function onMediaStates(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The text of a state on a clip or over the preview, null when there is nothing to say. */
export function mediaStateText(state: MediaState | undefined, t: TFunction): string | null {
  if (!state || state.state === "ready") return null;
  if (state.state === "failed") return t("media.notLoaded");
  return state.progress === null ? t("media.loading") : t("media.loadingShare", { percent: Math.round(state.progress * 100) });
}
