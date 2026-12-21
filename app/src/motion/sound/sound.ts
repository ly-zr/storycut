// Sounds of motion graphics (ADR 0030, docs/motion-design.md#звук-моушен-графики). A graphic
// added to the timeline brings a clip on the effects track: `template_id` "motion_sound",
// `params.link` the graphic it belongs to (it moves and goes away with it). Its sound is made
// here from the graphic's scene (cues.ts) in the project's theme (themes.ts): the preview and
// the web export synthesize it on the fly; for the desktop render the interface writes it to
// the engine's cache first, like the frames of graphics (ADR 0018).

import type { EngineApi } from "../../engine/api";
import type { Clip, Project, Timeline, Track } from "../../engine/types";
import { graphicsTrack, loadGraphicsAssets, measureContext, paramsOf, sceneOf, TEMPLATES, templateDuration, themeOf, THEMES } from "../graphics";
import type { Theme, ThemeId } from "../types";
import { sceneCues, type Cue } from "./cues";
import { mixInto, RATE } from "./dsp";
import { isPropSound, propSound } from "./props";
import { SOUND_SETS } from "./themes";

export const SOUND_TEMPLATE = "motion_sound";
/** Bump when the sounds change, so the files written for the render are made again. */
export const SOUND_VERSION = 2;
/** Where the desktop engine keeps the written sounds (inside the project folder). */
export const SOUNDS_DIR = "cache/sounds";
/** The level of graphics sounds by default: well under the voice (24–30 dB quieter). */
export const DEFAULT_SOUND_DB = -24;
export const MIN_SOUND_DB = -48;
export const MAX_SOUND_DB = -6;
/** Peak of a graphic's sound before its clip's gain (−6 dBFS). */
const PEAK = 0.5;
/** Above this the sum of cues is bent softly towards 1 instead of clipping. */
const KNEE = 0.8;

export const isMotionSound = (clip: Clip): boolean => clip.template_id === SOUND_TEMPLATE;

/** The clip a linked clip follows (its `params.link`). */
export const linkOf = (clip: Clip): string | null => (typeof clip.params?.link === "string" ? clip.params.link : null);

export interface SoundSettings {
  /** Sounds of graphics are heard. */
  on: boolean;
  /** Their level, dB, on top of each clip's own volume. */
  db: number;
}

/** The project's switch and level of graphics sounds, kept with the theme in the graphics track. */
export function soundSettings(timeline: Timeline): SoundSettings {
  const params = graphicsTrack(timeline)?.params ?? {};
  const db = typeof params.sound_db === "number" && Number.isFinite(params.sound_db) ? params.sound_db : DEFAULT_SOUND_DB;
  return { on: params.sounds !== false, db: Math.min(MAX_SOUND_DB, Math.max(MIN_SOUND_DB, db)) };
}

/** The graphics clip a sound belongs to (null when it is gone). */
export function graphicOf(timeline: Timeline, sound: Clip): Clip | null {
  const link = linkOf(sound);
  const track = graphicsTrack(timeline);
  const clip = link && track ? track.clips.find((c) => c.id === link) : undefined;
  return clip && clip.template_id && clip.template_id in TEMPLATES ? clip : null;
}

/** Everything a sound depends on (not where it lies on the timeline). */
export function soundDescription(graphic: Clip, theme: Theme, lang: string, lengthUs: number): unknown {
  const tpl = TEMPLATES[graphic.template_id ?? ""]!;
  return {
    sound: SOUND_VERSION,
    template: [tpl.id, tpl.version],
    theme: theme.id,
    lang,
    params: paramsOf(graphic),
    duration_us: graphic.out_us,
    length_us: lengthUs,
  };
}

/** A 24-digit hex key of a text (three 32-bit FNV-1a hashes); synchronous, unlike SHA-256. */
export function textKey(text: string): string {
  const seeds = [0x811c9dc5, 0x01000193 ^ 0x5bd1e995, 0x2545f491];
  return seeds
    .map((seed) => {
      let h = seed;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
      return h.toString(16).padStart(8, "0");
    })
    .join("");
}

/** What a sound clip plays: its key and the graphic it is made from; null when silent. */
export interface SoundSource {
  key: string;
  path: string;
  graphic: Clip;
  theme: ThemeId;
  lang: string;
  /** Length of the sound, µs: the source end of the clip. */
  lengthUs: number;
}

/** Sources by path, for the preview and the web export to synthesize what they are asked for. */
const SOURCES = new Map<string, SoundSource>();
const MAX_SOURCES = 4000;

export function soundSource(timeline: Timeline, lang: string, sound: Clip): SoundSource | null {
  const graphic = graphicOf(timeline, sound);
  if (!graphic) return null;
  const theme = themeOf(timeline);
  const key = textKey(JSON.stringify(soundDescription(graphic, theme, lang, sound.out_us)));
  const source: SoundSource = { key, path: `${SOUNDS_DIR}/${key}.wav`, graphic, theme: theme.id, lang, lengthUs: sound.out_us };
  SOURCES.delete(source.path);
  SOURCES.set(source.path, source);
  while (SOURCES.size > MAX_SOURCES) SOURCES.delete(SOURCES.keys().next().value!);
  return source;
}

/** A path the mix asks for that is a graphics sound (made here, not read from the project). */
export const isSoundPath = (path: string): boolean => path.startsWith(`${SOUNDS_DIR}/`);

/** The cues of a graphic in a theme. */
export function graphicCues(graphic: Clip, theme: Theme, lang: string): Cue[] {
  const scene = sceneOf(graphic, theme, lang, measureContext());
  if (!scene) return [];
  const tpl = TEMPLATES[graphic.template_id!]!;
  return sceneCues(scene, templateDuration(graphic), !!tpl.fullFrame);
}

/** Synthesizes cues in a theme: mono samples of `lengthUs`, peaking at most at PEAK. */
export function renderCues(cues: readonly Cue[], themeId: ThemeId, lengthUs: number, rate = RATE): Float32Array {
  const out = new Float32Array(Math.max(1, Math.round((lengthUs * rate) / 1e6)));
  const set = SOUND_SETS[themeId];
  cues.forEach((cue, i) => {
    const seed = 1 + i * 31 + Math.round(cue.t * 100);
    const sound = isPropSound(cue.kind)
      ? propSound(cue.kind, seed, cue.dur)
      : cue.kind === "draw" ? set.draw(seed, cue.dur) : cue.kind === "appear" ? set.appear(seed) : cue.kind === "hit" ? set.hit(seed) : cue.kind === "swell" ? set.swell(seed) : set.out(seed);
    mixInto(out, sound, Math.round(cue.t * rate), cue.gain);
  });
  // Cues that meet are softly limited rather than clipped; the end fades so nothing is cut short.
  const fade = Math.min(out.length, Math.round(0.06 * rate));
  for (let i = 0; i < out.length; i++) {
    const x = out[i]!;
    const a = Math.abs(x);
    let v = a <= KNEE ? x : Math.sign(x) * (KNEE + (1 - KNEE) * Math.tanh((a - KNEE) / (1 - KNEE)));
    if (i >= out.length - fade) v *= (out.length - 1 - i) / fade;
    out[i] = v * PEAK;
  }
  return out;
}

/** The samples of a sound source. */
export function renderSource(source: SoundSource): Float32Array {
  const theme = THEMES[source.theme];
  return renderCues(graphicCues(source.graphic, theme, source.lang), source.theme, source.lengthUs);
}

/** A 16-bit PCM mono WAV file. */
export function encodeWav(samples: Float32Array, rate = RATE): ArrayBuffer {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const ascii = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  ascii(0, "RIFF");
  v.setUint32(4, 36 + data, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), true);
  return buf;
}

/** The WAV file of a graphics sound the mix asks for by path (preview, web export). */
export async function soundFile(path: string): Promise<Blob> {
  const source = SOURCES.get(path);
  if (!source) throw new Error(`unknown graphics sound: ${path}`);
  await loadGraphicsAssets(THEMES[source.theme], [source.graphic], source.lang).catch(() => undefined);
  return new Blob([encodeWav(renderSource(source))], { type: "audio/wav" });
}

// -- editing --------------------------------------------------------------------------------

const EPS = 1;

/** A free unlocked effects track for a sound from `start` to `end`, or null. */
export function freeSoundTrack(timeline: Timeline, start: number, end: number): Track | null {
  for (const track of timeline.tracks) {
    // The ambience (ADR 0036) and spot effects (ADR 0037) tracks keep their own clips alone.
    if (track.kind !== "sfx" || track.locked || track.params?.ambience === true || track.params?.spots === true) continue;
    const busy = track.clips.some((c) => c.start_us < end - EPS && c.start_us + (c.out_us - c.in_us) / c.speed > start + EPS);
    if (!busy) return track;
  }
  return null;
}

/** The sound clip of a graphic, at its place and of its length. */
export function soundClipFor(graphic: Clip, id: string): Clip {
  const lengthUs = Math.round((graphic.out_us - graphic.in_us) / graphic.speed);
  return {
    id,
    asset_id: null,
    template_id: SOUND_TEMPLATE,
    start_us: graphic.start_us,
    in_us: graphic.in_us,
    out_us: graphic.in_us + lengthUs,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    // Falls on spoken words on purpose: not ducked under the voice (ADR 0032).
    audio: { volume_db: 0, fade_in_us: 0, fade_out_us: 0, ducking: false },
    params: { link: graphic.id },
  };
}

// -- the desktop render ---------------------------------------------------------------------

/** Clip id → key of its sound file; the render job reads `cache/sounds/<key>.wav`. */
export type SoundKeys = Record<string, string>;

/** The sound clips the mix plays (the switch on, the graphic still there). */
export function soundSources(project: Project): [Clip, SoundSource][] {
  const timeline = project.timeline;
  if (!soundSettings(timeline).on) return [];
  const out: [Clip, SoundSource][] = [];
  for (const track of timeline.tracks) {
    if (track.muted || track.kind !== "sfx") continue;
    for (const clip of track.clips) {
      if (!isMotionSound(clip)) continue;
      const source = soundSource(timeline, project.language, clip);
      if (source) out.push([clip, source]);
    }
  }
  return out;
}

/**
 * Makes sure the engine has the sound file of every graphics sound the mix plays; writes the
 * ones it lacks. Returns the keys to pass to the render job.
 */
export async function bakeSounds(api: EngineApi, directory: string, project: Project, signal?: AbortSignal): Promise<SoundKeys> {
  const sources = soundSources(project);
  const keys: SoundKeys = {};
  if (!sources.length || !api.soundsMissing || !api.putSound) return keys;
  for (const [clip, source] of sources) keys[clip.id] = source.key;
  const unique = new Map(sources.map(([, s]) => [s.key, s]));
  const missing = new Set(await api.soundsMissing(directory, [...unique.keys()]));
  const todo = [...unique.values()].filter((s) => missing.has(s.key));
  if (!todo.length) return keys;
  await loadGraphicsAssets(themeOf(project.timeline), todo.map((s) => s.graphic), project.language);
  for (const source of todo) {
    if (signal?.aborted) throw new DOMException("cancelled", "AbortError");
    await api.putSound(directory, source.key, new Blob([encodeWav(renderSource(source))], { type: "audio/wav" }));
  }
  return keys;
}
