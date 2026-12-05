const US_PER_SECOND = 1_000_000;

/** Microseconds -> "HH:MM:SS:FF" (frames at the given fps). */
export function formatTimecode(us: number, fps: number): string {
  const totalFrames = Math.floor((Math.max(0, us) * fps) / US_PER_SECOND);
  const frames = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(frames)}`;
}

/** Microseconds -> "M:SS" or "H:MM:SS", for rulers and durations. */
export function formatDuration(us: number): string {
  const totalSeconds = Math.floor(Math.max(0, us) / US_PER_SECOND);
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export const seconds = (s: number) => Math.round(s * US_PER_SECOND);
