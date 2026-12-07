// Export of the assembled video (render.export job of the engine, ADR 0008). The project keeps
// the running job and the last result in publish.render, so the panel survives a restart.

import type { Job, Project } from "../engine/types";

export type ExportPreset = "youtube_1080p" | "draft_720p";
export const EXPORT_PRESETS: ExportPreset[] = ["youtube_1080p", "draft_720p"];
/** Frame size of each preset (render/encode.py PRESETS). */
export const PRESET_SIZE: Record<ExportPreset, [number, number]> = { youtube_1080p: [1920, 1080], draft_720p: [1280, 720] };

export interface RenderResult {
  /** Relative to the project folder. */
  path: string;
  absolute_path: string;
  preset: ExportPreset;
  encoder: string;
  /** Why NVENC was not used (old driver, no NVIDIA GPU...), when it was not. */
  encoder_note?: string | null;
  duration_us: number;
  size_bytes: number;
  parts: number;
  reused_parts: number;
  seconds: number;
  /** The subtitles as SRT next to the video (relative), when the timeline has subtitles. */
  subtitles_path?: string | null;
  finished_at: number;
}

export interface RenderState {
  job_id?: string | null;
  preset?: ExportPreset;
  last?: RenderResult | null;
  error?: string | null;
}

export const renderOf = (project: Project): RenderState => (project.publish?.render as RenderState | undefined) ?? {};

export const withRender = (project: Project, change: (state: RenderState) => RenderState): Project => ({
  ...project,
  publish: { ...project.publish, render: change(renderOf(project)) },
});

export const renderJobIds = (project: Project): string[] => {
  const id = renderOf(project).job_id;
  return id ? [id] : [];
};

/** Records a finished export job in the project; null when the job is not this project's export. */
export function applyRenderJob(project: Project, job: Job, now = Date.now()): Project | null {
  if (renderOf(project).job_id !== job.id) return null;
  if (job.status === "queued" || job.status === "running") return null;
  if (job.status === "done" && job.result) {
    const last = { ...(job.result as unknown as RenderResult), finished_at: now / 1000 };
    return withRender(project, (r) => ({ ...r, job_id: null, error: null, last }));
  }
  const error = job.status === "cancelled" ? "cancelled" : (job.error ?? "failed");
  return withRender(project, (r) => ({ ...r, job_id: null, error }));
}

/** The engine reports stages as "audio", "loudness", "joining" or "<part>/<parts>". */
export function exportStage(message: string): { key: string; part?: string } {
  if (message === "audio" || message === "loudness" || message === "joining") return { key: message };
  if (/^\d+\/\d+$/.test(message)) return { key: "part", part: message };
  return { key: "starting" };
}

export const formatSize = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;
