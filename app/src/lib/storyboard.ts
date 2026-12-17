// Steps 6–7: the storyboard and the visuals of its scenes.
// The voice-over is laid out on one timeline (paragraphs one after another), split into scenes
// of 5–8, 8–12 or 10–15 seconds (the narration's shot length) at phrase boundaries, and each scene gets a planned shot (storyboard.describe)
// and a picture from archives or stocks (media.search / media.download). Jobs only return
// results; this module writes them into the project (ADR 0006).

import { bibleStyle, scenePaint, type StyleBible } from "./styleBible";
import type {
  Job,
  MediaAsset,
  MediaCandidate,
  MotionType,
  Paragraph,
  Project,
  Scene,
  ShotType,
  WordTiming,
} from "../engine/types";
import { SHOT_TYPES } from "../engine/types";
import { paragraphVoiceKey, segmentWindow, stripMarkup, voiceStatus } from "./voice";
import { shotLengthOf, SHOT_LENGTHS, type ShotLengthSpec } from "./shotLength";
import { briefOf, narrationOf, narrationRate, newId, scriptOf } from "./wizard";
import { isShortProject } from "./frame";

/** Silence between paragraphs and between chapters on the narration timeline. */
export const PARAGRAPH_GAP_US = 300_000;
export const CHAPTER_GAP_US = 1_000_000;
/** In a Short the paragraphs follow each other closely (ADR 0089). */
export const SHORT_PARAGRAPH_GAP_US = 80_000;

export const SCENE_MIN_US = SHOT_LENGTHS.short.min_us;
export const SCENE_MAX_US = SHOT_LENGTHS.short.max_us;
/** Scenes planned by one storyboard.describe job, and searched by one media.search job. */
export const DESCRIBE_BATCH = 20;
export const SEARCH_BATCH = 8;
/** Scenes per image.generate job (a picture takes 15–90 s on the reference laptop). */
export const GENERATE_BATCH = 10;
/** The same picture is not used again closer than this (docs/media-sources.md). */
export const REPEAT_WINDOW_US = 120_000_000;

// -- narration layout -----------------------------------------------------------------------

/** How strongly the text breaks after a word: 4 chapter end … 0 inside a phrase. */
export type Boundary = 0 | 1 | 2 | 3 | 4;

export interface LayoutWord {
  text: string;
  start_us: number;
  end_us: number;
  chapter_id: string;
  paragraph_id: string;
  /** Index of the word in its paragraph. */
  index: number;
  boundary: Boundary;
}

export interface NarrationLayout {
  words: LayoutWord[];
  duration_us: number;
  /** Paragraphs whose times are estimated from the pace (no current voice-over). */
  estimated: number;
  /** Voiced paragraphs whose fragments have no word timings (times spread by word length). */
  untimed: number;
  /** Where every paragraph with words sits on the timeline; `voiced` when its audio is current. */
  paragraphs: { id: string; chapter_id: string; start_us: number; duration_us: number; voiced: boolean }[];
}

/** The words of a paragraph as the voice-over and the storyboard see them. */
export const paragraphWords = (text: string): string[] =>
  stripMarkup(text.replace(/\[\[pause:\d+\]\]/gi, " "))
    .split(/\s+/)
    .filter(Boolean);

const letters = (word: string) => word.replace(/[^\p{L}\p{N}]/gu, "").length || 1;

/** Splits [start, end] between words in proportion to their length (like align.py). */
export function spread(words: string[], startUs: number, endUs: number): [number, number][] {
  const weights = words.map(letters);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, endUs - startUs);
  const out: [number, number][] = [];
  let at = startUs;
  weights.forEach((weight, i) => {
    const next = i === words.length - 1 ? endUs : at + Math.round((span * weight) / total);
    out.push([at, next]);
    at = next;
  });
  return out;
}

const SENTENCE_END = /[.!?…]["»”’')\]]*$/u;
const CLAUSE_END = /[,;:—–]["»”’')\]]*$/u;
const DASH = /^[—–-]$/u;

function boundaryAfter(word: string, next: string | undefined): Boundary {
  if (SENTENCE_END.test(word)) return 3;
  if (CLAUSE_END.test(word) || (next !== undefined && DASH.test(next))) return 2;
  return 0;
}

interface TimedWord {
  text: string;
  start_us: number;
  end_us: number;
}

/** Word times of a paragraph from its start, and the paragraph's spoken length. */
function paragraphTimes(
  paragraph: Paragraph,
  key: string,
  wpm: number,
  tight = false,
): { words: TimedWord[]; duration: number; kind: "timed" | "untimed" | "estimated" } {
  const audio = paragraph.audio;
  if (audio && voiceStatus(paragraph, key) === "ready") {
    const words: TimedWord[] = [];
    let offset = 0;
    let untimed = false;
    for (const segment of audio.segments) {
      const own = segment.text.split(/\s+/).filter(Boolean);
      const timings: WordTiming[] =
        segment.words && segment.words.length === own.length
          ? segment.words
          : spread(own, 0, segment.duration_us).map(([s, e], i) => ({ text: own[i]!, start_us: s, end_us: e }));
      if (!segment.words) untimed = true;
      // In a Short only the part around the words is heard (ADR 0089); the same window cuts the voice clips.
      const win = segmentWindow(segment, tight);
      const length = win.out_us - win.in_us;
      for (const w of timings) {
        const start = Math.min(length, Math.max(0, w.start_us - win.in_us));
        words.push({ text: w.text, start_us: offset + start, end_us: offset + Math.min(length, Math.max(start, w.end_us - win.in_us)) });
      }
      offset += length + win.gap_us;
    }
    return { words, duration: offset, kind: untimed ? "untimed" : "timed" };
  }
  const own = paragraphWords(paragraph.text);
  // ~60/wpm seconds a word on average, spread by word length.
  const duration = Math.round((own.length * 60_000_000) / wpm);
  const words = spread(own, 0, duration).map(([s, e], i) => ({ text: own[i]!, start_us: s, end_us: e }));
  return { words, duration, kind: "estimated" };
}

/** Lays the whole voice-over out on one timeline: paragraphs and chapters one after another. */
export function narrationLayout(project: Project): NarrationLayout {
  const wpm = narrationRate(narrationOf(project));
  const tight = isShortProject(project);
  const words: LayoutWord[] = [];
  let at = 0;
  let estimated = 0;
  let untimed = 0;
  const placed: NarrationLayout["paragraphs"] = [];
  const chapters = scriptOf(project).chapters.filter((c) => c.paragraphs.some((p) => paragraphWords(p.text).length));
  chapters.forEach((chapter, ci) => {
    const paragraphs = chapter.paragraphs.filter((p) => paragraphWords(p.text).length);
    paragraphs.forEach((paragraph, pi) => {
      const timed = paragraphTimes(paragraph, paragraphVoiceKey(project, paragraph), wpm, tight);
      if (timed.kind === "estimated") estimated += 1;
      if (timed.kind === "untimed") untimed += 1;
      placed.push({ id: paragraph.id, chapter_id: chapter.id, start_us: at, duration_us: timed.duration, voiced: timed.kind !== "estimated" });
      timed.words.forEach((w, index) => {
        const last = index === timed.words.length - 1;
        const boundary: Boundary = last
          ? pi === paragraphs.length - 1
            ? 4
            : 3
          : boundaryAfter(w.text, timed.words[index + 1]?.text);
        words.push({
          text: w.text,
          start_us: at + w.start_us,
          end_us: at + w.end_us,
          chapter_id: chapter.id,
          paragraph_id: paragraph.id,
          index,
          boundary,
        });
      });
      at += timed.duration;
      if (pi < paragraphs.length - 1) at += tight ? SHORT_PARAGRAPH_GAP_US : PARAGRAPH_GAP_US;
    });
    if (ci < chapters.length - 1) at += CHAPTER_GAP_US;
  });
  return { words, duration_us: at, estimated, untimed, paragraphs: placed };
}

// -- splitting into scenes ------------------------------------------------------------------

/** [first, last) word ranges of scenes within one chapter's words. */
export function splitRanges(words: LayoutWord[], spec: ShotLengthSpec = SHOT_LENGTHS.short): [number, number][] {
  const { min_us: SCENE_MIN, max_us: SCENE_MAX, target_us: SCENE_TARGET_US, tiny_us: SCENE_TINY_US } = spec;
  const ranges: [number, number][] = [];
  const n = words.length;
  let i = 0;
  while (i < n) {
    const start = words[i]!.start_us;
    if (words[n - 1]!.end_us - start <= SCENE_MAX) {
      ranges.push([i, n]);
      break;
    }
    let best = -1;
    let bestScore = -Infinity;
    let fallback = -1; // a phrase end before the minimum length
    let closest = i; // any word, closest to the target length
    for (let j = i; j < n; j++) {
      const duration = words[j]!.end_us - start;
      if (duration > SCENE_MAX && j > i) break;
      const strength = words[j]!.boundary;
      if (Math.abs(duration - SCENE_TARGET_US) <= Math.abs(words[closest]!.end_us - start - SCENE_TARGET_US)) closest = j;
      if (strength === 0) continue;
      if (duration >= SCENE_MIN) {
        const score = strength * 2 - Math.abs(duration - SCENE_TARGET_US) / 1_000_000;
        if (score > bestScore) {
          bestScore = score;
          best = j;
        }
      } else if (duration >= SCENE_TINY_US) {
        fallback = j;
      }
    }
    const cut = best >= 0 ? best : fallback >= 0 ? fallback : closest;
    ranges.push([i, cut + 1]);
    i = cut + 1;
  }
  // A tiny last scene joins the previous one if the result is not much too long.
  if (ranges.length > 1) {
    const [a, b] = ranges[ranges.length - 1]!;
    const [pa] = ranges[ranges.length - 2]!;
    const tail = words[b - 1]!.end_us - words[a]!.start_us;
    if (tail < SCENE_TINY_US && words[b - 1]!.end_us - words[pa]!.start_us <= SCENE_MAX + 2_000_000) {
      ranges.splice(ranges.length - 2, 2, [pa, b]);
    }
  }
  return ranges;
}

const emptyVisual = (): Pick<
  Scene,
  "visual_description" | "search_queries" | "image_prompt" | "shot_type" | "motion" | "candidates" | "chosen" | "chosen_candidate" | "overlays"
> => ({
  visual_description: "",
  search_queries: [],
  image_prompt: "",
  shot_type: "archive_photo",
  motion: { type: "ken_burns", params: {} },
  candidates: [],
  chosen: null,
  chosen_candidate: null,
  overlays: [],
});

/** Scenes cover the whole timeline: each one lasts until the next begins. */
function closeGaps(scenes: Scene[], durationUs: number): Scene[] {
  return scenes.map((scene, i) => ({
    ...scene,
    start_us: i === 0 ? 0 : scene.start_us,
    end_us: i === scenes.length - 1 ? Math.max(durationUs, scene.start_us) : scenes[i + 1]!.start_us,
  }));
}

/**
 * Splits the voice-over into scenes. Scenes of the current storyboard whose text did not
 * change keep their id, plan and picture.
 */
export function buildScenes(project: Project, layout = narrationLayout(project)): Scene[] {
  const previous = new Map<string, Scene[]>();
  for (const scene of scenesOf(project)) {
    const key = `${scene.chapter_id}|${scene.text}`;
    previous.set(key, [...(previous.get(key) ?? []), scene]);
  }
  const scenes: Scene[] = [];
  const spec = SHOT_LENGTHS[shotLengthOf(narrationOf(project).shot_length)];
  let from = 0;
  while (from < layout.words.length) {
    const chapterId = layout.words[from]!.chapter_id;
    let to = from;
    while (to < layout.words.length && layout.words[to]!.chapter_id === chapterId) to++;
    const words = layout.words.slice(from, to);
    for (const [a, b] of splitRanges(words, spec)) {
      const part = words.slice(a, b);
      const text = part.map((w) => w.text).join(" ");
      const reused = previous.get(`${chapterId}|${text}`)?.shift();
      scenes.push({
        ...(reused ?? { id: newId(), ...emptyVisual() }),
        chapter_id: chapterId,
        paragraph_ids: [...new Set(part.map((w) => w.paragraph_id))],
        first_word: { paragraph_id: part[0]!.paragraph_id, index: part[0]!.index },
        word_count: part.length,
        text,
        start_us: part[0]!.start_us,
        end_us: part[part.length - 1]!.end_us,
      });
    }
    from = to;
  }
  return closeGaps(scenes, layout.duration_us);
}

export const scenesOf = (project: Project): Scene[] => (project.scenes ?? []) as unknown as Scene[];

export const withScenes = (project: Project, change: (scenes: Scene[]) => Scene[]): Project => ({
  ...project,
  scenes: change(scenesOf(project)) as unknown as Record<string, unknown>[],
});

export const patchScenes = (project: Project, ids: Iterable<string>, change: (scene: Scene) => Scene): Project => {
  const set = new Set(ids);
  return withScenes(project, (scenes) => scenes.map((s) => (set.has(s.id) ? change(s) : s)));
};

/** Where each word of the layout is, by "paragraph|index". */
export const wordStarts = (layout: NarrationLayout): Map<string, number> =>
  new Map(layout.words.map((w, i) => [`${w.paragraph_id}|${w.index}`, i]));

/** The script words a scene stands for, or null when the script no longer has them. */
export function sceneWords(scene: Scene, layout: NarrationLayout, starts: Map<string, number>): LayoutWord[] | null {
  const at = starts.get(`${scene.first_word.paragraph_id}|${scene.first_word.index}`);
  if (at === undefined) return null;
  const words = layout.words.slice(at, at + scene.word_count);
  if (words.length !== scene.word_count || words.map((w) => w.text).join(" ") !== scene.text) return null;
  return words;
}

export interface Retimed {
  scenes: Scene[];
  /** Ids of scenes whose words are no longer in the script (edited text). */
  stale: Set<string>;
  changed: boolean;
}

/** Updates scene times after the voice-over changed; scenes of edited text are reported stale. */
export function retimeScenes(project: Project, layout = narrationLayout(project)): Retimed {
  const starts = wordStarts(layout);
  const stale = new Set<string>();
  const current = scenesOf(project);
  const timed = current.map((scene) => {
    const words = sceneWords(scene, layout, starts);
    if (!words) {
      stale.add(scene.id);
      return scene;
    }
    return { ...scene, start_us: words[0]!.start_us, end_us: words[words.length - 1]!.end_us };
  });
  const scenes = stale.size ? timed : closeGaps(timed, layout.duration_us);
  const changed = scenes.some((s, i) => s.start_us !== current[i]!.start_us || s.end_us !== current[i]!.end_us);
  return { scenes: changed ? scenes : current, stale, changed };
}

// -- storyboard.describe ----------------------------------------------------------------------

export const isDescribed = (scene: Scene): boolean => !!scene.visual_description.trim() && scene.search_queries.length > 0;

export interface SceneJobRequest {
  sceneIds: string[];
  params: Record<string, unknown>;
}

/** storyboard.describe requests for `targets`: by chapter, in batches, with the shot before. */
export function describeRequests(project: Project, targets: Scene[]): SceneJobRequest[] {
  const brief = briefOf(project);
  const narration = narrationOf(project);
  const all = scenesOf(project);
  const chapters = new Map(scriptOf(project).chapters.map((c) => [c.id, c.title]));
  const wanted = new Set(targets.map((s) => s.id));
  const requests: SceneJobRequest[] = [];
  let batch: Scene[] = [];
  const flush = () => {
    if (!batch.length) return;
    const index = all.findIndex((s) => s.id === batch[0]!.id);
    const before = index > 0 ? all[index - 1] : undefined;
    requests.push({
      sceneIds: batch.map((s) => s.id),
      params: {
        language: project.language,
        topic: brief.topic ?? { title: project.title },
        title: brief.concept?.title ?? project.title,
        genre: narration.genre,
        style: narration.style,
        chapter_title: chapters.get(batch[0]!.chapter_id) ?? "",
        media: narration.media ?? "video",
        previous: before && before.chapter_id === batch[0]!.chapter_id ? before.visual_description : "",
        scenes: batch.map((s) => ({ id: s.id, text: s.text, duration_us: s.end_us - s.start_us })),
        scene_ids: batch.map((s) => s.id),
      },
    });
    batch = [];
  };
  // A batch is consecutive wanted scenes of one chapter.
  for (const scene of all) {
    if (!wanted.has(scene.id)) {
      flush();
      continue;
    }
    if (batch.length && (batch[0]!.chapter_id !== scene.chapter_id || batch.length >= DESCRIBE_BATCH)) flush();
    batch.push(scene);
  }
  flush();
  return requests;
}

interface DescribedScene {
  id: string;
  visual_description: string;
  search_queries: string[];
  entities?: string[];
  image_prompt: string;
  shot_type: string;
  motion: string;
  /** The AI director's camera (ADR 0119), only where the words point at a detail. */
  camera?: Record<string, unknown> | null;
}

const failure = (job: Job) => (job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"));

const asShot = (value: string): ShotType => (SHOT_TYPES.includes(value as ShotType) ? (value as ShotType) : "archive_photo");
const asMotion = (value: string): MotionType => (value === "static" || value === "parallax" ? value : "ken_burns");

/** Applies a finished storyboard.describe job; null when no scene waits for it. */
export function applyDescribeJob(project: Project, job: Job): Project | null {
  const waiting = scenesOf(project).filter((s) => s.describe_job_id === job.id);
  if (!waiting.length) return null;
  const ok = job.status === "done" && job.result !== null;
  const results = new Map(((job.result?.scenes as DescribedScene[] | undefined) ?? []).map((r) => [r.id, r]));
  return patchScenes(
    project,
    waiting.map((s) => s.id),
    (scene) => {
      const r = results.get(scene.id);
      if (!ok || !r) return { ...scene, describe_job_id: null, describe_error: ok ? "no answer for the scene" : failure(job) };
      return {
        ...scene,
        visual_description: r.visual_description,
        search_queries: r.search_queries,
        entities: r.entities ?? [],
        image_prompt: r.image_prompt,
        shot_type: asShot(r.shot_type),
        motion: { type: asMotion(r.motion), params: r.camera ? { director: r.camera } : {} },
        describe_job_id: null,
        describe_error: null,
      };
    },
  );
}

// -- media.search / media.download -------------------------------------------------------------

export const hasVisual = (project: Project, scene: Scene): boolean => !!scene.chosen && !!project.assets[scene.chosen];

/** Candidate ids shown by scenes within the repeat window of `scene` (not the scene itself). */
export function nearbyChosen(scenes: Scene[], scene: Scene): string[] {
  return scenes
    .filter(
      (s) =>
        s.id !== scene.id &&
        s.chosen_candidate &&
        s.end_us > scene.start_us - REPEAT_WINDOW_US &&
        s.start_us < scene.end_us + REPEAT_WINDOW_US,
    )
    .map((s) => s.chosen_candidate!);
}

/** media.search requests: batches of consecutive scenes, each scene with media to avoid. */
export function searchRequests(project: Project, targets: Scene[], directory: string): SceneJobRequest[] {
  const all = scenesOf(project);
  const usable = targets.filter((s) => s.search_queries.length);
  const requests: SceneJobRequest[] = [];
  for (let i = 0; i < usable.length; i += SEARCH_BATCH) {
    const batch = usable.slice(i, i + SEARCH_BATCH);
    requests.push({
      sceneIds: batch.map((s) => s.id),
      params: {
        directory,
        ...(isShortProject(project) ? { vertical: true } : {}),
        download: true,
        scenes: batch.map((s) => ({
          id: s.id,
          queries: s.search_queries,
          shot_type: s.shot_type,
          prefer: narrationOf(project).media ?? "video",
          avoid: nearbyChosen(all, s),
          // Named things of the shot: looked up in Wikidata, required in stock captions.
          ...(s.entities?.length ? { entities: s.entities } : {}),
          // Found pictures are compared with the English image prompt (CLIP, ADR 0050).
          describe: s.image_prompt.trim() ? [s.image_prompt.trim().slice(0, 1000)] : [],
        })),
      },
    });
  }
  return requests;
}

/** A media.search request with the user's own query: lists candidates, downloads nothing. */
export function customSearchRequest(project: Project, scene: Scene, query: string, directory: string): SceneJobRequest {
  return {
    sceneIds: [scene.id],
    params: {
      directory,
      ...(isShortProject(project) ? { vertical: true } : {}),
      download: false,
      per_scene: 12,
      scenes: [{ id: scene.id, queries: [query], shot_type: scene.shot_type, prefer: narrationOf(project).media ?? "video", avoid: nearbyChosen(scenesOf(project), scene) }],
    },
  };
}

/**
 * "More" (ADR 0091): every query of the scene, the next page of every source; candidates the
 * scene already has are left out and the new ones are added to them.
 */
export function moreSearchRequest(project: Project, scene: Scene, directory: string): SceneJobRequest {
  const queries = scene.search_queries.filter((q) => q.trim()).slice(0, 6);
  return {
    sceneIds: [scene.id],
    params: {
      directory,
      ...(isShortProject(project) ? { vertical: true } : {}),
      download: false,
      per_scene: 24,
      more: Math.min(10, (scene.search_page ?? 0) + 1),
      scenes: [
        {
          id: scene.id,
          queries: queries.length ? queries : [scene.visual_description.slice(0, 80) || scene.text.slice(0, 80)],
          shot_type: scene.shot_type,
          prefer: narrationOf(project).media ?? "video",
          avoid: nearbyChosen(scenesOf(project), scene),
          ...(scene.entities?.length ? { entities: scene.entities } : {}),
          exclude: scene.candidates.map((c) => c.id).slice(-1000),
        },
      ],
    },
  };
}

/** Candidates of the scene at most: older ones beyond it drop off (the chosen one stays). */
export const MAX_CANDIDATES = 120;

export const downloadRequest = (scene: Scene, candidate: MediaCandidate, directory: string): SceneJobRequest => ({
  sceneIds: [scene.id],
  params: { directory, candidate, scene_id: scene.id },
});

// -- image.generate (ADR 0042) -----------------------------------------------------------------

/** Whether the scene has a prompt for an image generator. */
export const canGenerate = (scene: Scene): boolean => !!scene.image_prompt.trim();

/**
 * image.generate requests: batches of consecutive scenes with prompts; a new seed each time.
 * `reference`: a picture of the project the new ones look like (IP-Adapter, ADR 0043).
 * `bible`: the project's style bible (ADR 0046): its look, its rules and the characters of each
 * scene (their appearance, reference picture and fixed seed). `vertical`: a Short's 9:16 pictures.
 */
export function generateRequests(
  targets: Scene[],
  directory: string,
  { reference, bible, vertical }: { reference?: string; bible?: StyleBible; vertical?: boolean } = {},
): SceneJobRequest[] {
  const usable = targets.filter(canGenerate);
  const style = bible ? bibleStyle(bible) : "";
  const negative = bible?.negative.trim() ?? "";
  const requests: SceneJobRequest[] = [];
  for (let i = 0; i < usable.length; i += GENERATE_BATCH) {
    const batch = usable.slice(i, i + GENERATE_BATCH);
    requests.push({
      sceneIds: batch.map((s) => s.id),
      params: {
        directory,
        ...(style ? { style } : {}),
        ...(negative ? { negative } : {}),
        // A Short's pictures are made 9:16 (ADR 0087).
        ...(vertical ? { vertical: true } : {}),
        scenes: batch.map((s) => {
          const paint = bible ? scenePaint(s, bible) : { prompt: s.image_prompt.trim(), reference: null, seed: null };
          const ref = reference ?? paint.reference;
          return { id: s.id, prompt: paint.prompt, ...(ref ? { reference: ref } : {}), ...(paint.seed !== null ? { seed: paint.seed } : {}) };
        }),
      },
    });
  }
  return requests;
}

/** Puts a generated picture first among the scene's candidates. */
export const withGenerated = (scene: Scene, candidate: MediaCandidate): MediaCandidate[] => [
  candidate,
  ...scene.candidates.filter((c) => c.id !== candidate.id),
];

export const markSceneJob = (project: Project, ids: string[], jobId: string, field: "describe" | "media"): Project =>
  patchScenes(project, ids, (s) =>
    field === "describe" ? { ...s, describe_job_id: jobId, describe_error: null } : { ...s, media_job_id: jobId, media_error: null },
  );

export interface Downloaded {
  candidate_id: string;
  path: string;
  kind: MediaCandidate["kind"];
  width: number;
  height: number;
  duration_us: number | null;
}

/** Media sources that are archives and museums rather than stocks. */
const ARCHIVES = new Set(["wikimedia", "met", "cleveland", "smithsonian", "europeana", "nasa", "internet_archive"]);

/** The asset of a downloaded candidate; an existing asset of the same file is reused. */
export function assetFor(assets: Record<string, unknown>, candidate: MediaCandidate, file: Downloaded): string {
  for (const [id, asset] of Object.entries(assets)) {
    if ((asset as { path?: string }).path === file.path) return id;
  }
  const asset: MediaAsset = {
    id: newId(),
    // Music of the chapters is an "audio" asset too (lib/music.ts), as an imported sound is.
    kind: file.kind as MediaAsset["kind"],
    path: file.path,
    proxy_path: null,
    width: file.width,
    height: file.height,
    duration_us: file.duration_us,
    origin: {
      type: candidate.prompt ? "generated" : ARCHIVES.has(candidate.provider) ? "archive" : "stock",
      provider: candidate.provider,
      url: candidate.page_url || null,
      author: candidate.author || null,
      license: candidate.license,
      attribution: candidate.attribution || null,
      prompt: candidate.prompt ?? null,
      seed: candidate.seed ?? null,
      model: candidate.model ?? null,
      ...(candidate.cost_usd ? { cost_usd: candidate.cost_usd } : {}),
    },
  };
  assets[asset.id] = asset;
  return asset.id;
}

interface SearchItem {
  id: string;
  candidates: MediaCandidate[];
  chosen: Downloaded | null;
  error: string | null;
}

/** Applies a finished media.search or media.download job; null when no scene waits for it. */
export function applyMediaJob(project: Project, job: Job): Project | null {
  const waiting = scenesOf(project).filter((s) => s.media_job_id === job.id);
  if (!waiting.length) return null;
  const ok = job.status === "done" && job.result !== null;
  const assets: Record<string, unknown> = { ...project.assets };

  if (job.kind === "media.download") {
    const candidate = job.params.candidate as MediaCandidate;
    const file = job.result as unknown as Downloaded | null;
    const next = patchScenes(
      project,
      waiting.map((s) => s.id),
      (scene) => {
        if (!ok || !file) return { ...scene, media_job_id: null, media_error: failure(job) };
        const chosen = assetFor(assets, candidate, file);
        return { ...scene, chosen, chosen_candidate: candidate.id, media_job_id: null, media_error: null };
      },
    );
    return { ...next, assets };
  }

  const items = new Map(((job.result?.items as SearchItem[] | undefined) ?? []).map((i) => [i.id, i]));
  if (job.kind === "image.generate") {
    // Every new picture becomes the scene's choice; the earlier ones stay as candidates.
    const next = patchScenes(
      project,
      waiting.map((s) => s.id),
      (scene) => {
        const item = items.get(scene.id);
        const made = item?.candidates[0];
        if (!item || !made || !item.chosen) {
          return { ...scene, media_job_id: null, media_error: item?.error ?? (ok ? "no answer for the scene" : failure(job)) };
        }
        const chosen = assetFor(assets, made, item.chosen);
        return { ...scene, candidates: withGenerated(scene, made), chosen, chosen_candidate: made.id, media_job_id: null, media_error: null };
      },
    );
    return { ...next, assets };
  }
  const next = patchScenes(
    project,
    waiting.map((s) => s.id),
    (scene) => {
      const item = items.get(scene.id);
      if (!ok || !item) return { ...scene, media_job_id: null, media_error: ok ? "no answer for the scene" : failure(job) };
      const page = Number(job.params.more ?? 0);
      if (page > 0) {
        // "More": new candidates go after the ones the scene has.
        const known = new Set(scene.candidates.map((c) => c.id));
        const added = item.candidates.filter((c) => !known.has(c.id));
        const merged = [...scene.candidates, ...added];
        const kept = merged.length > MAX_CANDIDATES ? merged.filter((c, i) => i >= merged.length - MAX_CANDIDATES || c.id === scene.chosen_candidate) : merged;
        return {
          ...scene,
          candidates: kept,
          search_page: page,
          search_exhausted: added.length === 0,
          media_job_id: null,
          media_error: added.length || item.error === "nothing found" ? null : item.error,
        };
      }
      let candidates = item.candidates.length ? item.candidates : scene.candidates;
      // The picture on screen stays among the candidates (a custom search replaces the list).
      const current = scene.candidates.find((c) => c.id === scene.chosen_candidate);
      if (!item.chosen && current && !candidates.some((c) => c.id === current.id)) candidates = [current, ...candidates];
      const chosenCandidate = item.chosen ? item.candidates.find((c) => c.id === item.chosen!.candidate_id) : undefined;
      if (item.chosen && chosenCandidate) {
        const chosen = assetFor(assets, chosenCandidate, item.chosen);
        return { ...scene, candidates, chosen, chosen_candidate: chosenCandidate.id, media_job_id: null, media_error: item.error, search_page: 0, search_exhausted: false };
      }
      return { ...scene, candidates, media_job_id: null, media_error: item.error, search_page: 0, search_exhausted: false };
    },
  );
  return { ...next, assets };
}

/** Jobs that will write into the scenes. */
export function sceneJobIds(project: Project): string[] {
  return scenesOf(project).flatMap((s) => [s.describe_job_id, s.media_job_id].filter((id): id is string => !!id));
}

export const applySceneJob = (project: Project, job: Job): Project | null =>
  job.kind === "storyboard.describe" ? applyDescribeJob(project, job) : job.kind.startsWith("media.") || job.kind === "image.generate"
      ? applyMediaJob(project, job)
      : null;

// -- attribution ----------------------------------------------------------------------------

/** Lines for the video description: one per used asset that needs or offers attribution. */
export function attributionLines(project: Project): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const scene of scenesOf(project)) {
    if (!scene.chosen || seen.has(scene.chosen)) continue;
    seen.add(scene.chosen);
    const asset = project.assets[scene.chosen] as MediaAsset | undefined;
    if (asset?.origin.attribution) lines.push(asset.origin.attribution);
  }
  // Music of the chapters (lib/music.ts) that is on the timeline.
  const onTimeline = new Set((project.timeline?.tracks ?? []).flatMap((t) => t.clips.map((c) => c.asset_id)));
  for (const chapter of scriptOf(project).chapters) {
    for (const track of chapter.music?.tracks ?? []) {
      if (seen.has(track.asset_id) || !onTimeline.has(track.asset_id)) continue;
      seen.add(track.asset_id);
      const asset = project.assets[track.asset_id] as MediaAsset | undefined;
      if (asset?.origin.attribution) lines.push(asset.origin.attribution);
    }
  }
  return lines;
}
