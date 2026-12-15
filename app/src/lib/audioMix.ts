// What sounds on the timeline: the clips the render mixes (engine/storycut_engine/render/audio.py,
// web/render/export.ts) and the preview plays through Web Audio (lib/audioMixer.ts). One list,
// so the preview and the export hear the same clips at the same gain and fades.

import type { Project } from "../engine/types";
import { isMotionSound, soundSettings, soundSource } from "../motion/sound/sound";
import { clipLength } from "./compositor";
import { anySolo, duckFloor, duckSettings, silenced } from "./ducking";
import { envelopeCorners, type EnvelopeCorner } from "./envelope";

export const AUDIO_TRACKS = new Set(["voice", "music", "sfx"]);
/**
 * Stems of the export (ADR 0067): a clip goes to the stem of its track; the sound of video
 * clips and of graphics counts as effects (render/audio.py STEMS).
 */
export type Stem = "voice" | "music" | "effects";
export const STEMS: Stem[] = ["voice", "music", "effects"];
const stemOf = (trackKind: string): Stem => (trackKind === "voice" || trackKind === "music" ? trackKind : "effects");
/** The mix is made at -6 dB so that summed clips do not clip before normalisation. */
export const HEADROOM = 0.5;

export interface MixItem {
  /** The clip's id. */
  id: string;
  kind: string;
  /** File the export reads. */
  path: string;
  /** File the preview reads: the proxy of a video (it keeps the sound), else the file itself. */
  previewPath: string;
  startUs: number;
  inUs: number;
  /** Time on the timeline. */
  lengthUs: number;
  speed: number;
  /** Linear gain of the clip and its track. */
  gain: number;
  fadeInUs: number;
  fadeOutUs: number;
  /**
   * Lowest gain under the voice (ADR 0032): the clip is multiplied by the timeline's ducking
   * curve (`lib/ducking.ts`) between 1 and this; 1 — the clip does not duck.
   */
  duck: number;
  /** Corners of the clip's volume envelope (µs from its start, linear gain; ADR 0034). */
  envelope: EnvelopeCorner[];
  /** The stem the clip is written to when the export writes stems. */
  stem?: Stem;
}

interface AssetRef {
  kind: string;
  path: string;
  proxy_path?: string | null;
}

export const dbToGain = (db: number): number => 10 ** (db / 20);


/**
 * Audio clips of the voice, music and effects tracks, and clips with their own sound. Sounds
 * of graphics (ADR 0030) play a file of `cache/sounds/`, which the preview and the web export
 * synthesize (motion/sound/sound.ts `soundFile`) and the desktop render reads from its cache.
 */
export function mixItems(project: Project): MixItem[] {
  const assets = project.assets as Record<string, AssetRef | undefined>;
  const sounds = soundSettings(project.timeline);
  const items: MixItem[] = [];
  const solo = anySolo(project.timeline.tracks);
  for (const track of project.timeline.tracks) {
    if (silenced(track, solo)) continue;
    const floor = duckFloor(duckSettings(track));
    for (const clip of track.clips) {
      if (isMotionSound(clip)) {
        const source = track.kind === "sfx" && sounds.on ? soundSource(project.timeline, project.language, clip) : null;
        if (!source) continue;
        items.push({
          id: clip.id,
          kind: "audio",
          path: source.path,
          previewPath: source.path,
          startUs: clip.start_us,
          inUs: clip.in_us,
          lengthUs: Math.max(1, clipLength(clip)),
          speed: clip.speed,
          gain: dbToGain((clip.audio?.volume_db ?? 0) + track.volume_db + sounds.db),
          fadeInUs: clip.audio?.fade_in_us ?? 0,
          fadeOutUs: clip.audio?.fade_out_us ?? 0,
          // Sounds of graphics fall on spoken words on purpose; their level is set for that.
          duck: 1,
          envelope: [],
          stem: "effects",
        });
        continue;
      }
      const asset = clip.asset_id ? assets[clip.asset_id] : undefined;
      if (!asset || asset.kind === "image") continue;
      // Video clips are silent unless the clip says otherwise.
      if (!AUDIO_TRACKS.has(track.kind) && !clip.audio) continue;
      const volume = (clip.audio?.volume_db ?? 0) + track.volume_db;
      items.push({
        id: clip.id,
        kind: asset.kind,
        path: asset.path,
        previewPath: asset.kind === "video" ? (asset.proxy_path ?? asset.path) : asset.path,
        startUs: clip.start_us,
        inUs: clip.in_us,
        lengthUs: Math.max(1, clipLength(clip)),
        speed: clip.speed,
        gain: dbToGain(volume),
        fadeInUs: clip.audio?.fade_in_us ?? 0,
        fadeOutUs: clip.audio?.fade_out_us ?? 0,
        duck: clip.audio?.ducking ? floor : 1,
        envelope: envelopeCorners(clip.audio?.envelope, clip.in_us, clip.speed),
        stem: stemOf(track.kind),
      });
    }
  }
  return items.sort((a, b) => a.startUs - b.startUs);
}

/**
 * The clip's gain at `localUs` into it: the gain times the fade in and out ramps — the same
 * envelope the export applies sample by sample.
 */
export function envelopeAt(item: MixItem, localUs: number): number {
  let gain = item.gain;
  if (localUs < 0 || localUs > item.lengthUs) return 0;
  if (item.fadeInUs > 0 && localUs < item.fadeInUs) gain *= localUs / item.fadeInUs;
  const fromEnd = item.lengthUs - localUs;
  if (item.fadeOutUs > 0 && fromEnd < item.fadeOutUs) gain *= fromEnd / item.fadeOutUs;
  return gain;
}
