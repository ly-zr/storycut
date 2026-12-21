// Genre templates (docs/pipeline.md#шаблоны-жанров-и-пресеты-серии, ADR 0058). The files live
// in engine/storycut_engine/prompts/genres and are shared with the Python engine
// (pipeline/genres.py): the LLM reads the structure, opening, ending and music; the interface
// uses the narration defaults, the theme of graphics, the transitions and the long-shot limit.

import type { Narration, Pace, ShotLength } from "../engine/types";
import type { ThemeId } from "../motion/types";
import { SHOT_LENGTHS } from "./shotLength";
import { CHAPTER_POOL, SOFT_POOL, TRANSITION_TYPES, type Pool } from "./transitions";

export interface GenreTemplate {
  id: string;
  /** A genre made for Shorts (ADR 0088), offered only when the project is a Short. */
  format?: "short";
  narration: Partial<Pick<Narration, "style" | "mood" | "pace" | "audience" | "shot_length">>;
  structure: string;
  opening: string;
  ending: string;
  /** The kind of hook and the rhythm of turns (docs/script-craft.md); long genres only. */
  hook?: string;
  turns?: string;
  music: string;
  theme: ThemeId;
  transitions: { soft: Pool; chapter: Pool };
  long_shot_s: number;
}

const files = import.meta.glob("../../../engine/storycut_engine/prompts/genres/*.json", {
  import: "default",
  eager: true,
}) as Record<string, Omit<GenreTemplate, "id">>;

export const GENRES: Record<string, GenreTemplate> = Object.fromEntries(
  Object.entries(files)
    .map(([path, data]) => {
      const id = path.replace(/^.*\/([^/]+)\.json$/, "$1");
      return [id, { ...data, id }] as const;
    })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
);

export const genreOf = (id: string): GenreTemplate | null => GENRES[id] ?? null;

/** Lines added to the narration block of the script prompts (same as Python's script_lines). */
export function scriptLines(id: string): string[] {
  const g = genreOf(id);
  if (!g) return [];
  return [
    `- structure: ${g.structure}`,
    `- opening: ${g.opening}`,
    `- ending: ${g.ending}`,
    ...(g.hook ? [`- kind of hook: ${g.hook}`] : []),
    ...(g.turns ? [`- rhythm of turns: ${g.turns}`] : []),
  ];
}

/** The genre's kind of music for the music plan prompt (same as Python's music_line). */
export function musicLine(id: string): string {
  const g = genreOf(id);
  return g ? `Music for this genre: ${g.music}.\n` : "";
}

/** Only known transition types; a pool left empty falls back to the default one. */
export function cleanPool(pool: Pool | undefined, fallback: Pool): Pool {
  const known = new Set<string>(["cut", ...TRANSITION_TYPES]);
  const entries = Object.entries(pool ?? {}).filter(([name, w]) => known.has(name) && typeof w === "number" && w > 0);
  return entries.some(([name]) => name !== "cut") ? (Object.fromEntries(entries) as Pool) : fallback;
}

/** The transition sets of a genre; an unknown genre keeps the default sets. */
export function transitionPools(id: string): { soft: Pool; chapter: Pool } {
  const g = genreOf(id);
  return {
    soft: cleanPool(g?.transitions.soft, SOFT_POOL),
    chapter: cleanPool(g?.transitions.chapter, CHAPTER_POOL),
  };
}

export const DEFAULT_LONG_SHOT_S = 10;

/**
 * The pace map's limit of a shot that stands too long, in microseconds: the genre's limit, but
 * with longer scenes (8–12 or 10–15 s) never shorter than their longest scene plus 2 s.
 */
export function longShotUs(id: string, shotLength: ShotLength = "short"): number {
  const s = genreOf(id)?.long_shot_s;
  const genre = Math.round((typeof s === "number" && s >= 4 && s <= 30 ? s : DEFAULT_LONG_SHOT_S) * 1e6);
  if (shotLength === "flash") return SHOT_LENGTHS.flash.max_us + 1_000_000;
  return shotLength === "short" ? genre : Math.max(genre, SHOT_LENGTHS[shotLength].max_us + 2_000_000);
}

/** The recommended theme of graphics of a genre. */
const THEME_IDS: ThemeId[] = ["cinematic", "staff", "analytic", "noir", "science", "legend"];
export const genreTheme = (id: string): ThemeId | null => {
  const theme = genreOf(id)?.theme;
  return theme && THEME_IDS.includes(theme) ? theme : null;
};

const PACES: Pace[] = ["slow", "medium", "fast"];
const LENGTHS: ShotLength[] = ["short", "medium", "long"];

/** The narration with the genre chosen: its defaults replace style, mood, pace and audience. */
export function narrationWithGenre(narration: Narration, id: string): Narration {
  const defaults = genreOf(id)?.narration ?? {};
  const out: Narration = { ...narration, genre: id };
  if (typeof defaults.style === "string") out.style = defaults.style;
  if (typeof defaults.mood === "string") out.mood = defaults.mood;
  if (typeof defaults.audience === "string") out.audience = defaults.audience;
  if (defaults.pace && PACES.includes(defaults.pace)) out.pace = defaults.pace;
  // A Short keeps its quick scenes (ADR 0087).
  if (defaults.shot_length && LENGTHS.includes(defaults.shot_length) && narration.format !== "short") out.shot_length = defaults.shot_length;
  return out;
}
