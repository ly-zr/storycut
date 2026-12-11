// Importing a ready voice-over (ADR 0074): a finished voice.import job becomes the paragraphs'
// audio. With a script, each paragraph gets its part of the recording; without one, the
// recognized text becomes the script (chapters of about 700 words) and the earlier steps are
// filled from it, so the work goes on from the storyboard.

import type { AudioAsset, Job, Paragraph, ParagraphAudio, Project } from "../engine/types";
import { applyImportedScript, splitByLength } from "./scriptImport";
import { IMPORTED_VOICE } from "./voice";
import { briefOf, newId, scriptOf, withBrief, withScript } from "./wizard";

interface ImportPart {
  id: string | null;
  text: string;
  path: string;
  duration_us: number;
  words: { text: string; start_us: number; end_us: number }[];
  match: number;
}

/** What the voice.import job needs: the script's paragraphs, if the script has text. */
export function voiceImportParams(project: Project, directory: string, path: string, chapterLabel: string): Record<string, unknown> {
  const paragraphs = scriptOf(project)
    .chapters.flatMap((c) => c.paragraphs)
    .filter((p) => p.text.trim())
    .map((p) => ({ id: p.id, text: p.text.slice(0, 5000) }));
  return { directory, path, language: project.language, paragraphs, chapter_label: chapterLabel };
}

function asset(part: ImportPart, sourceName: string): AudioAsset {
  return {
    id: newId(),
    kind: "audio",
    path: part.path,
    proxy_path: null,
    width: null,
    height: null,
    duration_us: part.duration_us,
    origin: {
      type: "user",
      provider: null,
      url: null,
      author: null,
      license: "Own recording",
      attribution: null,
      prompt: sourceName,
      seed: null,
      model: null,
    },
  };
}

function audioOf(paragraph: Paragraph, part: ImportPart, assetId: string): ParagraphAudio {
  return {
    source_text: paragraph.text,
    voice_key: IMPORTED_VOICE,
    segments: [
      {
        id: newId(),
        text: paragraph.text,
        asset_id: assetId,
        duration_us: part.duration_us,
        pause_after_us: 0,
        words: part.words,
        words_match: part.match,
      },
    ],
    job_id: null,
    error: null,
  };
}

/** Applies a finished voice.import job; null when the job is not this project's import. */
export function applyVoiceImportJob(project: Project, job: Job): Project | null {
  const brief = briefOf(project);
  if (brief.jobs?.voice_import !== job.id) return null;
  const cleared = withBrief(project, (b) => {
    const jobs = { ...b.jobs };
    delete jobs.voice_import;
    const errors = { ...b.errors };
    if (job.status === "done") delete errors.voice_import;
    else errors.voice_import = job.status === "cancelled" ? "cancelled" : (job.error ?? "failed");
    return { ...b, jobs, errors };
  });
  if (job.status !== "done" || !job.result) return cleared;
  const parts = (job.result.parts as ImportPart[] | undefined) ?? [];
  const source = String(job.params.path ?? "").split("/").pop() ?? "";
  const assets: Record<string, unknown> = { ...cleared.assets };
  const byId = new Map(parts.filter((p) => p.id).map((p) => [p.id!, p]));

  let next = cleared;
  if (!byId.size) {
    // No script: the recognized text becomes it.
    const label = String(job.params.chapter_label ?? "Chapter {n}");
    const groups = splitByLength(parts.map((p) => p.text));
    let index = 0;
    const imported = {
      title: "",
      byHeadings: false,
      chapters: groups.map((texts, i) => ({ title: label.replace("{n}", String(i + 1)), paragraphs: texts })),
    };
    next = applyImportedScript(next, imported, next.title || source);
    const ordered = parts.slice();
    next = withScript(next, (s) => ({
      chapters: s.chapters.map((c) => ({
        ...c,
        paragraphs: c.paragraphs.map((p) => {
          const part = ordered[index++]!;
          const a = asset(part, source);
          assets[a.id] = a;
          return { ...p, audio: audioOf(p, part, a.id) };
        }),
      })),
    }));
  } else {
    next = withScript(next, (s) => ({
      chapters: s.chapters.map((c) => ({
        ...c,
        paragraphs: c.paragraphs.map((p) => {
          const part = byId.get(p.id);
          if (!part) return p;
          const a = asset(part, source);
          assets[a.id] = a;
          return { ...p, audio: audioOf(p, part, a.id) };
        }),
      })),
    }));
  }
  return { ...next, assets };
}
