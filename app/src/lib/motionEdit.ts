// Editing the motion of picture clips by hand in the inspector (roadmap 2026-12-16):
// the pattern, its strength, the focus point, the easing, exact start and end frames and
// "pick again". Changes apply to every selected picture clip as one undo step.
import type { Clip, MediaAsset, Project, Timeline, Track } from "../engine/types";
import { clipLength } from "./compositor";
import { finish } from "./edit";
import { lookOf, normalizeFilters, type Filter } from "./filters";
import {
  buildMotion,
  motionRect,
  chooseMotion,
  ensureMoving,
  isKenBurns,
  seededRandom,
  type Easing,
  type KenBurnsMotion,
  type KenBurnsPattern,
  type Viewpoint,
} from "./kenBurns";

const PICTURE_TRACKS = new Set(["main_video", "overlay_video"]);

export interface MotionOptions {
  resolution: [number, number];
  /** A Short: stronger motion (ADR 0089). */
  lively?: boolean;
}

/** What one changes; anything left out keeps its current value. */
export interface MotionChange {
  pattern?: KenBurnsPattern;
  strength?: number;
  /** null: no fixed focus, the picture's thirds are used again. */
  focus?: { cx: number; cy: number } | null;
  easing?: Easing;
  /** Handheld sway, 0..1 (0 = none). */
  handheld?: number;
}

/** Keeps the handheld sway of `current` on a rebuilt motion. */
const withHandheld = (motion: KenBurnsMotion, handheld: number | undefined): KenBurnsMotion =>
  handheld ? { ...motion, handheld } : motion;

/** The picture of a clip whose motion can be edited: a still image on a picture track. */
function pictureOf(clip: Clip, track: Track, assets: Project["assets"]): MediaAsset | null {
  if (!PICTURE_TRACKS.has(track.kind) || !clip.asset_id) return null;
  const asset = assets[clip.asset_id] as MediaAsset | undefined;
  return asset?.kind === "image" ? asset : null;
}

/** Whether the motion of a clip can be edited here. */
export const hasEditableMotion = (clip: Clip, track: Track, assets: Project["assets"]): boolean => !!pictureOf(clip, track, assets);

/** The clip's Ken Burns motion, if it has one. */
export const motionOf = (clip: Clip): KenBurnsMotion | null => (isKenBurns(clip.motion) ? clip.motion : null);

function mapPictures(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  assets: Project["assets"],
  change: (clip: Clip, asset: MediaAsset) => KenBurnsMotion | null,
): Timeline | null {
  let touched = false;
  const tracks = timeline.tracks.map((track) => {
    if (track.locked) return track;
    const clips = track.clips.map((clip) => {
      if (!ids.has(clip.id)) return clip;
      const asset = pictureOf(clip, track, assets);
      if (!asset) return clip;
      const motion = change(clip, asset);
      if (!motion) return clip;
      touched = true;
      return { ...clip, motion: motion as unknown as Record<string, unknown> };
    });
    return { ...track, clips };
  });
  return touched ? finish(timeline, tracks) : null;
}

const size = (asset: MediaAsset, [w, h]: [number, number]): [number, number] => [asset.width || w, asset.height || h];

/** The pixel size of a clip's picture, or null when it has none whose motion can be edited. */
export function pictureSize(clip: Clip, track: Track, assets: Project["assets"], resolution: [number, number]): [number, number] | null {
  const asset = pictureOf(clip, track, assets);
  return asset ? size(asset, resolution) : null;
}

/** The viewpoint whose window is `rect` (picture pixels): the inverse of `viewRect`. */
export function rectToView(rect: { x: number; y: number; w: number }, srcW: number, srcH: number, outAspect: number): Viewpoint {
  const coverW = srcW / srcH > outAspect ? srcH * outAspect : srcW;
  const w = Math.min(coverW, Math.max(1, rect.w));
  const h = w / outAspect;
  const x = Math.min(srcW - w, Math.max(0, rect.x));
  const y = Math.min(srcH - h, Math.max(0, rect.y));
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { zoom: round(Math.min(4, coverW / w)), cx: round((x + w / 2) / srcW), cy: round((y + h / 2) / srcH) };
}

/**
 * The point of the picture under a spot of the frame: `u`, `v` (0..1 of the frame) seen through
 * the motion's window at `t` (0..1 of the clip). Without a motion the whole picture is shown.
 * Returns 0..1 of the picture, clamped.
 */
export function pointOnPicture(
  motion: KenBurnsMotion | null,
  t: number,
  srcW: number,
  srcH: number,
  outAspect: number,
  u: number,
  v: number,
): { cx: number; cy: number } {
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const rect = motion ? motionRect(motion, clamp(t), srcW, srcH, outAspect) : { x: 0, y: 0, w: srcW, h: srcH };
  const round = (x: number) => Math.round(clamp(x) * 1000) / 1000;
  return { cx: round((rect.x + u * rect.w) / srcW), cy: round((rect.y + v * rect.h) / srcH) };
}

/** Sets the pattern, strength, focus or easing of the selected pictures. */
export function setMotion(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  change: MotionChange,
  assets: Project["assets"],
  options: MotionOptions,
): Timeline | null {
  const [outW, outH] = options.resolution;
  return mapPictures(timeline, ids, assets, (clip, asset) => {
    const current = motionOf(clip);
    const handheld = change.handheld ?? current?.handheld;
    const onlyPace = change.pattern === undefined && change.strength === undefined && change.focus === undefined;
    if (current && onlyPace) {
      // The frames stay as they are; only the speed curve or the sway changes.
      const next: KenBurnsMotion = { ...current, easing: change.easing ?? current.easing };
      if (handheld) next.handheld = handheld;
      else delete next.handheld;
      return JSON.stringify(next) === JSON.stringify(current) ? null : next;
    }
    let pattern = change.pattern ?? current?.pattern ?? "zoom_in";
    // Strength and focus need a pattern to build from: own frames become a zoom in.
    if (pattern === "custom") pattern = "zoom_in";
    const focus = change.focus === null ? undefined : (change.focus ?? current?.focus);
    const [w, h] = size(asset, options.resolution);
    const built = buildMotion(
      { pattern, strength: change.strength ?? current?.strength ?? 1, focus, easing: change.easing ?? current?.easing ?? "linear", lively: options.lively },
      clipLength(clip),
      w,
      h,
      outW / outH,
      seededRandom(`motion:${clip.id}`),
    );
    return withHandheld(built, handheld);
  });
}

/** "Pick again": a new automatic motion, unlike the current one, keeping the easing. */
export function reshuffleMotion(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  assets: Project["assets"],
  options: MotionOptions,
  salt: string,
): Timeline | null {
  const [outW, outH] = options.resolution;
  return mapPictures(timeline, ids, assets, (clip, asset) => {
    const current = motionOf(clip);
    const [w, h] = size(asset, options.resolution);
    const lastZoom = current?.pattern === "zoom_in" || current?.pattern === "zoom_out" ? current.pattern : null;
    const motion = chooseMotion(`motion:${clip.id}:${salt}`, clipLength(clip), w, h, outW / outH, {
      previous: current?.pattern ?? null,
      lastZoom,
      lively: options.lively,
    });
    return withHandheld({ ...motion, easing: current?.easing ?? "linear" }, current?.handheld);
  });
}

const clampView = (v: Viewpoint): Viewpoint => ({
  zoom: Math.min(4, Math.max(1, v.zoom)),
  cx: Math.min(1, Math.max(0, v.cx)),
  cy: Math.min(1, Math.max(0, v.cy)),
});

/** Exact start and end frames of one picture: its motion becomes "own frames". */
export function setMotionFrames(
  timeline: Timeline,
  id: string,
  from: Viewpoint,
  to: Viewpoint,
  assets: Project["assets"],
): Timeline | null {
  return mapPictures(timeline, new Set([id]), assets, (clip) => {
    const current = motionOf(clip);
    const motion: KenBurnsMotion = { type: "ken_burns", pattern: "custom", from: clampView(from), to: clampView(to), easing: current?.easing ?? "linear" };
    // A still picture is never static: equal frames get a slow push.
    return withHandheld(ensureMoving(motion), current?.handheld);
  });
}

/** The value all `values` share, or undefined when they differ. */
export function shared<T>(values: T[]): T | undefined {
  const first = values[0];
  return values.every((v) => JSON.stringify(v) === JSON.stringify(first)) ? first : undefined;
}

/** The darkening around a focused detail: strong, small, soft-edged. */
export const DETAIL_LIGHT = { amount: 0.65, size: 0.18 };

/**
 * "Focus on a detail" (roadmap 2026-12-16): the camera moves in to the focus point and the
 * rest of the frame darkens, through the vignette with its centre where the detail is seen
 * half-way through the clip. Without a focus point, the centre of the picture.
 */
export function focusDetail(
  timeline: Timeline,
  ids: ReadonlySet<string>,
  assets: Project["assets"],
  options: MotionOptions,
): Timeline | null {
  const [outW, outH] = options.resolution;
  const aspect = outW / outH;
  const lights = new Map<string, Filter>();
  const moved = mapPictures(timeline, ids, assets, (clip, asset) => {
    const current = motionOf(clip);
    const focus = current?.focus ?? { cx: 0.5, cy: 0.5 };
    const [w, h] = size(asset, options.resolution);
    const motion = withHandheld(
      buildMotion(
        { pattern: "zoom_in", strength: Math.max(1.5, current?.strength ?? 1), focus, easing: current?.easing ?? "ease", lively: options.lively },
        clipLength(clip),
        w,
        h,
        aspect,
      ),
      current?.handheld,
    );
    const r = motionRect(motion, 0.5, w, h, aspect);
    const x = Math.min(1, Math.max(0, (focus.cx * w - r.x) / r.w));
    const y = Math.min(1, Math.max(0, (focus.cy * h - r.y) / r.h));
    lights.set(clip.id, { type: "vignette", params: { ...DETAIL_LIGHT, x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 } });
    return motion;
  });
  if (!moved) return null;
  return finish(
    moved,
    moved.tracks.map((track) =>
      track.locked
        ? track
        : {
            ...track,
            clips: track.clips.map((clip) => {
              const light = lights.get(clip.id);
              return light ? { ...clip, filters: [...(clip.filters ?? []).filter((f) => f.type !== "vignette"), light] } : clip;
            }),
          },
    ),
  );
}

/** An area highlight: centre and size as shares of the frame (ADR 0115). */
export interface AreaBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How much a new area highlight darkens the rest of the frame. */
export const AREA_DIM = 0.6;

/** The area highlight of a clip, or null without one. */
export function areaOf(clip: Clip): (AreaBox & { amount: number }) | null {
  const look = lookOf(clip.filters);
  return look.area.amount > 0 ? { x: look.area.x, y: look.area.y, w: look.area.w, h: look.area.h, amount: look.area.amount } : null;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The box kept inside the frame and at least 2 % in each direction. */
export function clampArea(box: AreaBox): AreaBox {
  const w = Math.min(1, Math.max(0.02, box.w));
  const h = Math.min(1, Math.max(0.02, box.h));
  return {
    x: round3(Math.min(1 - w / 2, Math.max(w / 2, box.x))),
    y: round3(Math.min(1 - h / 2, Math.max(h / 2, box.y))),
    w: round3(w),
    h: round3(h),
  };
}

/**
 * Sets (or, with null, removes) the area highlight of clips: the box stays as it is, the rest
 * of the frame darkens by `amount` (the clip's current one, else AREA_DIM).
 */
export function setArea(timeline: Timeline, ids: ReadonlySet<string>, box: AreaBox | null, amount?: number): Timeline | null {
  let changed = false;
  const tracks = timeline.tracks.map((track) =>
    track.locked
      ? track
      : {
          ...track,
          clips: track.clips.map((clip) => {
            if (!ids.has(clip.id)) return clip;
            changed = true;
            const rest = (clip.filters ?? []).filter((f) => f.type !== "area");
            if (!box) return { ...clip, filters: rest };
            const params = { ...clampArea(box), amount: round3(amount ?? areaOf(clip)?.amount ?? AREA_DIM) };
            return { ...clip, filters: normalizeFilters([...rest, { type: "area", params }]) };
          }),
        },
  );
  return changed ? finish(timeline, tracks) : null;
}

/** The area as the "area" parameter of a graphics template: left, top, width, height in per cent. */
export function areaParam(box: AreaBox): string {
  const r = (v: number) => Math.round(v * 1000) / 10;
  return [r(box.x - box.w / 2), r(box.y - box.h / 2), r(box.w), r(box.h)].join(" ");
}
