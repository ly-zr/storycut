// Series presets (docs/pipeline.md#шаблоны-жанров-и-пресеты-серии, ADR 0059). A preset is
// taken from a finished project: narration, voices, style bible, pronunciation, the look of
// the main video, the transitions it really has, settings of the tracks (theme of graphics,
// subtitles, music) and the density of effects. The next video of the series starts from it.
// The engine only keeps presets and the files they need (LUTs, reference pictures).

import type { Language, MediaAsset, Narration, Project, Scene, Track } from "../engine/types";
import { LANGUAGES } from "../engine/types";
import { BOOKEND_KINDS, bookendOfClip, bookendsOf, briefWithBookends, type Bookends } from "./bookends";
import { cleanPool, transitionPools } from "./genres";
import { fromClipType, type Pool } from "./transitions";
import { narrationOf } from "./wizard";

export const PRESET_VERSION = 1;

/** Settings of a track a preset carries, by kind. */
export interface TrackPreset {
  volume_db: number;
  params: Record<string, unknown>;
}

export interface SeriesPreset {
  version: number;
  id: string;
  name: string;
  /** Seconds since the epoch; set by the engine when saved. */
  saved_at?: number;
  /** The project it was taken from. */
  source_title: string;
  language: Language;
  narration: Narration;
  voices: Project["voices"];
  style_bible: Project["style_bible"];
  pronunciation: Project["pronunciation"];
  /** Colour filters of the main video's pictures (the most common set), LUT included. */
  look: { type: string; params: Record<string, unknown> }[];
  /** How often each transition was used, inside chapters and between them; null: too few joints. */
  transitions: { soft: Pool; chapter: Pool } | null;
  tracks: Partial<Record<Track["kind"], TrackPreset>>;
  sfx_density: string | null;
  /** Intro and outro of the series (ADR 0060) and their assets; a lost file drops its bookend. */
  bookends: Bookends;
  bookend_assets: Record<string, MediaAsset>;
  /** Project files the preset needs: LUTs, reference pictures of characters, the bookends. */
  files: string[];
}

/** What a project made from a preset keeps of it: brief.series. */
export interface SeriesLink {
  id: string;
  name: string;
  transitions: { soft: Pool; chapter: Pool } | null;
  look: SeriesPreset["look"];
}

/** Settings of each track kind a preset keeps; the rest of params belongs to the video. */
const TRACK_PARAMS: Partial<Record<Track["kind"], string[]>> = {
  graphics: ["theme", "auto_gap_s"],
  subtitles: ["style"],
  music: ["duck", "accents", "generate"],
  voice: [],
  sfx: ["duck"],
};

/** Fewer joints than this say nothing about the transitions of a series. */
export const MIN_JOINTS = 6;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

export const newPresetId = (): string =>
  `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const mainTrack = (project: Project): Track | undefined =>
  project.timeline.tracks.find((t) => t.kind === "main_video");

/** Clips of the main video made from the storyboard: without the intro and outro. */
const bodyClips = (project: Project) => (mainTrack(project)?.clips ?? []).filter((c) => !bookendOfClip(c));

/** The track of a kind a preset reads and writes: for effects, the one without ambience or spots. */
function trackOf(project: Project, kind: Track["kind"]): Track | undefined {
  return project.timeline.tracks.find(
    (t) => t.kind === kind && (kind !== "sfx" || (!t.params?.ambience && !t.params?.spots)),
  );
}

/** Counts the transitions of the main video: inside chapters and between them. */
export function measureTransitions(project: Project): { soft: Pool; chapter: Pool } | null {
  const chapterOf = new Map((project.scenes as unknown as Scene[]).map((s) => [s.id, s.chapter_id]));
  const clips = [...bodyClips(project)].sort((a, b) => a.start_us - b.start_us);
  const soft: Pool = {};
  const chapter: Pool = {};
  let joints = 0;
  const chapterOfClip = (clip: (typeof clips)[number]): string | undefined => {
    const ids = clip.params?.scene_ids;
    return Array.isArray(ids) && typeof ids[0] === "string" ? chapterOf.get(ids[0]) : undefined;
  };
  for (let i = 1; i < clips.length; i++) {
    const before = chapterOfClip(clips[i - 1]!);
    const after = chapterOfClip(clips[i]!);
    const pool = before !== undefined && after !== undefined && before !== after ? chapter : soft;
    const name = fromClipType(clips[i]!.transition_in?.type) ?? "cut";
    pool[name] = (pool[name] ?? 0) + 1;
    joints++;
  }
  return joints >= MIN_JOINTS ? { soft, chapter } : null;
}

/** The most common set of filters of the main video's clips (an empty set counts too). */
export function measureLook(project: Project): SeriesPreset["look"] {
  const counts = new Map<string, { n: number; filters: SeriesPreset["look"] }>();
  for (const clip of bodyClips(project)) {
    const filters = (clip.filters ?? []).filter((f) => f.type !== "blur");
    const key = JSON.stringify(filters);
    const entry = counts.get(key) ?? { n: 0, filters };
    entry.n++;
    counts.set(key, entry);
  }
  let best: { n: number; filters: SeriesPreset["look"] } | null = null;
  for (const entry of counts.values()) if (!best || entry.n > best.n) best = entry;
  return clone(best?.filters ?? []);
}

const isLutPath = (path: unknown): path is string => typeof path === "string" && path.startsWith("luts/");

/** The preset of a finished project. */
export function presetFromProject(project: Project, name: string, id = newPresetId()): SeriesPreset {
  const tracks: SeriesPreset["tracks"] = {};
  for (const [kind, keys] of Object.entries(TRACK_PARAMS) as [Track["kind"], string[]][]) {
    const track = trackOf(project, kind);
    if (!track) continue;
    const params: Record<string, unknown> = {};
    for (const key of keys) if (track.params?.[key] !== undefined) params[key] = clone(track.params[key]);
    tracks[kind] = { volume_db: track.volume_db ?? 0, params };
  }
  const look = measureLook(project);
  const bible = clone(project.style_bible ?? {});
  const references = (Array.isArray(bible.characters) ? bible.characters : [])
    .map((c) => (c as { reference?: unknown }).reference)
    .filter((r): r is string => typeof r === "string" && r.length > 0);
  const luts = look.map((f) => f.params?.path).filter((p): p is string => isLutPath(p));
  const sfx = (project.script as { sfx_density?: unknown }).sfx_density;
  const bookends = bookendsOf(project);
  const bookendAssets: Record<string, MediaAsset> = {};
  for (const kind of BOOKEND_KINDS) {
    const id = bookends[kind]?.asset_id;
    const asset = id ? (project.assets[id] as MediaAsset) : null;
    if (id && asset) bookendAssets[id] = { ...clone(asset), proxy_path: null };
  }
  const bookendFiles = Object.values(bookendAssets).map((a) => a.path);
  return {
    version: PRESET_VERSION,
    id,
    name: name.trim().slice(0, 100),
    source_title: project.title,
    language: project.language,
    narration: { ...narrationOf(project) },
    voices: clone(project.voices ?? {}),
    style_bible: bible,
    pronunciation: clone(project.pronunciation ?? {}),
    look,
    transitions: measureTransitions(project),
    tracks,
    sfx_density: typeof sfx === "string" ? sfx : null,
    bookends,
    bookend_assets: bookendAssets,
    files: [...new Set([...luts, ...references, ...bookendFiles])],
  };
}

/** A preset read back from the engine: missing or broken fields get safe values. */
export function parsePreset(raw: unknown): SeriesPreset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.id !== "string" || !p.id || typeof p.name !== "string") return null;
  const obj = (v: unknown): Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const transitions = obj(p.transitions);
  return {
    version: typeof p.version === "number" ? p.version : PRESET_VERSION,
    id: p.id,
    name: p.name,
    saved_at: typeof p.saved_at === "number" ? p.saved_at : undefined,
    source_title: typeof p.source_title === "string" ? p.source_title : "",
    language: LANGUAGES.includes(p.language as Language) ? (p.language as Language) : "ru",
    narration: obj(p.narration) as unknown as Narration,
    voices: obj(p.voices) as Project["voices"],
    style_bible: obj(p.style_bible),
    pronunciation: obj(p.pronunciation) as Project["pronunciation"],
    look: Array.isArray(p.look)
      ? (p.look.filter((f) => typeof f === "object" && f && typeof (f as { type?: unknown }).type === "string") as SeriesPreset["look"])
      : [],
    transitions: p.transitions ? { soft: obj(transitions.soft) as Pool, chapter: obj(transitions.chapter) as Pool } : null,
    tracks: obj(p.tracks) as SeriesPreset["tracks"],
    sfx_density: typeof p.sfx_density === "string" ? p.sfx_density : null,
    ...parseBookends(obj(p.bookends), obj(p.bookend_assets)),
    files: Array.isArray(p.files) ? p.files.filter((f): f is string => typeof f === "string") : [],
  };
}

/** Bookends of a preset read back: only those whose asset came with them. */
function parseBookends(raw: Record<string, unknown>, rawAssets: Record<string, unknown>): Pick<SeriesPreset, "bookends" | "bookend_assets"> {
  const assets: Record<string, MediaAsset> = {};
  for (const [id, asset] of Object.entries(rawAssets)) {
    const a = asset as Partial<MediaAsset> | null;
    if (a && (a.kind === "image" || a.kind === "video") && typeof a.path === "string") assets[id] = { ...(a as MediaAsset), id };
  }
  const bookends = bookendsOf({ assets, brief: { bookends: raw } });
  return { bookends, bookend_assets: assets };
}

/**
 * A new project set up from a preset: everything the preset carries, the project's own title,
 * language and id. Only `files` the engine copied keep their references (a lost LUT is left out).
 */
export function applyPreset(project: Project, preset: SeriesPreset, copied: string[]): Project {
  const have = new Set(copied);
  const look = clone(preset.look).filter((f) => f.type !== "lut" || have.has(String(f.params?.path)));
  const bible = clone(preset.style_bible);
  if (Array.isArray(bible.characters)) {
    bible.characters = bible.characters.map((c) => {
      const ref = (c as { reference?: unknown }).reference;
      return typeof ref === "string" && !have.has(ref) ? { ...(c as object), reference: null } : c;
    });
  }
  const link: SeriesLink = { id: preset.id, name: preset.name, transitions: clone(preset.transitions), look };
  // The bookends whose files came along, with their assets (the preview makes new proxies).
  const assets: Project["assets"] = { ...project.assets };
  const bookends: Bookends = { intro: null, outro: null };
  for (const kind of BOOKEND_KINDS) {
    const bookend = preset.bookends?.[kind];
    const asset = bookend ? preset.bookend_assets?.[bookend.asset_id] : undefined;
    if (!bookend || !asset || !have.has(asset.path)) continue;
    assets[bookend.asset_id] = { ...clone(asset), id: bookend.asset_id, proxy_path: null };
    bookends[kind] = { ...bookend };
  }
  const tracks = project.timeline.tracks.map((track) => {
    const own = preset.tracks[track.kind];
    if (!own || trackOf(project, track.kind) !== track) return track;
    return {
      ...track,
      volume_db: typeof own.volume_db === "number" ? own.volume_db : track.volume_db,
      params: { ...(track.params ?? {}), ...clone(own.params ?? {}) },
    };
  });
  return {
    ...project,
    brief: briefWithBookends(
      { ...project.brief, narration: { ...narrationOf(project), ...clone(preset.narration) }, series: link },
      bookends,
    ),
    assets,
    // Voices speak one language: a series video in another language picks its own.
    voices: project.language === preset.language ? clone(preset.voices) : project.voices,
    style_bible: bible,
    pronunciation: clone(preset.pronunciation),
    script: preset.sfx_density ? { ...project.script, sfx_density: preset.sfx_density } : project.script,
    timeline: { ...project.timeline, tracks },
  };
}

/** The series a project was made for, if any. */
export function seriesOf(project: Project): SeriesLink | null {
  const raw = (project.brief as Record<string, unknown>).series as Partial<SeriesLink> | undefined;
  if (!raw || typeof raw.id !== "string") return null;
  return {
    id: raw.id,
    name: typeof raw.name === "string" ? raw.name : "",
    transitions: raw.transitions ?? null,
    look: Array.isArray(raw.look) ? raw.look : [],
  };
}

/** Transition sets of the assembly: the series' own when it has them, else the genre's. */
export function assemblyPools(project: Project): { soft: Pool; chapter: Pool } {
  const genre = transitionPools(narrationOf(project).genre);
  const series = seriesOf(project)?.transitions;
  if (!series) return genre;
  return { soft: cleanPool(series.soft, genre.soft), chapter: cleanPool(series.chapter, genre.chapter) };
}

/** Filters a new clip of the main video gets: the series' look. */
export const assemblyLook = (project: Project): SeriesPreset["look"] => clone(seriesOf(project)?.look ?? []);

/** What a preset carries, for its description in the dialogs. */
export interface PresetSummaryData {
  genre: string;
  voice: string | null;
  /** Voices of roles besides the narrator. */
  roles: number;
  theme: string | null;
  style: string;
  characters: number;
  filters: number;
  lut: boolean;
  transitions: boolean;
  subtitles: boolean;
  music: boolean;
  words: number;
  intro: boolean;
  outro: boolean;
}

export function presetSummary(preset: SeriesPreset): PresetSummaryData {
  const narrator = preset.voices.narrator;
  const bible = preset.style_bible as { technique?: unknown; era?: unknown; characters?: unknown };
  const theme = preset.tracks.graphics?.params.theme;
  const style = [bible.technique, bible.era].filter((v): v is string => typeof v === "string" && !!v.trim()).join(", ");
  return {
    genre: preset.narration.genre ?? "",
    voice: typeof narrator?.voice === "string" ? narrator.voice : null,
    roles: Object.keys(preset.voices).filter((role) => role !== "narrator").length,
    theme: typeof theme === "string" ? theme : null,
    style: style.length > 80 ? `${style.slice(0, 79)}…` : style,
    characters: Array.isArray(bible.characters) ? bible.characters.length : 0,
    filters: preset.look.length,
    lut: preset.look.some((f) => f.type === "lut"),
    transitions: preset.transitions !== null,
    subtitles: preset.tracks.subtitles?.params.style !== undefined,
    music: Object.keys(preset.tracks.music?.params ?? {}).length > 0,
    words: Object.values(preset.pronunciation).reduce((n, words) => n + Object.keys(words ?? {}).length, 0),
    intro: !!preset.bookends?.intro,
    outro: !!preset.bookends?.outro,
  };
}
