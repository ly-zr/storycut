// Step 8: graphics suggested from the script (ADR 0031). The scenes of the storyboard are read
// by the text model in batches (overlays.suggest); its suggestions are kept in the scenes, and
// motion/autoplace.ts lays them on the graphics track at the moment their words are spoken.

import type { Job, OverlaySuggestion, Project, Scene } from "../engine/types";
import { patchScenes, scenesOf, type SceneJobRequest } from "./storyboard";
import { briefOf, narrationOf, scriptOf } from "./wizard";
import { isShortProject } from "./frame";

/** Scenes read by one overlays.suggest job (the engine takes up to 40). */
export const SUGGEST_BATCH = 30;

/** Scenes whose script was not read for graphics yet, and no job reads it now. */
export const unreadScenes = (project: Project): Scene[] => scenesOf(project).filter((s) => !s.overlays_checked && !s.overlays_job_id);

/** overlays.suggest requests for `targets`: by chapter, in batches. */
export function suggestRequests(project: Project, targets: Scene[]): SceneJobRequest[] {
  const brief = briefOf(project);
  const narration = narrationOf(project);
  const chapters = new Map(scriptOf(project).chapters.map((c) => [c.id, c.title]));
  const wanted = new Set(targets.map((s) => s.id));
  const requests: SceneJobRequest[] = [];
  let batch: Scene[] = [];
  const flush = () => {
    if (!batch.length) return;
    requests.push({
      sceneIds: batch.map((s) => s.id),
      params: {
        language: project.language,
        topic: brief.topic ?? { title: project.title },
        title: brief.concept?.title ?? project.title,
        genre: narration.genre,
        style: narration.style,
        chapter_title: chapters.get(batch[0]!.chapter_id) ?? "",
        format: isShortProject(project) ? "short" : "long",
        scenes: batch.map((s) => ({ id: s.id, text: s.text })),
      },
    });
    batch = [];
  };
  for (const scene of scenesOf(project)) {
    if (!wanted.has(scene.id)) {
      flush();
      continue;
    }
    if (batch.length && (batch[0]!.chapter_id !== scene.chapter_id || batch.length >= SUGGEST_BATCH)) flush();
    batch.push(scene);
  }
  flush();
  return requests;
}

export const markOverlaysJob = (project: Project, ids: string[], jobId: string): Project =>
  patchScenes(project, ids, (s) => ({ ...s, overlays_job_id: jobId, overlays_error: null }));

/** Forgets what was read, so the script is read again. */
export const forgetSuggestions = (project: Project): Project =>
  patchScenes(
    project,
    scenesOf(project).filter((s) => !s.overlays_job_id).map((s) => s.id),
    (s) => ({ ...s, overlays: [], overlays_checked: false, overlays_error: null }),
  );

export const overlayJobIds = (project: Project): string[] =>
  scenesOf(project)
    .map((s) => s.overlays_job_id)
    .filter((id): id is string => !!id);

interface Suggested {
  scene_id: string;
  kind: string;
  template_id: string;
  anchor: string;
  params: Record<string, string>;
}

const failure = (job: Job) => (job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"));

/** Applies a finished overlays.suggest job; null when no scene waits for it. */
export function applyOverlaysJob(project: Project, job: Job): Project | null {
  const waiting = scenesOf(project).filter((s) => s.overlays_job_id === job.id);
  if (!waiting.length) return null;
  const ok = job.status === "done" && job.result !== null;
  const found = new Map<string, OverlaySuggestion>();
  for (const r of (job.result?.overlays as Suggested[] | undefined) ?? []) {
    if (!found.has(r.scene_id)) {
      found.set(r.scene_id, { id: `ov_${r.scene_id}`, kind: r.kind, template_id: r.template_id, anchor: r.anchor, params: r.params });
    }
  }
  return patchScenes(
    project,
    waiting.map((s) => s.id),
    (scene) => {
      if (!ok) return { ...scene, overlays_job_id: null, overlays_error: failure(job) };
      const suggestion = found.get(scene.id);
      return { ...scene, overlays: suggestion ? [suggestion] : [], overlays_checked: true, overlays_job_id: null, overlays_error: null };
    },
  );
}
