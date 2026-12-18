/** Length of "this scene only" playback (ADR 0118). */
export const SCENE_WINDOW_US = 5_000_000;

/** ~5 s around a moment, kept inside the video: where "this scene only" plays from and to. */
export function sceneWindow(at: number, duration: number, length = SCENE_WINDOW_US): { start: number; end: number } {
  const len = Math.min(length, Math.max(0, duration));
  const start = Math.max(0, Math.min(at - len / 2, duration - len));
  return { start, end: start + len };
}
