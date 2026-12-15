// Wizard steps 1–4 on top of the project: typed access to project.brief / project.script
// and applying finished jobs to the project. Jobs only return results; the interface is the
// single writer of the project (docs/project-format.md).

import type {
  Brief,
  Concept,
  Job,
  Narration,
  Paragraph,
  Project,
  Script,
  ScriptChapter,
  Topic,
} from "../engine/types";
import { applyRenderJob, renderJobIds } from "./exportVideo";
import { applyYoutubeJob, youtubeJobIds } from "./youtube";
import { applyAmbienceJob, ambienceJobIds } from "./ambience";
import { applyFactsJob, factsJobIds } from "./facts";
import { applyTranslateJob, translationJobIds } from "./languages";
import { applySpotsJob, spotJobIds } from "./spots";
import { applyMusicJob, musicJobIds } from "./music";
import { applyOverlaysJob, overlayJobIds } from "./overlays";
import { applySceneJob, sceneJobIds } from "./storyboard";
import { applyVoiceJob, voiceJobIds } from "./voice";
import { applyVoiceImportJob } from "./voiceImport";

export const DEFAULT_NARRATION: Narration = {
  genre: "documentary",
  style: "dramatic",
  mood: "epic",
  pace: "medium",
  audience: "general",
  duration_min: 20,
  shot_length: "short",
  media: "video",
};

export const NARRATION_OPTIONS = {
  genre: ["documentary", "story", "explainer", "biography", "top_n", "investigation"],
  style: ["academic", "dramatic", "conversational", "dark", "ironic"],
  mood: ["epic", "tense", "nostalgic", "inspiring"],
  pace: ["slow", "medium", "fast"],
  audience: ["general", "teens", "enthusiasts"],
  shot_length: ["short", "medium", "long"],
  media: ["video", "mixed", "photo"],
} as const;

export const WORDS_PER_MINUTE = { slow: 120, medium: 145, fast: 165 } as const;

/** Words per minute the script is counted at: the voice's measured rate (lib/voiceRate.ts), else the pace's. */
export const narrationRate = (n: Narration): number => n.words_per_minute || WORDS_PER_MINUTE[n.pace] || WORDS_PER_MINUTE.medium;

/** A Short's narration (ADR 0087): 45 s, scenes of 1.5–3 s. */
export const SHORT_NARRATION: Partial<Narration> = { format: "short", duration_s: 45, shot_length: "flash", pace: "fast" };
export const SHORT_SECONDS = { min: 20, max: 60, step: 5 } as const;
/** Genres made for Shorts (ADR 0088): offered first when the project is a Short. */
export const SHORT_GENRES = ["fact_of_day", "did_you_know", "myth_or_truth", "top_3"] as const;
/** Scene lengths offered in a Short. */
export const SHORT_SHOT_LENGTHS = ["flash", "short"] as const;

export const isShort = (n: Narration): boolean => n.format === "short";

/** How many words the script aims at (same numbers as the engines' `target_words`). */
export const narrationWords = (n: Narration): number =>
  isShort(n) ? Math.floor(((n.duration_s ?? 45) * narrationRate(n)) / 60) : n.duration_min * narrationRate(n);

export const newId = (): string => crypto.randomUUID().replace(/-/g, "");

export const briefOf = (project: Project): Brief => project.brief as Brief;
export const scriptOf = (project: Project): Script => {
  const script = project.script as Partial<Script>;
  const chapters = Array.isArray(script.chapters) ? script.chapters : [];
  const out: Script = { chapters };
  if (script.ambience && typeof script.ambience === "object") out.ambience = script.ambience;
  if (script.spot_sounds && typeof script.spot_sounds === "object") out.spot_sounds = script.spot_sounds;
  if (typeof script.sfx_density === "string") out.sfx_density = script.sfx_density;
  return out;
};
export const narrationOf = (project: Project): Narration => ({
  ...DEFAULT_NARRATION,
  ...(briefOf(project).narration ?? {}),
});

export const withBrief = (project: Project, change: (brief: Brief) => Brief): Project => ({
  ...project,
  brief: change(briefOf(project)) as Record<string, unknown>,
});

/** The script changed by `change`; parts it leaves out (the ambience recordings) are kept. */
export const withScript = (project: Project, change: (script: Script) => Script): Project => {
  const before = scriptOf(project);
  return { ...project, script: { ...before, ...change(before) } as unknown as Record<string, unknown> };
};

export const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length;

export function scriptWords(script: Script): number {
  return script.chapters.reduce(
    (sum, c) => sum + c.paragraphs.reduce((s, p) => s + countWords(p.text), 0),
    0,
  );
}

/** Spoken duration of `words` at the narration pace, in seconds. */
export const spokenSeconds = (words: number, narration: Narration): number =>
  Math.round((words / narrationRate(narration)) * 60);

export const paragraphsFrom = (texts: string[]): Paragraph[] =>
  texts.map((text) => ({ id: newId(), text, stale: false }));

export function chaptersFromConcept(concept: Concept): ScriptChapter[] {
  return concept.chapters.map((c) => ({
    id: newId(),
    title: c.title,
    beats: [...c.beats],
    paragraphs: [],
    job_id: null,
    error: null,
  }));
}

/** The concept the script is written from: the chosen one with the script's chapter list. */
export function conceptForScript(concept: Concept, script: Script): Concept {
  if (!script.chapters.length) return concept;
  return {
    ...concept,
    chapters: script.chapters.map((c) => ({ title: c.title, beats: c.beats })),
  };
}

/** True when any job writing into the project is still pending. */
export function pendingJobIds(project: Project): string[] {
  const brief = briefOf(project);
  const ids = Object.values(brief.jobs ?? {}).filter((id): id is string => !!id);
  for (const chapter of scriptOf(project).chapters) {
    if (chapter.job_id) ids.push(chapter.job_id);
    for (const p of chapter.paragraphs) if (p.pending) ids.push(p.pending.job_id);
  }
  return [...ids, ...translationJobIds(project), ...factsJobIds(project), ...voiceJobIds(project), ...sceneJobIds(project), ...overlayJobIds(project), ...musicJobIds(project), ...ambienceJobIds(project), ...spotJobIds(project), ...renderJobIds(project), ...youtubeJobIds(project)];
}

const FINISHED = new Set<Job["status"]>(["done", "failed", "cancelled"]);

function failure(job: Job): string {
  return job.status === "cancelled" ? "cancelled" : (job.error ?? "failed");
}

/**
 * Applies a finished job to the project. Returns the updated project, or null when the job
 * is not finished or not referenced by this project (already applied, or foreign).
 */
export function applyJob(project: Project, job: Job): Project | null {
  if (!FINISHED.has(job.status)) return null;
  const ok = job.status === "done" && job.result !== null;
  const result = job.result ?? {};
  const brief = briefOf(project);

  for (const purpose of ["topics", "concepts", "concept"] as const) {
    if (brief.jobs?.[purpose] !== job.id) continue;
    return withBrief(project, (b) => {
      const jobs = { ...b.jobs };
      delete jobs[purpose];
      const errors = { ...b.errors };
      if (ok) delete errors[purpose];
      else errors[purpose] = failure(job);
      const next: Brief = { ...b, jobs, errors };
      if (!ok) return next;
      if (purpose === "topics") {
        const topics = (result.topics as Topic[]) ?? [];
        next.topics = job.params.append ? [...(b.topics ?? []), ...topics] : topics;
      } else if (purpose === "concepts") {
        next.concepts = (result.concepts as Concept[]) ?? [];
      } else {
        const concept = result.concept as Concept;
        next.concept = concept;
        if (job.kind === "script.merge_concepts") next.concepts = [...(b.concepts ?? []), concept];
      }
      return next;
    });
  }

  // A translated version's chapters are written by script.translate (ADR 0063).
  const translated = applyTranslateJob(project, job);
  if (translated) return translated;

  const script = scriptOf(project);
  for (const chapter of script.chapters) {
    if (chapter.job_id === job.id) {
      return withScript(project, (s) => ({
        chapters: s.chapters.map((c) =>
          c.id !== chapter.id
            ? c
            : ok
              ? { ...c, job_id: null, error: null, paragraphs: paragraphsFrom(result.paragraphs as string[]) }
              : { ...c, job_id: null, error: failure(job) },
        ),
      }));
    }
    const paragraph = chapter.paragraphs.find((p) => p.pending?.job_id === job.id);
    if (paragraph?.pending) {
      const { original } = paragraph.pending;
      return withScript(project, (s) => ({
        chapters: s.chapters.map((c) =>
          c.id !== chapter.id
            ? c
            : {
                ...c,
                paragraphs: c.paragraphs.map((p) => {
                  if (p.id !== paragraph.id) return p;
                  if (!ok) return { ...p, pending: null, error: failure(job) };
                  const replacement = String(result.text ?? "");
                  // The user may have edited the paragraph meanwhile: replace the fragment if
                  // it is still there, otherwise keep their text and report it.
                  if (!p.text.includes(original)) {
                    return { ...p, pending: null, error: "text changed while rewriting" };
                  }
                  return { ...p, text: p.text.replace(original, replacement), pending: null, error: null };
                }),
              },
        ),
      }));
    }
  }
  return (
    applyVoiceImportJob(project, job) ??
    applyFactsJob(project, job) ??
    applyVoiceJob(project, job) ??
    applySceneJob(project, job) ??
    applyOverlaysJob(project, job) ??
    (job.kind.startsWith("music.") ? applyMusicJob(project, job) : null) ??
    (job.kind.startsWith("sfx.") ? (applyAmbienceJob(project, job) ?? applySpotsJob(project, job)) : null) ??
    applyRenderJob(project, job) ??
    applyYoutubeJob(project, job)
  );
}

/** Applies every finished job; ids the engine no longer knows are reported as lost. */
export function applyJobs(project: Project, jobs: Record<string, Job>): Project | null {
  let current = project;
  let changed = false;
  for (const id of pendingJobIds(project)) {
    const job: Job | undefined =
      jobs[id] ??
      ({ id, status: "failed", error: "the job was lost (engine restarted or cleaned up)", result: null, params: {}, kind: "" } as unknown as Job);
    const next = applyJob(current, job);
    if (next) {
      current = next;
      changed = true;
    }
  }
  return changed ? current : null;
}
