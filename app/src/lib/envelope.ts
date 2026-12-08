// Volume envelope of a clip: key points of its gain (docs/project-format.md, ADR 0034). The music
// swells before a climax and falls silent for a key line through it. Points are kept in the
// time of the source file (like in_us/out_us), so trimming or splitting a clip keeps them on
// the same sound. The gain between points is linear in amplitude and holds its first and last
// values outside them, so the preview (Web Audio linear ramps), the web export and the desktop
// render (engine/storycut_engine/render/envelope.py) apply the very same function.

/** At or below this the clip is silent. */
export const SILENT_DB = -60;
export const MAX_ENVELOPE_DB = 12;

export interface EnvelopePoint {
  /** Time in the source file (µs), as in_us and out_us. */
  at_us: number;
  gain_db: number;
}

/** A corner of the envelope in the clip's own time on the timeline (µs from its start). */
export interface EnvelopeCorner {
  at: number;
  gain: number;
}

export function envelopeDbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= SILENT_DB) return 0;
  return 10 ** (Math.min(MAX_ENVELOPE_DB, db) / 20);
}

/**
 * Corners of a clip's envelope in its own timeline time, sorted; of points at one time only
 * the last one counts. Empty — the clip keeps its gain.
 */
export function envelopeCorners(points: readonly EnvelopePoint[] | undefined, inUs: number, speed: number): EnvelopeCorner[] {
  if (!points?.length) return [];
  const sorted = points
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => Number.isFinite(p.at_us))
    .sort((a, b) => a.p.at_us - b.p.at_us || a.i - b.i);
  const out: EnvelopeCorner[] = [];
  for (const { p } of sorted) {
    const corner = { at: (p.at_us - inUs) / (speed || 1), gain: envelopeDbToGain(p.gain_db) };
    if (out.length && out[out.length - 1]!.at === corner.at) out[out.length - 1] = corner;
    else out.push(corner);
  }
  return out;
}

/** The envelope's gain at `local` µs into the clip: linear between corners, held outside them. */
export function envelopeGain(corners: readonly EnvelopeCorner[], local: number): number {
  const first = corners[0];
  if (!first) return 1;
  const last = corners[corners.length - 1]!;
  if (local <= first.at) return first.gain;
  if (local >= last.at) return last.gain;
  let lo = 0;
  let hi = corners.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (corners[mid]!.at <= local) lo = mid;
    else hi = mid;
  }
  const p = corners[lo]!;
  const q = corners[hi]!;
  return p.gain + ((q.gain - p.gain) * (local - p.at)) / (q.at - p.at);
}

/**
 * Corners from `fromUs` to `toUs` (clip time): the values at both ends and the envelope's own
 * corners between them, so linear ramps through them draw the envelope exactly.
 */
export function envelopeRamp(corners: readonly EnvelopeCorner[], fromUs: number, toUs: number): EnvelopeCorner[] {
  const out = [{ at: fromUs, gain: envelopeGain(corners, fromUs) }];
  for (const c of corners) if (c.at > fromUs && c.at < toUs) out.push(c);
  out.push({ at: toUs, gain: envelopeGain(corners, toUs) });
  return out;
}

/** The envelope's gain of `length` samples of the clip (`rate` Hz), or null when it has none. */
export function envelopeCurve(corners: readonly EnvelopeCorner[], length: number, rate: number): Float32Array | null {
  if (!corners.length) return null;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = envelopeGain(corners, (i * 1e6) / rate);
  return out;
}
