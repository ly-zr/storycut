// The editor's media library and frame replacement (ADR 0015).
//
// The library lists the project's pictures, videos and sounds (voice-over fragments are left
// out: the voice track shows them). The user's own files come in through media.import jobs.
// A library item goes onto the timeline by drag and drop or a double click; "Replace" swaps
// the picture of a clip, keeping its place, length, filters, fades and transitions.

import type { AudioAsset, Clip, LibraryAsset, MediaAsset, Project, Scene, Timeline, Track, TrackKind } from "../engine/types";
import { clipEnd, clipLength } from "./compositor";
import { finish, MIN_CLIP_US, type NewId } from "./edit";
import { STILL_PUSH, chooseMotion, isKenBurns, type KenBurnsMotion } from "./kenBurns";
import { patchScenes, scenesOf } from "./storyboard";

/** A picture dropped on the timeline lasts this long (the length of a scene). */
export const PICTURE_US = 5_000_000;

/** File types the media library imports, by kind (the engines check the same list). */
export const IMPORT_TYPES: Record<"image" | "video" | "audio", string[]> = {
  image: ["jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff"],
  video: ["mp4", "m4v", "mov", "webm", "mkv", "avi"],
  audio: ["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac"],
};
export const IMPORT_EXTENSIONS = Object.values(IMPORT_TYPES).flat();

export type LibraryFilter = "all" | "image" | "video" | "audio";

/** Track kinds where library items may go now; the overlay track is not rendered yet. */
const VISUAL_TRACKS = new Set<TrackKind>(["main_video"]);
const SOUND_TRACKS = new Set<TrackKind>(["music", "sfx", "voice"]);

/** Music generators (ADR 0035): what they make is music, not voice-over. */
const MUSIC_GENERATORS = new Set(["ace_step"]);
const isVoice = (asset: LibraryAsset): boolean =>
  asset.kind === "audio" && asset.origin?.type === "generated" && !MUSIC_GENERATORS.has(asset.origin.provider ?? "");

/** Assets of the library, in the order they came into the project. */
export function libraryAssets(project: Project, filter: LibraryFilter = "all", query = ""): LibraryAsset[] {
  const needle = query.trim().toLowerCase();
  return (Object.values(project.assets) as LibraryAsset[]).filter((asset) => {
    if (!asset || typeof asset !== "object" || !("kind" in asset) || isVoice(asset)) return false;
    if (filter !== "all" && asset.kind !== filter) return false;
    if (!needle) return true;
    const text = [fileName(asset.path), asset.origin?.author, asset.origin?.provider, asset.origin?.license].filter(Boolean).join(" ");
    return text.toLowerCase().includes(needle);
  });
}

export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** How many clips use each asset. */
export function usage(project: Project): Map<string, number> {
  const counts = new Map<string, number>();
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) {
      if (clip.asset_id) counts.set(clip.asset_id, (counts.get(clip.asset_id) ?? 0) + 1);
    }
  }
  return counts;
}

// -- import -----------------------------------------------------------------------------------

/** One file of a finished media.import job. */
export interface ImportedItem {
  name: string;
  path?: string;
  kind?: "image" | "video" | "audio";
  width?: number | null;
  height?: number | null;
  duration_us?: number | null;
  error?: string;
}

export interface ImportOutcome {
  project: Project;
  /** Asset ids of the imported files, in the order they were picked. */
  assetIds: string[];
  failed: { name: string; error: string }[];
}

const randomId = (): string => crypto.randomUUID().replaceAll("-", "");

/** Adds the files of a media.import job to the project's assets; a file already there is reused. */
export function addImported(project: Project, items: ImportedItem[], newId: () => string = randomId): ImportOutcome {
  const assets: Record<string, unknown> = { ...project.assets };
  const byPath = new Map(Object.entries(assets).map(([id, a]) => [(a as { path?: string }).path, id]));
  const assetIds: string[] = [];
  const failed: ImportOutcome["failed"] = [];
  for (const item of items) {
    if (item.error || !item.path || !item.kind) {
      failed.push({ name: item.name, error: item.error ?? "no file" });
      continue;
    }
    const existing = byPath.get(item.path);
    if (existing) {
      assetIds.push(existing);
      continue;
    }
    const id = newId();
    const origin = { type: "user", provider: null, url: null, author: null, license: null, attribution: null, prompt: null, seed: null, model: null } as const;
    const asset: LibraryAsset =
      item.kind === "audio"
        ? ({ id, kind: "audio", path: item.path, proxy_path: null, width: null, height: null, duration_us: item.duration_us ?? 0, origin } satisfies AudioAsset)
        : ({
            id,
            kind: item.kind,
            path: item.path,
            proxy_path: null,
            width: item.width ?? 0,
            height: item.height ?? 0,
            duration_us: item.kind === "video" ? (item.duration_us ?? null) : null,
            origin,
          } satisfies MediaAsset);
    assets[id] = asset;
    byPath.set(item.path, id);
    assetIds.push(id);
  }
  return { project: assetIds.length ? { ...project, assets } : project, assetIds, failed };
}

// -- placing on the timeline ------------------------------------------------------------------

/** Whether an asset of this kind may go onto a track of this kind. */
export function accepts(trackKind: TrackKind, assetKind: LibraryAsset["kind"]): boolean {
  return assetKind === "audio" ? SOUND_TRACKS.has(trackKind) : VISUAL_TRACKS.has(trackKind);
}

/** The track an asset goes to: the one under the mouse when it fits, else the usual one. */
export function targetTrack(timeline: Timeline, assetKind: LibraryAsset["kind"], preferred?: string | null): Track | null {
  const under = preferred ? timeline.tracks.find((t) => t.id === preferred) : undefined;
  if (under && !under.locked && accepts(under.kind, assetKind)) return under;
  const usual: TrackKind = assetKind === "audio" ? "music" : "main_video";
  return timeline.tracks.find((t) => t.kind === usual && !t.locked) ?? null;
}

const baseTransform = (): Clip["transform"] => ({ scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] });

/** The "static" motion of chooseMotion: a slow push into the centre. */
const isStill = (m: KenBurnsMotion): boolean =>
  m.pattern === "drift" && Math.abs(m.to.zoom - m.from.zoom) <= STILL_PUSH + 0.01 && m.from.cx === m.to.cx && m.from.cy === m.to.cy;

/** Ken Burns motion for a picture on the main track, seeded so the result is reproducible. */
function pictureMotion(seed: string, lengthUs: number, asset: MediaAsset, resolution: [number, number], still: boolean): Clip["motion"] {
  const [w, h] = resolution;
  const motion = chooseMotion(seed, lengthUs, asset.width || w, asset.height || h, w / h, { previous: null, lastZoom: null }, still ? "static" : "ken_burns");
  return motion as unknown as Clip["motion"];
}

/**
 * Puts an asset onto a track at `atUs`: into the free space there (a time inside a clip means
 * right after it). Pictures last PICTURE_US, videos and sounds their own length, both cut
 * short by the next clip. Null when there is no room.
 */
export function insertAsset(
  timeline: Timeline,
  trackId: string,
  asset: LibraryAsset,
  atUs: number,
  newId: NewId,
  resolution: [number, number],
): { timeline: Timeline; clipId: string } | null {
  const track = timeline.tracks.find((t) => t.id === trackId);
  if (!track || track.locked || !accepts(track.kind, asset.kind)) return null;
  let start = Math.max(0, Math.round(atUs));
  const inside = track.clips.find((c) => c.start_us <= start && clipEnd(c) > start);
  if (inside) start = clipEnd(inside);
  const next = track.clips.find((c) => c.start_us >= start);
  const room = (next ? next.start_us : Infinity) - start;
  const own = asset.kind === "image" ? PICTURE_US : asset.duration_us ?? 0;
  const length = Math.min(own, room);
  if (!(length >= MIN_CLIP_US)) return null;
  const clipId = newId("clip");
  const clip: Clip = {
    id: clipId,
    asset_id: asset.id,
    template_id: null,
    start_us: start,
    in_us: 0,
    out_us: Math.round(length),
    speed: 1,
    transform: baseTransform(),
    motion: asset.kind === "image" ? pictureMotion(`motion:${clipId}`, length, asset, resolution, false) : null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    // Music goes down under the voice by default (ADR 0032).
    audio: asset.kind === "audio" ? { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking: track.kind === "music" } : null,
    params: {},
  };
  const result = finish(
    timeline,
    timeline.tracks.map((t) => (t.id === trackId ? { ...t, clips: [...t.clips, clip] } : t)),
  );
  return result && { timeline: result, clipId };
}

// -- replacing a clip's picture ---------------------------------------------------------------

/** A clip whose picture may be replaced: a picture or video on an unlocked picture track. */
export function replaceable(project: Project, clipId: string): { clip: Clip; track: Track } | null {
  for (const track of project.timeline.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (!clip) continue;
    if (track.locked || !(track.kind === "main_video" || track.kind === "overlay_video") || !clip.asset_id) return null;
    return { clip, track };
  }
  return null;
}

/** The scenes a clip shows (set by the automatic assembly). */
export function clipScenes(project: Project, clip: Clip): Scene[] {
  const ids = Array.isArray(clip.params?.scene_ids) ? (clip.params.scene_ids as unknown[]).map(String) : [];
  const scenes = scenesOf(project);
  return ids.map((id) => scenes.find((s) => s.id === id)).filter((s): s is Scene => !!s);
}

/**
 * The clip with another picture or video: same place, length, speed, filters, fades and
 * transition. The framing starts over (crop and placement of the old picture make no sense
 * for the new one) and a picture gets new Ken Burns motion of the same kind. A video shorter
 * than the clip shortens the clip.
 */
export function replaceClipAsset(
  timeline: Timeline,
  clipId: string,
  asset: MediaAsset,
  resolution: [number, number],
): Timeline | null {
  const track = timeline.tracks.find((t) => t.clips.some((c) => c.id === clipId));
  if (!track || track.locked || !(track.kind === "main_video" || track.kind === "overlay_video")) return null;
  const old = track.clips.find((c) => c.id === clipId)!;
  if (old.asset_id === asset.id) return null;
  let span = old.out_us - old.in_us;
  if (asset.kind === "video") {
    if (!asset.duration_us) return null;
    span = Math.min(span, asset.duration_us);
  }
  const length = Math.round(span / old.speed);
  if (length < MIN_CLIP_US) return null;
  const oldMotion = isKenBurns(old.motion) ? old.motion : null;
  const motion =
    asset.kind === "image" && (oldMotion || track.kind === "main_video")
      ? pictureMotion(`motion:${clipId}:${asset.id}`, length, asset, resolution, !!oldMotion && isStill(oldMotion))
      : null;
  const clip: Clip = {
    ...old,
    asset_id: asset.id,
    in_us: 0,
    out_us: Math.round(span),
    transform: baseTransform(),
    motion,
    // A video's own sound stays off, as with assembled clips.
    audio: null,
  };
  const fit = Math.min(clipLength(clip), clipLength(old));
  const clamp = (v: number) => Math.max(0, Math.min(v, fit));
  clip.fade_in_us = clamp(clip.fade_in_us);
  clip.fade_out_us = clamp(clip.fade_out_us);
  return finish(
    timeline,
    timeline.tracks.map((t) => (t.id === track.id ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? clip : c)) } : t)),
  );
}

/**
 * The scenes of a replaced clip now show the new asset, so assembling again keeps the choice.
 * Only scenes that showed the old asset change; `candidateId` names the candidate it came from.
 */
export function chooseForScenes(project: Project, clip: Clip, assetId: string, candidateId: string | null): Project {
  const ids = clipScenes(project, clip)
    .filter((s) => s.chosen === clip.asset_id)
    .map((s) => s.id);
  if (!ids.length) return project;
  return patchScenes(project, ids, (scene) => ({ ...scene, chosen: assetId, chosen_candidate: candidateId, media_error: null }));
}

// -- trimmed fragments (ADR 0083) --------------------------------------------------------------

/** Result of a finished media.trim job. */
export interface TrimmedItem {
  path: string;
  width: number | null;
  height: number | null;
  duration_us: number | null;
}

/**
 * Adds a fragment cut from a video as a new asset. It keeps the source's origin (provider,
 * author, license, link): a fragment is the same work, so the attribution stays.
 */
export function addTrimmed(project: Project, sourceId: string, item: TrimmedItem, newId: () => string = randomId): { project: Project; assetId: string } {
  const existing = Object.entries(project.assets).find(([, a]) => (a as { path?: string }).path === item.path);
  if (existing) return { project, assetId: existing[0] };
  const source = project.assets[sourceId] as MediaAsset | undefined;
  if (!source || source.kind !== "video") throw new Error("not a video asset");
  const id = newId();
  const asset: MediaAsset = {
    id,
    kind: "video",
    path: item.path,
    proxy_path: null,
    width: item.width ?? source.width,
    height: item.height ?? source.height,
    duration_us: item.duration_us,
    origin: { ...source.origin },
  };
  return { project: { ...project, assets: { ...project.assets, [id]: asset } }, assetId: id };
}
