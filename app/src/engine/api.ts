import type { GraphicsManifest } from "../motion/bake";
import type {
  EngineEvent,
  HealthStatus,
  ProviderSettings,
  ProvidersState,
  Job,
  Language,
  Project,
  ProjectResponse,
  PreflightResult,
  RecentProject,
  Snapshot,
  SnapshotRequest,
  SystemInfo,
  TtsVoice,
  VoiceCatalog,
  VoiceProviderId,
  VoiceSettings,
  Waveform,
} from "./types";

/**
 * Where the engine runs:
 * - "local": the Python engine (sidecar of the desktop app, or started by hand for development);
 * - "browser": the TypeScript engine of the web version, running inside the page.
 */
export type EngineKind = "local" | "browser";

export interface EngineCapabilities {
  /** Projects live in folders on disk (desktop) rather than in browser storage (web). */
  projectFolders: boolean;
  /** Local AI models can run (needs the Python engine). */
  localModels: boolean;
  /** Voice-over (step 5): voice catalog, previews and voice.synthesize jobs. */
  voice: boolean;
  /** Word timings of the voice-over: voice.align jobs (speech recognition). */
  wordTimings: boolean;
  /** Visuals from archives and stocks: media.search / media.download jobs (step 7). */
  mediaSearch: boolean;
  /** Video export: render.export jobs (FFmpeg). */
  render: boolean;
  /** The "Master copy" export preset: ProRes 422 HQ with PCM sound (FFmpeg only, ADR 0067). */
  masterCopy?: boolean;
  /** MP3 files of the audio-only export (FFmpeg only; the web writes WAV, ADR 0098). */
  audioMp3?: boolean;
  /** Light copies of media for the preview: media.proxy jobs (ADR 0010). */
  proxies: boolean;
  /**
   * "Exact preview": a few seconds rendered by the export's own renderer (render.exact jobs),
   * to compare with the preview (ADR 0014). The web version previews and exports with the same
   * compositor, so there is nothing to compare there.
   */
  exactPreview: boolean;
  /** 2.5D parallax of a picture clip: image.parallax jobs (ADR 0053). */
  parallax?: boolean;
  /** Clouds, water or fire of a picture moving by a colour mask: image.cinemagraph jobs (ADR 0105). */
  cinemagraph?: boolean;
  /** Real-ESRGAN upscale of a small picture: image.upscale jobs (ADR 0054). */
  upscale?: boolean;
  /** DDColor colorization of a black-and-white picture: image.colorize jobs (ADR 0055). */
  colorize?: boolean;
  /** Cutting a fragment of a long video into a new asset: media.trim jobs (FFmpeg, ADR 0083). */
  trim?: boolean;
  /** Image-to-video of a picture clip by a video model: image.animate jobs (ADR 0061, experimental). */
  animate?: boolean;
  /**
   * Voice provider for projects that have not chosen one (default: "edge"). The web version
   * outside Microsoft Edge prefers Piper: Edge TTS refuses other browsers (ADR 0009).
   */
  preferredVoiceProvider?: VoiceProviderId;
  /** StoryCut's own CC0 sound pack, downloaded by category (ADR 0091): sfxpack.install jobs. */
  sfxPack?: boolean;
  /** One-click IP-Adapter install into the user's ComfyUI (ADR 0127): comfyui.ipadapter.install jobs. */
  comfyAddons?: boolean;
}

/** One category of the published sound pack (manifest.json of the sfx-pack release). */
export interface SfxPackCategory {
  id: string;
  archive: string;
  sha256: string;
  size: number;
  count: number;
  kinds: string[];
}

/** IP-Adapter in the user's ComfyUI: the node and both model files (ADR 0127). */
export interface IpAdapterStatus {
  folder: string | null;
  node: boolean;
  files: Record<string, boolean>;
  ready: boolean;
}

export interface SfxPackStatus {
  categories: { id: string; kinds: string[] }[];
  installed: Record<string, { count: number; sha256: string }>;
  manifest: { tag: string; created: string; categories: SfxPackCategory[] } | null;
  /** Why the published pack could not be read (offline, not published yet). */
  error: string | null;
}

/** A file the user picked to import: a path on disk (desktop) or a browser File (web). */
export type ImportSource = { name: string; path: string } | { name: string; file: File };

/** Live engine events (job progress) with a connection status. */
export interface EngineEvents {
  start(): void;
  stop(): void;
  on(listener: (event: EngineEvent) => void): () => void;
  onStatus(listener: (connected: boolean) => void): () => void;
}

/**
 * Everything the interface needs from an engine. Screens depend on this, never on a
 * concrete engine, so the desktop and web versions share the whole UI.
 */
export interface EngineApi {
  readonly kind: EngineKind;
  readonly capabilities: EngineCapabilities;
  events(): EngineEvents;

  health(): Promise<{ status: string; version: string }>;
  system(): Promise<SystemInfo>;
  /** The sound pack: installed and published categories (when capabilities.sfxPack). */
  sfxPackStatus?(): Promise<SfxPackStatus>;
  removeSfxPackCategory?(id: string): Promise<{ installed: SfxPackStatus["installed"] }>;
  /** IP-Adapter in ComfyUI (when capabilities.comfyAddons). */
  ipAdapterStatus?(): Promise<IpAdapterStatus>;

  /** `directory` is ignored by engines without project folders. */
  createProject(directory: string, title: string, language: Language): Promise<ProjectResponse>;
  openProject(path: string): Promise<ProjectResponse>;
  /** Saves the project; with `snapshot` the saved state also becomes a version (ADR 0017). */
  saveProject(directory: string, project: Project, snapshot?: SnapshotRequest | null): Promise<{ updated_at: number }>;
  recentProjects(): Promise<RecentProject[]>;
  forgetRecent(path: string): Promise<{ ok: boolean }>;
  /** Deletes a project: its folder goes to the Recycle Bin (desktop) or browser storage is cleared (web). */
  deleteProject(path: string): Promise<{ ok: boolean }>;
  snapshots(directory: string): Promise<Snapshot[]>;
  /** Makes the snapshot the project; the replaced state becomes a "restore" snapshot. */
  restoreSnapshot(directory: string, name: string): Promise<ProjectResponse>;
  /** The project as a snapshot holds it, for comparing with the current one. */
  snapshotProject(directory: string, name: string): Promise<Project>;
  /** Names a snapshot ("" removes the name); a named snapshot is kept when thinning. */
  labelSnapshot(directory: string, name: string, label: string): Promise<Snapshot>;
  deleteSnapshot(directory: string, name: string): Promise<{ ok: boolean }>;

  jobs(limit?: number): Promise<Job[]>;
  submitJob(kind: string, params?: Record<string, unknown>, projectId?: string): Promise<Job>;
  cancelJob(id: string): Promise<Job>;

  /** AI providers: chain order, models and whether keys are set (key values never come back). */
  providers(): Promise<ProvidersState>;
  saveProviderSettings(settings: ProviderSettings): Promise<ProvidersState>;
  /** Saves an API key in the engine's secret storage; null or "" removes it. */
  setProviderKey(providerId: string, key: string | null): Promise<ProvidersState>;
  testProvider(providerId: string): Promise<HealthStatus>;
  /** Checks the providers of a long job before it starts (script, voice-over, pictures). */
  preflight(kind: "llm" | "image" | "tts", provider?: string): Promise<PreflightResult>;

  /** Voices of a language from every voice provider (when capabilities.voice). */
  ttsVoices?(language: Language): Promise<VoiceCatalog>;
  /** The user's own gender for a voice (null clears it): cloned, multi-speaker or a correction. */
  setVoiceGender?(provider: string, voice: string, gender: "male" | "female" | null): Promise<{ ok: boolean }>;
  /** A short sample of a voice, as audio. */
  ttsPreview?(settings: Omit<VoiceSettings, "split">, text: string, language?: Language): Promise<Blob>;
  /** Sends a voice sample (a local .wav/.mp3 file) to Chatterbox for cloning (desktop only). */
  ttsCloneVoice?(path: string, name: string): Promise<TtsVoice>;
  /** A media file of the project (path relative to the project folder); `onProgress` hears the share read, 0..1. */
  readMedia?(directory: string, path: string, onProgress?: (share: number) => void): Promise<Blob>;
  /** Writes one file of the YouTube package into renders/<folder>/ (desktop, ADR 0065). */
  putPublishFile?(directory: string, folder: string, name: string, data: Blob): Promise<{ path: string; absolute_path: string }>;
  /** A small cached JPEG frame of a picture or video for the timeline (ADR 0010). */
  thumbnail?(directory: string, path: string, kind: "image" | "video", atUs: number, height: number): Promise<Blob>;
  /**
   * Series presets (ADR 0059), kept by the engine apart from projects. A preset is built and
   * applied by the interface (lib/seriesPreset.ts); the engine stores it with the project files
   * it lists (LUTs, reference pictures) and copies those files into a new project.
   */
  seriesPresets?(): Promise<Record<string, unknown>[]>;
  saveSeriesPreset?(directory: string, preset: Record<string, unknown>): Promise<Record<string, unknown>>;
  deleteSeriesPreset?(id: string): Promise<{ ok: boolean }>;
  /** Copies the preset's files into the project; returns the files the project now has. */
  copySeriesPresetFiles?(directory: string, id: string): Promise<{ files: string[] }>;
  /** Adds a .cube LUT to the project (checked by the engine); returns its path in the project. */
  addLut?(directory: string, name: string, text: string): Promise<{ path: string }>;
  /**
   * Copies the user's own pictures, videos and sounds into the project's media: submits a
   * media.import job, whose result lists each file's path, size and length (ADR 0015).
   */
  importMedia?(directory: string, files: ImportSource[], projectId?: string): Promise<Job>;
  /**
   * Graphics for the desktop render (ADR 0018): the engine keeps frames of graphics clips that
   * the interface drew. Engines that draw graphics themselves (web) do not have these.
   * Returns the keys whose frames the engine does not have.
   */
  graphicsMissing?(directory: string, keys: string[]): Promise<string[]>;
  /** One picture (PNG with alpha) of a graphics clip's frames. */
  putGraphicsFrame?(directory: string, key: string, index: number, png: Blob): Promise<void>;
  /** Completes the frames of a key: after this the render can use them. */
  commitGraphics?(directory: string, key: string, manifest: GraphicsManifest): Promise<void>;
  /** Cached peaks of an audio file for the timeline. */
  /**
   * Sounds of graphics for the desktop render (ADR 0030): the keys whose WAV files the engine
   * lacks, and one file the interface synthesized. Engines that mix in the browser (web) do not
   * have these.
   */
  soundsMissing?(directory: string, keys: string[]): Promise<string[]>;
  putSound?(directory: string, key: string, wav: Blob): Promise<void>;
  waveform?(directory: string, path: string): Promise<Waveform>;

  /** Web version: import a project.storycut.json file into browser storage. */
  importProject?(text: string): Promise<ProjectResponse>;
  /** Web version: download the project as project.storycut.json. */
  exportProject?(path: string): Promise<void>;

  /** Returns where the report went: a file path (desktop) or a downloaded file name (web). */
  diagnosticsReport(projectPath?: string, appLogDir?: string): Promise<{ path: string }>;
}
