// When a graphic sounds (ADR 0030): the cues are read from the scene the template built, so every
// template — today's and future ones — sounds in step with its own animation without a sound
// track of its own. A layer that comes in gives a cue: "draw" when a line grows for a while,
// "swell" when a full-frame backdrop opens, "appear" otherwise; a layer may name its cue itself
// (`Layer.sound`). The end of the graphic gives one quiet "out". Close cues are merged and
// thinned, so a chart of twelve bars ticks softly instead of rattling.

import type { Key, Prop } from "../keys";
import type { CueKind, Layer, Scene } from "../scene";
import { LASTING } from "./props";

export interface Cue {
  /** Template time, seconds. */
  t: number;
  kind: CueKind;
  /** Seconds a "draw" lasts. */
  dur: number;
  /** Linear gain of the cue in the mix of the graphic. */
  gain: number;
}

/** How loud each moment is against the others: the blows carry, the exits whisper. */
export const CUE_GAIN: Record<CueKind, number> = {
  appear: 0.55,
  draw: 0.45,
  hit: 0.8,
  swell: 0.6,
  out: 0.35,
  // Props (ADR 0112): real objects, quiet.
  paper: 0.5,
  pen: 0.4,
  stamp: 0.8,
  tick: 0.35,
  type: 0.4,
  page: 0.45,
  pour: 0.4,
};
const PRIORITY: Record<CueKind, number> = { hit: 5, stamp: 5, swell: 4, paper: 4, draw: 3, pen: 3, tick: 3, type: 3, page: 3, pour: 3, appear: 2, out: 1 };

/** A grow shorter than this sounds as an appearance, not as a line being drawn. */
const DRAW_MIN = 0.6;
/** Cues closer than this become one; cues of one kind merge from further apart. */
const MERGE_S = 0.09;
const MERGE_SAME_S = 0.2;
/** At most this many cues sound within DENSITY_S. */
const DENSITY = 3;
const DENSITY_S = 0.4;
const MAX_DRAW = 6;

/** Properties that draw something progressively (lines, rings, routes, plates). */
const GROWING = ["grow", "reveal", "share"];

interface Span {
  t0: number;
  t1: number;
}

const keysOf = (prop: Prop | undefined): Key[] | null => (Array.isArray(prop) && prop.length > 1 ? prop : null);

/** The first time the property leaves zero: from its last key at zero to the key it rises to. */
export function riseOf(prop: Prop | undefined): Span | null {
  const keys = keysOf(prop);
  if (!keys) return null;
  for (let i = 1; i < keys.length; i++) {
    if (keys[i - 1]!.v <= 0.05 && keys[i]!.v > 0.05) {
      // A rise in several keys (eased by hand) ends where it stops climbing.
      let j = i;
      while (j + 1 < keys.length && keys[j + 1]!.v > keys[j]!.v + 1e-6) j++;
      return { t0: keys[i - 1]!.t, t1: keys[j]!.t };
    }
  }
  return null;
}

/** The last time the property falls back to zero: when the fall begins. */
export function fallOf(prop: Prop | undefined): number | null {
  const keys = keysOf(prop);
  if (!keys) return null;
  for (let i = keys.length - 1; i > 0; i--) if (keys[i]!.v <= 0.05 && keys[i - 1]!.v > 0.05) return keys[i - 1]!.t;
  return null;
}

/** The cue a layer gives when it comes in, or null. */
export function layerCue(layer: Layer, fullFrame: boolean): Cue | null {
  if (layer.sound === "none") return null;
  const props = layer.props ?? {};
  const shown = riseOf(props.opacity);
  const backdrop = riseOf(props.amount);
  let grow: Span | null = null;
  for (const name of GROWING) {
    const span = riseOf(props[name]);
    if (span && (!grow || span.t1 - span.t0 > grow.t1 - grow.t0)) grow = span;
  }
  const from = layer.from && layer.from > 0 ? layer.from : null;
  const start = Math.min(shown?.t0 ?? Infinity, grow?.t0 ?? Infinity, backdrop?.t0 ?? Infinity, from ?? Infinity);
  if (!Number.isFinite(start)) return null;
  const drawing = grow && grow.t1 - grow.t0 >= DRAW_MIN ? grow : null;
  let kind: CueKind = layer.sound ?? (drawing ? "draw" : backdrop ? (fullFrame ? "swell" : "appear") : "appear");
  if (kind === "swell" && !fullFrame && !layer.sound) kind = "appear";
  if (LASTING.has(kind)) {
    // A lasting prop sound follows the longest motion of the layer (the ink, the counter run).
    let span: Span | null = null;
    for (const [name, prop] of Object.entries(props)) {
      const rise = name === "opacity" ? null : riseOf(prop);
      if (rise && (!span || rise.t1 - rise.t0 > span.t1 - span.t0)) span = rise;
    }
    const t = layer.soundFor ? start : (span?.t0 ?? start);
    const dur = Math.min(MAX_DRAW, layer.soundFor ?? (span ? span.t1 - span.t0 : 1));
    return { t, kind, dur, gain: CUE_GAIN[kind] };
  }
  const t = kind === "draw" && drawing ? drawing.t0 : start;
  const dur = kind === "draw" ? Math.min(MAX_DRAW, drawing ? drawing.t1 - drawing.t0 : 1) : 0;
  return { t, kind, dur, gain: CUE_GAIN[kind] };
}

/** Merges cues that sound together and thins out crowds; sorted by time. */
export function mergeCues(cues: Cue[]): Cue[] {
  const sorted = [...cues].sort((a, b) => a.t - b.t || PRIORITY[b.kind] - PRIORITY[a.kind]);
  const out: Cue[] = [];
  for (const cue of sorted) {
    const last = out[out.length - 1];
    if (last && cue.t - last.t < (cue.kind === last.kind ? MERGE_SAME_S : MERGE_S)) {
      if (cue.kind === last.kind) {
        last.gain = Math.min(CUE_GAIN[last.kind] * 1.5, last.gain + CUE_GAIN[last.kind] * 0.2);
        last.dur = Math.max(last.dur, cue.dur);
      } else if (PRIORITY[cue.kind] > PRIORITY[last.kind]) out[out.length - 1] = { ...cue };
      continue;
    }
    // Lines drawn while another is still being drawn (bars of a chart, several routes) sound
    // as one longer stroke rather than a heap of them.
    const drawing = cue.kind === "draw" ? [...out].reverse().find((c) => c.kind === "draw") : undefined;
    if (drawing && drawing.t + drawing.dur > cue.t) {
      drawing.dur = Math.min(MAX_DRAW, Math.max(drawing.dur, cue.t + cue.dur - drawing.t));
      drawing.gain = Math.min(CUE_GAIN.draw * 1.4, drawing.gain + CUE_GAIN.draw * 0.1);
      continue;
    }
    // A swell covers the small things that come in with it.
    if (last?.kind === "swell" && cue.t - last.t < 0.3 && (cue.kind === "appear" || cue.kind === "out")) continue;
    const recent = out.filter((c) => cue.t - c.t < DENSITY_S);
    if (recent.length >= DENSITY && PRIORITY[cue.kind] <= PRIORITY.appear) continue;
    out.push({ ...cue });
  }
  return out;
}

/** The cues of a scene of `duration` seconds. */
export function sceneCues(scene: Scene, duration: number, fullFrame = false): Cue[] {
  const cues: Cue[] = [];
  let leaves = Infinity;
  for (const layer of scene.layers) {
    const cue = layerCue(layer, fullFrame);
    if (cue && cue.t < duration - 0.05) cues.push(cue);
    const props = layer.props ?? {};
    for (const name of ["opacity", "amount", ...GROWING]) {
      const fall = fallOf(props[name]);
      if (fall !== null && fall >= duration * 0.5) leaves = Math.min(leaves, fall);
    }
    if (layer.to !== undefined && layer.to >= duration * 0.5 && layer.to < duration) leaves = Math.min(leaves, layer.to);
  }
  // A full-frame graphic opens with a swell even when its layers fade in quietly (maps).
  if (fullFrame && !cues.some((c) => c.t < 0.3 && c.kind === "swell")) cues.push({ t: 0, kind: "swell", dur: 0, gain: CUE_GAIN.swell });
  if (Number.isFinite(leaves) && leaves < duration - 0.1) cues.push({ t: leaves, kind: "out", dur: 0, gain: CUE_GAIN.out });
  return mergeCues(cues);
}
