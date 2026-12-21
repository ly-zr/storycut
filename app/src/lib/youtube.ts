// The YouTube package of a video (ADR 0065): titles, the description with chapter timecodes,
// sources and attributions, tags and the subtitles. The AI writes the words (publish.youtube);
// everything that can be counted - timecodes, sources, credits - comes from the project. The
// package belongs to a language version: it lives in publish.youtube of the open version.

import type { Job, Project, Timeline } from "../engine/types";
import { projectSources, sourcesText } from "./facts";
import type { ThumbnailSpec } from "./thumbnail";
import { hasSubtitles, toSrt } from "./subtitles";
import { briefOf, narrationOf, scriptOf } from "./wizard";

/** YouTube's limits. */
export const DESCRIPTION_LIMIT = 5000;
export const TITLE_LIMIT = 100;
/** Longer titles are cut in search results and on phones. */
export const TITLE_SHOWN = 70;
export const TAGS_LIMIT = 500;
/** YouTube shows chapters only with at least 3 of them, each at least 10 s long. */
export const MIN_CHAPTERS = 3;
export const MIN_CHAPTER_US = 10_000_000;
/** The start of each chapter sent to the AI (the Python engine cuts at 1500 as well). */
const CHAPTER_TEXT_CHARS = 1500;

export interface YoutubeState {
  job_id?: string | null;
  error?: string | null;
  /** Titles the AI suggested. */
  titles?: string[];
  /** The chosen title, maybe edited. */
  title?: string;
  /** The words of the description; chapters, sources and credits are added on output. */
  description?: string;
  tags?: string[];
  thumbnail_texts?: string[];
  /** The author's changes to the three thumbnails (lib/thumbnail.ts, ADR 0066). */
  thumbnails?: ThumbnailSpec[];
  /** Where the files were saved last (desktop). */
  saved?: { folder: string; absolute_path: string; at: number } | null;
}

export const youtubeOf = (project: Project): YoutubeState => (project.publish?.youtube as YoutubeState | undefined) ?? {};

export const withYoutube = (project: Project, change: (state: YoutubeState) => YoutubeState): Project => ({
  ...project,
  publish: { ...project.publish, youtube: change(youtubeOf(project)) },
});

export const youtubeJobIds = (project: Project): string[] => {
  const id = youtubeOf(project).job_id;
  return id ? [id] : [];
};

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Records a finished publish.youtube job; the chosen title is kept when it was edited. */
export function applyYoutubeJob(project: Project, job: Job): Project | null {
  if (youtubeOf(project).job_id !== job.id) return null;
  if (job.status === "queued" || job.status === "running") return null;
  if (job.status !== "done" || !job.result) {
    const error = job.status === "cancelled" ? "cancelled" : (job.error ?? "failed");
    return withYoutube(project, (s) => ({ ...s, job_id: null, error }));
  }
  const r = job.result;
  const titles = asStrings(r.titles);
  return withYoutube(project, (s) => ({
    ...s,
    job_id: null,
    error: null,
    titles,
    title: s.title && !(s.titles ?? []).includes(s.title) ? s.title : (titles[0] ?? s.title ?? ""),
    description: typeof r.description === "string" ? r.description : "",
    tags: asStrings(r.tags),
    thumbnail_texts: asStrings(r.thumbnail_texts),
  }));
}

/** Params of publish.youtube, or null when the script has no text yet. */
export function youtubeParams(project: Project): Record<string, unknown> | null {
  const chapters = scriptOf(project)
    .chapters.map((c) => ({
      title: c.title,
      text: c.paragraphs
        .map((p) => p.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, CHAPTER_TEXT_CHARS),
    }))
    .filter((c) => c.text)
    .slice(0, 60);
  if (!chapters.length) return null;
  const brief = briefOf(project);
  return {
    language: project.language,
    topic: brief.topic ?? { title: project.title },
    title: project.title,
    genre: narrationOf(project).genre,
    duration_us: Math.max(0, Math.round(project.timeline.duration_us)),
    chapters,
  };
}

// -- chapters -----------------------------------------------------------------------------------

export interface YoutubeChapter {
  at_us: number;
  label: string;
}

export interface ChapterList {
  chapters: YoutubeChapter[];
  /** "few": YouTube will not show chapters; "none": the timeline has no chapter markers. */
  problem: "none" | "few" | null;
  /** Markers left out because their chapter would be shorter than 10 s. */
  dropped: number;
}

/**
 * Chapters as YouTube wants them: the first at 0:00, each at least 10 s long. A chapter too
 * short to keep is joined to the one before it (its marker is dropped).
 */
export function youtubeChapters(timeline: Timeline): ChapterList {
  const end = timeline.duration_us;
  const marks = timeline.markers.filter((m) => m.kind === "chapter" && m.at_us < end).sort((a, b) => a.at_us - b.at_us);
  if (!marks.length) return { chapters: [], problem: "none", dropped: 0 };
  const kept: YoutubeChapter[] = [];
  for (const [i, m] of marks.entries()) {
    const at = i === 0 ? 0 : m.at_us;
    const label = m.label.trim() || String(i + 1);
    const last = kept[kept.length - 1];
    if (last && at - last.at_us < MIN_CHAPTER_US) continue;
    kept.push({ at_us: at, label });
  }
  while (kept.length > 1 && end - kept[kept.length - 1]!.at_us < MIN_CHAPTER_US) kept.pop();
  return { chapters: kept, problem: kept.length < MIN_CHAPTERS ? "few" : null, dropped: marks.length - kept.length };
}

/** "07:05" under an hour, "1:07:05" for longer videos (all lines in one format). */
export function timecode(us: number, hours: boolean): string {
  const total = Math.floor(us / 1_000_000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return hours ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

export function chaptersText(list: ChapterList, durationUs: number): string {
  if (list.problem) return "";
  const hours = durationUs >= 3600 * 1_000_000;
  return list.chapters.map((c) => `${timecode(c.at_us, hours)} ${c.label.replace(/[<>]/g, "")}`).join("\n");
}

// -- credits ------------------------------------------------------------------------------------

export type CreditKind = "pictures" | "music" | "sounds";

interface Origin {
  type?: string;
  author?: string | null;
  license?: string | null;
  url?: string | null;
  attribution?: string | null;
}

const FREE_LICENSES = /^(cc0|pd|public domain|generated)/i;

/** The line naming an asset: its prepared attribution, or author, license and link. */
export function creditLine(origin: Origin | undefined): string {
  if (!origin || origin.type === "manual_ai") return "";
  // The author's own file is credited only when they gave it a license that asks for it
  // ("Project licenses", ADR 0068).
  if (origin.type === "user" && !/^cc[ -]?by/i.test((origin.license ?? "").trim())) return "";
  const ready = (origin.attribution ?? "").trim();
  if (ready) return ready;
  if (origin.type === "generated" || !origin.license || FREE_LICENSES.test(origin.license)) return "";
  return [origin.author, origin.license, origin.url].filter((x) => x && x.trim()).join(", ");
}

/**
 * Credits of the assets the video uses, each once, in the order they appear: pictures and
 * footage, then music, then sound effects. Voice-over and the user's own files need none.
 */
export function projectCredits(project: Project): Record<CreditKind, string[]> {
  const out: Record<CreditKind, string[]> = { pictures: [], music: [], sounds: [] };
  const seen = new Set<string>();
  const uses: { kind: CreditKind; start: number; assetId: string }[] = [];
  for (const track of project.timeline.tracks) {
    const kind: CreditKind | null =
      track.kind === "main_video" || track.kind === "overlay_video" || track.kind === "graphics"
        ? "pictures"
        : track.kind === "music"
          ? "music"
          : track.kind === "sfx"
            ? "sounds"
            : null;
    if (!kind) continue;
    for (const clip of track.clips) if (clip.asset_id) uses.push({ kind, start: clip.start_us, assetId: clip.asset_id });
  }
  uses.sort((a, b) => a.start - b.start);
  for (const use of uses) {
    const asset = project.assets[use.assetId] as { origin?: Origin } | undefined;
    const line = creditLine(asset?.origin);
    if (!line || seen.has(line)) continue;
    seen.add(line);
    out[use.kind].push(line);
  }
  return out;
}

// -- description --------------------------------------------------------------------------------

/** Headings of the description, in the language of the video (not of the interface). */
const HEADINGS: Record<string, Record<"chapters" | "sources" | CreditKind, string>> = {
  en: { chapters: "Chapters", sources: "Sources", pictures: "Images and footage", music: "Music", sounds: "Sound effects" },
  ru: { chapters: "Главы", sources: "Источники", pictures: "Изображения и видео", music: "Музыка", sounds: "Звуковые эффекты" },
  es: { chapters: "Capítulos", sources: "Fuentes", pictures: "Imágenes y vídeos", music: "Música", sounds: "Efectos de sonido" },
  de: { chapters: "Kapitel", sources: "Quellen", pictures: "Bilder und Videos", music: "Musik", sounds: "Soundeffekte" },
};

export interface Description {
  text: string;
  chapters: ChapterList;
  sources: number;
  /** Sources left out to stay within YouTube's 5000 characters. */
  trimmedSources: number;
  credits: number;
  /** Still over the limit (the credits alone are too long). */
  tooLong: boolean;
}

/** The full description: the AI's words, chapter timecodes, sources and credits. */
export function buildDescription(project: Project, body = youtubeOf(project).description ?? ""): Description {
  const h = HEADINGS[project.language] ?? HEADINGS.en!;
  const chapters = youtubeChapters(project.timeline);
  const credits = projectCredits(project);
  const sources = projectSources(project);
  const chapterBlock = chaptersText(chapters, project.timeline.duration_us);
  const creditBlocks = (Object.keys(credits) as CreditKind[])
    .filter((k) => credits[k].length)
    .map((k) => `${h[k]}:\n${credits[k].join("\n")}`);
  const compose = (shown: number): string => {
    const blocks = [body.replace(/[<>]/g, "").trim()];
    if (chapterBlock) blocks.push(`${h.chapters}:\n${chapterBlock}`);
    if (shown > 0) blocks.push(`${h.sources}:\n${sourcesText(sources.slice(0, shown)).replace(/[<>]/g, "")}${shown < sources.length ? "\n…" : ""}`);
    blocks.push(...creditBlocks);
    return blocks.filter(Boolean).join("\n\n");
  };
  let shown = sources.length;
  let text = compose(shown);
  while (text.length > DESCRIPTION_LIMIT && shown > 0) text = compose(--shown);
  const creditCount = Object.values(credits).reduce((n, list) => n + list.length, 0);
  return {
    text,
    chapters,
    sources: sources.length,
    trimmedSources: sources.length - shown,
    credits: creditCount,
    tooLong: text.length > DESCRIPTION_LIMIT,
  };
}

// -- tags ---------------------------------------------------------------------------------------

/** How YouTube counts a tag: a tag with spaces is quoted, so it costs two more characters. */
const tagCost = (tag: string): number => tag.length + (tag.includes(" ") ? 2 : 0);

/** Tags from a comma-separated line: cleaned, each once. */
export function parseTags(line: string): string[] {
  const out = new Map<string, string>();
  for (const raw of line.split(",")) {
    const tag = raw.replace(/[<>#]/g, "").replace(/\s+/g, " ").trim();
    if (tag && !out.has(tag.toLowerCase())) out.set(tag.toLowerCase(), tag);
  }
  return [...out.values()];
}

/** The tags that fit YouTube's 500 characters (commas count), in their order. */
export function fitTags(tags: string[]): { kept: string[]; dropped: string[]; used: number } {
  const kept: string[] = [];
  const dropped: string[] = [];
  let used = 0;
  for (const tag of tags) {
    const cost = tagCost(tag) + (kept.length ? 1 : 0);
    if (used + cost <= TAGS_LIMIT) {
      kept.push(tag);
      used += cost;
    } else dropped.push(tag);
  }
  return { kept, dropped, used };
}

// -- files --------------------------------------------------------------------------------------

export interface PackageFile {
  name: string;
  text: string;
}

/** Folder of the package next to the videos: renders/youtube-<language>/. */
export const packageFolder = (project: Project): string => `youtube-${project.language}`;

/** The text files of the package. */
export function packageFiles(project: Project): PackageFile[] {
  const state = youtubeOf(project);
  const titles = [...new Set([state.title, ...(state.titles ?? [])].map((t) => (t ?? "").trim()).filter(Boolean))];
  const files: PackageFile[] = [
    { name: "description.txt", text: buildDescription(project).text + "\n" },
    { name: "title_options.txt", text: titles.join("\n") + "\n" },
    { name: "tags.txt", text: fitTags(state.tags ?? []).kept.join(", ") + "\n" },
  ];
  if (state.thumbnail_texts?.length) files.push({ name: "thumbnail_texts.txt", text: state.thumbnail_texts.join("\n") + "\n" });
  if (hasSubtitles(project.timeline)) files.push({ name: `subtitles.${project.language}.srt`, text: toSrt(project.timeline) });
  return files;
}
