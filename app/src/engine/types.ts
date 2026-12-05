// Mirrors engine/storycut_engine/project/schema.py and the API models.

export type Language = "en" | "ru" | "es" | "de";
export const LANGUAGES: Language[] = ["en", "ru", "es", "de"];

export type TrackKind =
  | "graphics"
  | "overlay_video"
  | "main_video"
  | "voice"
  | "music"
  | "sfx"
  | "subtitles";

export interface Transform {
  scale: number;
  x: number;
  y: number;
  rotation: number;
  crop: [number, number, number, number];
}

export interface Clip {
  id: string;
  asset_id: string | null;
  template_id: string | null;
  start_us: number;
  in_us: number;
  out_us: number;
  speed: number;
  transform: Transform;
  motion: Record<string, unknown> | null;
  opacity: number;
  fade_in_us: number;
  fade_out_us: number;
  filters: { type: string; params: Record<string, unknown> }[];
  transition_in: { type: string; duration_us: number } | null;
  audio: { volume_db: number; fade_in_us: number; fade_out_us: number; ducking: boolean } | null;
  params: Record<string, unknown>;
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
  volume_db: number;
  clips: Clip[];
}

export interface Marker {
  id: string;
  at_us: number;
  label: string;
  kind: "chapter" | "note";
}

export interface Timeline {
  duration_us: number;
  tracks: Track[];
  markers: Marker[];
}

export interface Project {
  schema_version: 1;
  id: string;
  title: string;
  language: Language;
  created_at: number;
  updated_at: number;
  settings: { resolution: [number, number]; fps: number; sample_rate: number };
  brief: Record<string, unknown>;
  style_bible: Record<string, unknown>;
  script: Record<string, unknown>;
  facts: Record<string, unknown>[];
  pronunciation: Record<string, Record<string, string>>;
  voices: Record<string, Record<string, unknown>>;
  scenes: Record<string, unknown>[];
  assets: Record<string, unknown>;
  timeline: Timeline;
  variants: Record<string, Record<string, unknown>>;
  publish: Record<string, unknown>;
}

export interface ProjectResponse {
  directory: string;
  project: Project;
}

export interface RecentProject {
  path: string;
  title: string;
  opened_at: number;
  exists: boolean;
}

export interface Snapshot {
  name: string;
  saved_at: number;
  size: number;
}

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface Job {
  id: string;
  kind: string;
  pool: "gpu" | "cpu";
  project_id: string | null;
  params: Record<string, unknown>;
  status: JobStatus;
  progress: number;
  message: string;
  depends_on: string[];
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface GpuInfo {
  vendor: string;
  name: string;
  vram_total_mb: number;
  vram_used_mb: number;
  driver: string;
}

export interface SystemInfo {
  engine_version: string;
  os: string;
  machine: string;
  python: string;
  cpu: string;
  cpu_cores: number | null;
  cpu_threads: number | null;
  ram_total_mb: number;
  ram_available_mb: number;
  gpus: GpuInfo[];
  vram_budget_mb: number;
  ffmpeg: { found: boolean; path?: string; version?: string; nvenc_encoders?: string[] };
  models: { vram_budget_mb: number; vram_used_mb: number; loaded: { id: string }[] };
  data_dir: string;
  /** Only from the browser engine (web version). */
  browser?: BrowserInfo;
}

export interface BrowserInfo {
  user_agent: string;
  /** WebGPU adapter description, or null when WebGPU is unavailable. */
  webgpu: string | null;
  storage_usage_mb: number | null;
  storage_quota_mb: number | null;
  /** Whether the browser promised not to evict the project storage. */
  storage_persisted: boolean | null;
}

export type EngineEvent =
  | { type: "hello"; data: { version: string } }
  | { type: "job.updated"; data: Job };
