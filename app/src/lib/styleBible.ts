// The project's style bible (ADR 0046): one look for every generated picture, rules against
// anachronisms and recurring characters. It lives in project.style_bible and is added to every
// image prompt; a character named in a scene brings its appearance, reference picture and seed.

import type { Project, Scene } from "../engine/types";
import { STYLE_TAIL } from "../web/pipeline/images";

export interface Character {
  id: string;
  name: string;
  /** Other names the script uses, comma-separated ("Napoleon, Bonaparte, the emperor"). */
  aliases: string;
  /** Appearance in English, as the image prompt should say it. */
  appearance: string;
  /** A picture of the project (media/…) the character's face follows (IP-Adapter, ADR 0043). */
  reference: string | null;
  /** A fixed seed for the character's scenes; null: a new one each time. */
  seed: number | null;
}

export interface StyleBible {
  /** Visual technique: "17th-century oil painting", "archival black-and-white photo". */
  technique: string;
  /** Era and place: "Napoleonic Europe, 1805". */
  era: string;
  palette: string;
  /** What must never appear: "modern clothes, wristwatches, plastic". */
  negative: string;
  characters: Character[];
}

/** Characters a picture may describe at once: more would crowd the prompt out. */
export const MAX_CHARACTERS_PER_SCENE = 2;
const MAX_STYLE = 500;

const text = (value: unknown, max = MAX_STYLE): string => (typeof value === "string" ? value.slice(0, max) : "");

function toCharacter(value: unknown): Character | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as Record<string, unknown>;
  const id = text(c.id, 64);
  if (!id) return null;
  const seed = Number.isInteger(c.seed) && (c.seed as number) >= 0 ? (c.seed as number) : null;
  return {
    id,
    name: text(c.name, 100),
    aliases: text(c.aliases, 300),
    appearance: text(c.appearance, 400),
    reference: typeof c.reference === "string" && c.reference ? c.reference : null,
    seed,
  };
}

/** The bible of a project; missing fields are empty (older projects have `{}`). */
export function bibleOf(project: Pick<Project, "style_bible">): StyleBible {
  const b = (project.style_bible ?? {}) as Record<string, unknown>;
  return {
    technique: text(b.technique),
    era: text(b.era),
    palette: text(b.palette),
    negative: text(b.negative),
    characters: (Array.isArray(b.characters) ? b.characters : []).map(toCharacter).filter((c): c is Character => !!c),
  };
}

export const withBible = (project: Project, bible: StyleBible): Project => ({
  ...project,
  style_bible: bible as unknown as Record<string, unknown>,
});

const clean = (s: string): string => s.split(/\s+/).filter(Boolean).join(" ").replace(/^[ ,.]+|[ ,.]+$/g, "");

/** The look added after every prompt; empty when the bible gives none (the engine's default). */
export function bibleStyle(bible: StyleBible): string {
  return [bible.technique, bible.era, bible.palette].map(clean).filter(Boolean).join(", ").slice(0, MAX_STYLE);
}

/** The look a prompt gets: the bible's or the shared default. */
export const styleOrDefault = (bible: StyleBible): string => bibleStyle(bible) || STYLE_TAIL;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The names a character is called by, longest first. */
export const namesOf = (c: Character): string[] =>
  [c.name, ...c.aliases.split(",")]
    .map((n) => n.trim())
    .filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length);

/** Whether a text names the character (a whole word, any case, any script). */
export function mentions(c: Character, value: string): boolean {
  return namesOf(c).some((name) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}`, "iu").test(value));
}

/** Characters of the scene, in the bible's order: named in its words, description or prompt. */
export function charactersIn(scene: Pick<Scene, "text" | "visual_description" | "image_prompt">, bible: StyleBible): Character[] {
  const haystack = [scene.text, scene.visual_description, scene.image_prompt].join("\n");
  return bible.characters.filter((c) => c.appearance.trim() && mentions(c, haystack)).slice(0, MAX_CHARACTERS_PER_SCENE);
}

export interface ScenePaint {
  /** The scene's prompt with its characters' appearance. */
  prompt: string;
  reference: string | null;
  seed: number | null;
}

/** What a scene is painted with: its prompt plus the appearance, picture and seed of its characters. */
export function scenePaint(scene: Pick<Scene, "text" | "visual_description" | "image_prompt">, bible: StyleBible): ScenePaint {
  const cast = charactersIn(scene, bible);
  const prompt = [clean(scene.image_prompt), ...cast.map((c) => `${clean(c.name)}: ${clean(c.appearance)}`)]
    .filter(Boolean)
    .join(", ")
    .slice(0, 1500);
  return {
    prompt,
    reference: cast.find((c) => c.reference)?.reference ?? null,
    seed: cast.find((c) => c.seed !== null)?.seed ?? null,
  };
}

export function newCharacter(): Character {
  return { id: crypto.randomUUID().replace(/-/g, "").slice(0, 12), name: "", aliases: "", appearance: "", reference: null, seed: null };
}
