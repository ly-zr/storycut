// Export of the assembled video (render.export job of the engine, ADR 0008). The project keeps
// the running job and the last result in publish.render, so the panel survives a restart.

import type { Job, Project } from "../engine/types";
import { oriented } from "./frame";

export type VideoPreset = "youtube_1080p" | "youtube_1440p" | "youtube_4k" | "master" | "draft_720p";
/** Only the sound, for another video editor (ADR 0098): the voice-over alone or everything. */
export type AudioPreset = "audio_voice" | "audio_mix";
export type ExportPreset = VideoPreset | AudioPreset;
export type AudioFormat = "wav" | "mp3";
export const EXPORT_PRESETS: ExportPreset[] = ["youtube_1080p", "youtube_1440p", "youtube_4k", "master", "draft_720p", "audio_voice", "audio_mix"];
export const isAudioPreset = (preset: ExportPreset): preset is AudioPreset => preset === "audio_voice" || preset === "audio_mix";
/** Frame size of each video preset (render/encode.py PRESETS). */
export const PRESET_SIZE: Record<VideoPreset, [number, number]> = {
  youtube_1080p: [1920, 1080],
  youtube_1440p: [2560, 1440],
  youtube_4k: [3840, 2160],
  master: [1920, 1080],
  draft_720p: [1280, 720],
};

/** The frame a preset renders for a project: turned to 9:16 for a Short (ADR 0087). */
export const presetSize = (preset: VideoPreset, project: Project): [number, number] => oriented(PRESET_SIZE[preset], project.settings.resolution);

/** Presets the engine can render: the master copy (ProRes, PCM) needs FFmpeg (ADR 0067). */
export const presetsFor = (masterCopy: boolean): ExportPreset[] => EXPORT_PRESETS.filter((id) => masterCopy || id !== "master");

/** Short name of the encoder for the result line. */
export function encoderLabel(encoder: string): string {
  if (encoder.startsWith("webcodecs:")) return encoder.startsWith("webcodecs:hvc1") || encoder.startsWith("webcodecs:hev1") ? "WebCodecs HEVC" : "WebCodecs";
  const names: Record<string, string> = {
    h264_nvenc: "NVENC H.264",
    hevc_nvenc: "NVENC HEVC",
    libx264: "x264",
    libx265: "x265",
    prores_ks: "ProRes 422 HQ",
    pcm_s24le: "WAV 24 bit",
    pcm_f32le: "WAV 32 bit float",
    libmp3lame: "MP3 320",
  };
  return names[encoder] ?? encoder;
}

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
  /** Voice, music and effects as WAV files (relative), when they were asked for. */
  stems?: string[];
  finished_at: number;
}

export interface RenderState {
  job_id?: string | null;
  preset?: ExportPreset;
  /** The voice, music and effects are written apart too (ADR 0067). */
  stems?: boolean;
  /** File of the audio-only presets (ADR 0098). */
  audioFormat?: AudioFormat;
  /** "Fade in and out" of the last export (ADR 0091): from and to black at the video's ends. */
  fade?: boolean;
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

/** The engine reports stages as "audio", "loudness", "joining", "stems" or "<part>/<parts>". */
export function exportStage(message: string): { key: string; part?: string } {
  if (message === "audio" || message === "loudness" || message === "joining" || message === "stems") return { key: message };
  if (/^\d+\/\d+$/.test(message)) return { key: "part", part: message };
  return { key: "starting" };
}

export const formatSize = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(1)} MB`;
