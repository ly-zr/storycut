// Step 10: automatic assembly. The storyboard becomes a timeline: the scenes' pictures go to
// the main video track with Ken Burns motion and transitions, the voice-over fragments to
// the voice track, chapters become markers. The assembly is deterministic: assembling the
// same project again gives the same timeline (ADR 0007).

import type { Clip, Marker, MediaAsset, Project, Scene, Timeline, Track, TrackKind } from "../engine/types";
import { normalizeFilters } from "./filters";
import { directorArea, directorCamera, directorMotion } from "./director";
import { chooseMotion, continueMotion, ensureMoving, isKenBurns, MATCH_CUT_SHARE, seededRandom, type KenBurnsMotion, type MotionContext } from "./kenBurns";
import { hasVisual, narrationLayout, retimeScenes, type NarrationLayout } from "./storyboard";
import { pickTransitions, SHORT_POOLS, toClipType } from "./transitions";
import { assemblyLook, assemblyPools } from "./seriesPreset";
import { BOOKEND_JOINT_US, bookendClip, bookendsOf, briefWithBookends, introUs, shiftForBookends, type Bookends } from "./bookends";
import { durationsOf, framedTimes, moveFollowing, sceneTimesOf } from "./retime";
import { isShortProject } from "./frame";
import { segmentWindow } from "./voice";
import { scriptOf } from "./wizard";

/** Silence before the voice starts, and the picture held after it ends. */
export const LEAD_IN_US = 500_000;
export const TAIL_US = 2_000_000;
/** The video comes out of black and goes back into it. */

/** A Short starts talking at once, ends right after the voice and loops back (ADR 0089). */
export const SHORT_LEAD_IN_US = 100_000;
export const SHORT_TAIL_US = 300_000;
/** The first frame comes back at the end of a Short: dissolve, then held. */
export const LOOP_JOINT_US = 250_000;
export const LOOP_HOLD_US = 350_000;

const isShort = (project: Pick<Project, "settings">): boolean => isShortProject(project as Project);

/** Where the voice starts: after the intro (ADR 0060) and a moment of silence. */
export const narrationStartUs = (project: Pick<Project, "assets" | "brief" | "settings">): number =>
  introUs(project) + (isShort(project) ? SHORT_LEAD_IN_US : LEAD_IN_US);

const TRACK_KINDS: TrackKind[] = ["graphics", "overlay_video", "main_video", "voice", "music", "sfx", "subtitles"];

export interface AssemblyReport {
  scenes: number;
  /** Scenes without a picture: the previous picture stays on screen longer. */
  missingVisuals: number;
  /** Paragraphs without current voice-over: their place stays silent. */
  unvoiced: number;
  /** Scenes whose text is no longer in the script: rebuild the storyboard first. */
  staleScenes: number;
  clips: number;
  transitions: number;
  duration_us: number;
}

interface Slot {
  sceneIds: string[];
  assetId: string;
  chapterId: string;
  start: number;
  end: number;
}

/** Consecutive scenes sharing a picture, or without one, become one clip. */
function slotsOf(project: Project, scenes: Scene[], firstUs: number, endUs: number): Slot[] {
  const lead = narrationStartUs(project);
  const slots: Slot[] = [];
  let leading: string[] = []; // scenes before the first picture
  for (const scene of scenes) {
    const start = lead + scene.start_us;
    const last = slots[slots.length - 1];
    if (!hasVisual(project, scene)) {
      if (last) last.sceneIds.push(scene.id);
      else leading.push(scene.id);
      continue;
    }
    if (last && last.assetId === scene.chosen) {
      last.sceneIds.push(scene.id);
      continue;
    }
    slots.push({ sceneIds: [...leading, scene.id], assetId: scene.chosen!, chapterId: scene.chapter_id, start, end: 0 });
    leading = [];
  }
  slots.forEach((slot, i) => {
    if (i === 0) slot.start = firstUs;
    slot.end = i < slots.length - 1 ? slots[i + 1]!.start : endUs;
  });
  return slots;
}

const baseClip = (id: string, assetId: string, start: number, length: number): Clip => ({
  id,
  asset_id: assetId,
  template_id: null,
  start_us: start,
  in_us: 0,
  out_us: Math.max(1, length),
  speed: 1,
  transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
  motion: null,
  opacity: 1,
  fade_in_us: 0,
  fade_out_us: 0,
  filters: [],
  transition_in: null,
  audio: null,
  params: {},
});

/** A motion the user set on the scene (from/to) wins over the automatic one. */
function sceneMotion(scene: Scene | undefined): KenBurnsMotion | null {
  const params = scene?.motion.params as Record<string, unknown> | undefined;
  const own = params && { type: "ken_burns", pattern: "drift", easing: "linear", ...params };
  return isKenBurns(own) ? ensureMoving(own) : null;
}

function mainClips(project: Project, scenes: Scene[], slots: Slot[], bookends: Bookends): Clip[] {
  const short = isShort(project);
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const [outW, outH] = project.settings.resolution;
  const aspect = outW / outH;
  const picks = pickTransitions(
    slots.slice(1).map((slot, i) => ({
      beforeUs: slots[i]!.end - slots[i]!.start,
      afterUs: slot.end - slot.start,
      chapterBreak: slot.chapterId !== slots[i]!.chapterId,
    })),
    (index) => seededRandom(`transition:${slots[index + 1]!.sceneIds[0]}`),
    short ? SHORT_POOLS : assemblyPools(project),
  );
  const look = assemblyLook(project);
  const ctx: MotionContext = { previous: null, lastZoom: null, lively: short };
  let previousMotion: KenBurnsMotion | null = null;
  return slots.map((slot, i) => {
    const inPick = i > 0 ? picks[i - 1] : null;
    const outPick = i < slots.length - 1 ? picks[i] : null;
    // The transition is centred on the joint, so the voice stays in sync (docs/timeline.md).
    const start = slot.start - Math.floor((inPick?.duration_us ?? 0) / 2);
    const end = slot.end + Math.ceil((outPick?.duration_us ?? 0) / 2);
    const clip = baseClip(`main_${slot.sceneIds[0]}`, slot.assetId, start, end - start);
    const asset = project.assets[slot.assetId] as MediaAsset | undefined;
    const scene = byId.get(slot.sceneIds.find((id) => byId.get(id)?.chosen === slot.assetId) ?? slot.sceneIds[0]!);
    if (asset?.kind === "image") {
      // Inside a chapter, after a cut or a dissolve, some pictures continue the previous one's motion.
      const sameChapter = i > 0 && slot.chapterId === slots[i - 1]!.chapterId;
      const plainJoint = !inPick || inPick.type === "fade";
      const matchRandom = seededRandom(`match:${scene?.id ?? clip.id}`);
      const match =
        previousMotion && sameChapter && plainJoint && scene?.motion.type !== "static" && matchRandom() < MATCH_CUT_SHARE
          ? continueMotion(previousMotion, end - start, asset.width || outW, asset.height || outH, aspect, matchRandom, short)
          : null;
      const camera = directorCamera(scene);
      const directed = camera
        ? directorMotion(camera, end - start, asset.width || outW, asset.height || outH, aspect, seededRandom(`director:${scene?.id ?? clip.id}`), short)
        : null;
      const motion =
        sceneMotion(scene) ??
        directed ??
        match ??
        chooseMotion(
          `motion:${scene?.id ?? clip.id}`,
          end - start,
          asset.width || outW,
          asset.height || outH,
          aspect,
          ctx,
          scene?.motion.type === "static" && !short ? "static" : "ken_burns",
        );
      ctx.previous = motion.pattern;
      previousMotion = motion;
      if (motion.pattern === "zoom_in" || motion.pattern === "zoom_out") ctx.lastZoom = motion.pattern;
      clip.motion = motion as unknown as Record<string, unknown>;
    } else {
      // A video between two pictures breaks the camera's way.
      previousMotion = null;
    }
    if (inPick) clip.transition_in = { type: toClipType(inPick.type), duration_us: inPick.duration_us };
    // The intro dissolves into the first picture, the last one into the outro.
    // No fade from or to black at the ends: that is an export option now (ADR 0091).
    if (i === 0 && bookends.intro) clip.transition_in = { type: toClipType("fade"), duration_us: BOOKEND_JOINT_US };
    if (look.length) clip.filters = JSON.parse(JSON.stringify(look)) as Clip["filters"];
    const area = asset?.kind === "image" ? directorArea(directorCamera(scene) ?? {}) : null;
    if (area) clip.filters = normalizeFilters([...clip.filters, area]);
    clip.params = { scene_ids: slot.sceneIds };
    return clip;
  });
}

/**
 * The loop of a Short (ADR 0089): the first frame (its picture, where its motion starts, its
 * look) dissolves in after the last clip and is held, so a replay goes on without a jump.
 */
export function loopClip(first: Clip, at: number): Clip {
  const clip: Clip = JSON.parse(JSON.stringify(first)) as Clip;
  const length = LOOP_JOINT_US + LOOP_HOLD_US;
  clip.id = "main_loop";
  clip.start_us = at - Math.floor(LOOP_JOINT_US / 2);
  clip.out_us = clip.in_us + Math.round(length * clip.speed);
  clip.fade_in_us = 0;
  clip.fade_out_us = 0;
  clip.transition_in = { type: toClipType("fade"), duration_us: LOOP_JOINT_US };
  if (isKenBurns(first.motion)) clip.motion = { ...first.motion, to: { ...first.motion.from } } as unknown as Record<string, unknown>;
  clip.params = { ...clip.params, scene_ids: [], loop: true };
  return clip;
}

function voiceClips(project: Project, layout: NarrationLayout): Clip[] {
  const paragraphs = new Map(scriptOf(project).chapters.flatMap((c) => c.paragraphs.map((p) => [p.id, p] as const)));
  const clips: Clip[] = [];
  const tight = isShort(project);
  for (const placed of layout.paragraphs) {
    const audio = paragraphs.get(placed.id)?.audio;
    if (!placed.voiced || !audio) continue;
    let at = narrationStartUs(project) + placed.start_us;
    for (const segment of audio.segments) {
      // A Short hears only the words of each fragment (ADR 0089), as the layout counted them.
      const win = segmentWindow(segment, tight);
      if (segment.asset_id && segment.duration_us > 0) {
        const clip = baseClip(`voice_${segment.id}`, segment.asset_id, at, win.out_us - win.in_us);
        clip.in_us = win.in_us;
        clip.out_us = win.out_us;
        clip.audio = { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking: false };
        clip.params = { paragraph_id: placed.id };
        clips.push(clip);
      }
      at += win.out_us - win.in_us + win.gap_us;
    }
  }
  return clips;
}

function chapterMarkers(project: Project, layout: NarrationLayout): Marker[] {
  const titles = new Map(scriptOf(project).chapters.map((c) => [c.id, c.title]));
  const seen = new Set<string>();
  const markers: Marker[] = [];
  for (const p of layout.paragraphs) {
    if (seen.has(p.chapter_id)) continue;
    seen.add(p.chapter_id);
    markers.push({ id: `chapter_${p.chapter_id}`, at_us: narrationStartUs(project) + p.start_us, label: titles.get(p.chapter_id) ?? "", kind: "chapter" });
  }
  return markers;
}

export interface Assembly {
  timeline: Timeline;
  report: AssemblyReport;
}

/**
 * Builds the timeline from the storyboard. Tracks other than main video and voice are kept; the
 * graphics, music and effects laid for other scene times move with the scenes (ADR 0064).
 */
export function assemble(project: Project, layout = narrationLayout(project)): Assembly {
  const retimed = retimeScenes(project, layout);
  const scenes = retimed.scenes;
  const times = sceneTimesOf(scenes, retimed.stale);
  const before = framedTimes(project.timeline);
  const timeline = (before && moveFollowing(project.timeline, before, times, narrationStartUs(project), durationsOf(project))) || project.timeline;
  // Bookends come with something to put between them: an empty project stays empty.
  const bookends: Bookends = layout.duration_us > 0 ? bookendsOf(project) : { intro: null, outro: null };
  const short = isShort(project);
  const narrationEnd = narrationStartUs(project) + layout.duration_us;
  const bodyEnd = layout.duration_us > 0 ? narrationEnd + (short ? SHORT_TAIL_US : TAIL_US) : 0;
  const slots = slotsOf(project, scenes, bookends.intro ? bookends.intro.duration_us - BOOKEND_JOINT_US : 0, bodyEnd);
  const main = mainClips(project, scenes, slots, bookends);
  // A Short without an outro ends on its first frame, so it loops (ADR 0089).
  const loops = short && !bookends.outro && main.length > 0;
  if (loops) {
    const last = main[main.length - 1]!;
    last.out_us += Math.round(Math.ceil(LOOP_JOINT_US / 2) * last.speed);
    main.push(loopClip(main[0]!, bodyEnd));
  }
  if (bookends.intro) main.unshift(bookendClip(project, "intro", bookends.intro, 0));
  if (bookends.outro) main.push(bookendClip(project, "outro", bookends.outro, bodyEnd - BOOKEND_JOINT_US));
  const duration = bookends.outro
    ? bodyEnd - BOOKEND_JOINT_US + bookends.outro.duration_us
    : loops
      ? bodyEnd - Math.floor(LOOP_JOINT_US / 2) + LOOP_JOINT_US + LOOP_HOLD_US
      : bodyEnd;
  const voice = voiceClips(project, layout);

  // The first track of each kind is the one the assembly fills; further tracks of a kind (the
  // ambience effects track, ADR 0036) stay right after it.
  const existing = new Map<TrackKind, Track>();
  for (const track of timeline.tracks) if (!existing.has(track.kind)) existing.set(track.kind, track);
  const known: Track[] = TRACK_KINDS.map((kind) => {
    const track: Track = existing.get(kind) ?? {
      id: `track_${kind}`,
      kind,
      name: "",
      muted: false,
      locked: false,
      hidden: false,
      volume_db: 0,
      clips: [],
    };
    if (kind === "main_video") return { ...track, clips: main, params: { ...track.params, scene_times: times } };
    if (kind === "voice") return { ...track, clips: voice };
    // Subtitles are not made by assembly (ADR 0091): only by "Subtitles" in the editor.
    return track;
  });
  const tracks = known.flatMap((track) => [track, ...timeline.tracks.filter((t) => t.kind === track.kind && t !== existing.get(t.kind))]);
  // Tracks of kinds this version does not know stay where they were, after the known ones.
  for (const track of timeline.tracks) if (!TRACK_KINDS.includes(track.kind)) tracks.push(track);

  const markers = [
    ...timeline.markers.filter((m) => m.kind !== "chapter"),
    ...chapterMarkers(project, layout),
  ].sort((a, b) => a.at_us - b.at_us);

  const longest = Math.max(0, ...tracks.flatMap((t) => t.clips.map((c) => c.start_us + Math.round((c.out_us - c.in_us) / c.speed))));
  return {
    timeline: { duration_us: Math.max(duration, longest), tracks, markers },
    report: {
      scenes: scenes.length,
      missingVisuals: scenes.filter((s) => !hasVisual(project, s)).length,
      unvoiced: layout.paragraphs.filter((p) => !p.voiced).length,
      staleScenes: retimed.stale.size,
      clips: main.length,
      transitions: main.filter((c) => c.transition_in).length,
      duration_us: duration,
    },
  };
}

/** The project with its storyboard assembled on the timeline. */
export const applyAssembly = (project: Project, assembly = assemble(project)): Project => ({
  ...project,
  timeline: assembly.timeline,
});

const trackClips = (timeline: Timeline, kind: TrackKind) => timeline.tracks.find((t) => t.kind === kind)?.clips ?? [];

/** True when the timeline is not what assembling the project now would give. */
export function assemblyDiffers(project: Project, assembly = assemble(project)): boolean {
  const pick = (timeline: Timeline) =>
    JSON.stringify([
      trackClips(timeline, "main_video"),
      trackClips(timeline, "voice"),
      timeline.markers.filter((m) => m.kind === "chapter"),
    ]);
  return pick(project.timeline) !== pick(assembly.timeline);
}

/** True when the main video or voice track has clips. */
export const isAssembled = (project: Project): boolean =>
  trackClips(project.timeline, "main_video").length > 0 || trackClips(project.timeline, "voice").length > 0;

/**
 * The project with a new intro and outro (ADR 0060). On an assembled timeline everything moves
 * by the change of the intro; a timeline the user has not edited is simply assembled again.
 */
export function withBookends(project: Project, next: Bookends): Project {
  const brief = briefWithBookends(project.brief, next);
  if (!isAssembled(project)) return { ...project, brief };
  const untouched = !assemblyDiffers(project);
  // The video's ends get no fade any more (ADR 0091): removing a bookend leaves none either.
  const timeline = shiftForBookends(project, next, { in: 0, out: 0 });
  const shifted = { ...project, brief, timeline };
  return untouched ? applyAssembly(shifted) : shifted;
}
