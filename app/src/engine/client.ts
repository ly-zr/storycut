import type { GraphicsManifest } from "../motion/bake";
import type { EngineApi, EngineCapabilities, EngineEvents, ImportSource, IpAdapterStatus, SfxPackStatus } from "./api";
import { EventStream } from "./events";
import type {
  HealthStatus,
  Job,
  ProviderSettings,
  ProvidersState,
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
  VoiceSettings,
  Waveform,
} from "./types";
import { decodePeaks } from "../lib/peaks";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type FetchFn = typeof fetch;

/** Typed client for the local (Python) engine HTTP API. */
export class EngineClient implements EngineApi {
  readonly kind = "local";
  readonly capabilities: EngineCapabilities = { projectFolders: true, localModels: true, voice: true, wordTimings: true, mediaSearch: true, render: true, masterCopy: true, audioMp3: true, proxies: true, exactPreview: true, parallax: true, cinemagraph: true, upscale: true, colorize: true, animate: true, trim: true, sfxPack: true, comfyAddons: true };

  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchFn: FetchFn = (...args) => fetch(...args),
  ) {}

  events(): EngineEvents {
    return new EventStream(this.wsUrl);
  }

  get wsUrl(): string {
    const url = new URL("/api/ws", this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", this.token);
    return url.toString();
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.send(method, path, body);
    return (await response.json()) as T;
  }

  async requestBlob(method: string, path: string, body?: unknown): Promise<Blob> {
    return (await this.send(method, path, body)).blob();
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    const raw = body instanceof Blob;
    const response = await this.fetchFn(new URL(path, this.baseUrl).toString(), {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "Content-Type": raw ? body.type || "application/octet-stream" : "application/json" }),
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    if (!response.ok) {
      let detail = response.statusText;
      try {
        const data = (await response.json()) as { detail?: unknown };
        if (typeof data.detail === "string") detail = data.detail;
        else if (data.detail !== undefined) detail = JSON.stringify(data.detail);
      } catch {
        // keep statusText
      }
      throw new ApiError(response.status, detail);
    }
    return response;
  }

  health() {
    return this.request<{ status: string; version: string }>("GET", "/api/health");
  }
  system() {
    return this.request<SystemInfo>("GET", "/api/system");
  }
  sfxPackStatus() {
    return this.request<SfxPackStatus>("GET", "/api/sfxpack");
  }
  ipAdapterStatus() {
    return this.request<IpAdapterStatus>("GET", "/api/comfyui/ipadapter");
  }
  removeSfxPackCategory(id: string) {
    return this.request<{ installed: SfxPackStatus["installed"] }>("DELETE", `/api/sfxpack/${encodeURIComponent(id)}`);
  }

  // projects
  createProject(directory: string, title: string, language: Language) {
    return this.request<ProjectResponse>("POST", "/api/projects/create", {
      directory,
      title,
      language,
    });
  }
  openProject(path: string) {
    return this.request<ProjectResponse>("POST", "/api/projects/open", { path });
  }
  saveProject(directory: string, project: Project, snapshot: SnapshotRequest | null = null) {
    return this.request<{ updated_at: number }>("PUT", "/api/projects/save", {
      directory,
      project,
      snapshot,
    });
  }
  recentProjects() {
    return this.request<RecentProject[]>("GET", "/api/projects/recent");
  }
  deleteProject(path: string) {
    return this.request<{ ok: boolean }>("POST", "/api/projects/delete", { path });
  }

  forgetRecent(path: string) {
    return this.request<{ ok: boolean }>("POST", "/api/projects/recent/forget", { path });
  }
  snapshots(directory: string) {
    return this.request<Snapshot[]>(
      "GET",
      `/api/projects/snapshots?directory=${encodeURIComponent(directory)}`,
    );
  }
  restoreSnapshot(directory: string, name: string) {
    return this.request<ProjectResponse>("POST", "/api/projects/snapshots/restore", {
      directory,
      name,
    });
  }
  snapshotProject(directory: string, name: string) {
    const query = `directory=${encodeURIComponent(directory)}&name=${encodeURIComponent(name)}`;
    return this.request<Project>("GET", `/api/projects/snapshots/project?${query}`);
  }
  labelSnapshot(directory: string, name: string, label: string) {
    return this.request<Snapshot>("POST", "/api/projects/snapshots/label", { directory, name, label });
  }
  deleteSnapshot(directory: string, name: string) {
    return this.request<{ ok: boolean }>("POST", "/api/projects/snapshots/delete", { directory, name });
  }

  // jobs
  jobs(limit = 200) {
    return this.request<Job[]>("GET", `/api/jobs?limit=${limit}`);
  }
  submitJob(kind: string, params: Record<string, unknown> = {}, projectId?: string) {
    return this.request<Job>("POST", "/api/jobs", { kind, params, project_id: projectId });
  }
  /**
   * The desktop engine copies the files itself: it gets their paths. Pictures without a path
   * (pasted from the clipboard or dropped from a browser, ADR 0045) are sent as bytes first.
   */
  async importMedia(directory: string, files: ImportSource[], projectId?: string) {
    const paths: string[] = [];
    for (const f of files) {
      if ("path" in f) paths.push(f.path);
      else {
        const query = new URLSearchParams({ directory, name: f.name });
        paths.push((await this.request<{ path: string }>("PUT", `/api/projects/media/file?${query.toString()}`, f.file)).path);
      }
    }
    if (!paths.length) return Promise.reject(new Error("no files on disk to import"));
    return this.submitJob("media.import", { directory, files: paths }, projectId);
  }
  cancelJob(id: string) {
    return this.request<Job>("POST", `/api/jobs/${encodeURIComponent(id)}/cancel`);
  }

  // providers
  providers() {
    return this.request<ProvidersState>("GET", "/api/providers");
  }
  saveProviderSettings(settings: ProviderSettings) {
    return this.request<ProvidersState>("PUT", "/api/providers/settings", settings);
  }
  setProviderKey(providerId: string, key: string | null) {
    return this.request<ProvidersState>(
      "PUT",
      `/api/providers/${encodeURIComponent(providerId)}/key`,
      { key },
    );
  }
  preflight(kind: "llm" | "image" | "tts", provider?: string) {
    return this.request<PreflightResult>("POST", "/api/providers/preflight", { kind, provider });
  }

  testProvider(providerId: string) {
    return this.request<HealthStatus>(
      "POST",
      `/api/providers/${encodeURIComponent(providerId)}/test`,
    );
  }

  // voice-over
  setVoiceGender(provider: string, voice: string, gender: "male" | "female" | null) {
    return this.request<{ ok: boolean }>("PUT", "/api/tts/voices/gender", { provider, voice, gender });
  }

  ttsVoices(language: Language) {
    return this.request<VoiceCatalog>("GET", `/api/tts/voices?language=${language}`);
  }
  ttsPreview(settings: Omit<VoiceSettings, "split">, text: string, language?: Language) {
    return this.requestBlob("POST", "/api/tts/preview", {
      provider: settings.provider,
      voice: settings.voice,
      speed: settings.speed,
      text,
      language: language ?? null,
      exaggeration: settings.exaggeration ?? null,
      cfg_weight: settings.cfg_weight ?? null,
    });
  }
  ttsCloneVoice(path: string, name: string) {
    return this.request<TtsVoice>("POST", "/api/tts/chatterbox/clone", { path, name });
  }
  async readMedia(directory: string, path: string, onProgress?: (share: number) => void) {
    const query = new URLSearchParams({ directory, path });
    const response = await this.send("GET", `/api/projects/media?${query.toString()}`);
    const total = Number(response.headers.get("Content-Length") ?? 0);
    if (!onProgress || !total || !response.body) return response.blob();
    // Large files (videos) are read in parts so the editor can show how far along they are.
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let read = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      read += value.byteLength;
      onProgress(Math.min(1, read / total));
    }
    return new Blob(parts as BlobPart[], { type: response.headers.get("Content-Type") ?? "" });
  }
  thumbnail(directory: string, path: string, kind: "image" | "video", atUs: number, height: number) {
    const query = new URLSearchParams({ directory, path, kind, at_us: String(Math.round(atUs)), height: String(height) });
    return this.requestBlob("GET", `/api/projects/thumbnail?${query.toString()}`);
  }
  seriesPresets() {
    return this.request<Record<string, unknown>[]>("GET", "/api/presets");
  }
  saveSeriesPreset(directory: string, preset: Record<string, unknown>) {
    return this.request<Record<string, unknown>>("POST", "/api/presets", { directory, preset });
  }
  deleteSeriesPreset(id: string) {
    return this.request<{ ok: boolean }>("DELETE", `/api/presets/${encodeURIComponent(id)}`);
  }
  copySeriesPresetFiles(directory: string, id: string) {
    return this.request<{ files: string[] }>("POST", `/api/presets/${encodeURIComponent(id)}/files`, { directory });
  }
  async putPublishFile(directory: string, folder: string, name: string, data: Blob) {
    const query = new URLSearchParams({ directory, folder, name });
    const answer = await this.send("PUT", `/api/projects/publish/file?${query.toString()}`, data);
    return (await answer.json()) as { path: string; absolute_path: string };
  }
  addLut(directory: string, name: string, text: string) {
    return this.request<{ path: string }>("POST", "/api/projects/lut", { directory, name, text });
  }
  async graphicsMissing(directory: string, keys: string[]): Promise<string[]> {
    const body = await this.request<{ missing: string[] }>("POST", "/api/projects/graphics/missing", { directory, keys });
    return body.missing;
  }
  async putGraphicsFrame(directory: string, key: string, index: number, png: Blob): Promise<void> {
    const query = new URLSearchParams({ directory, key, index: String(index) });
    await this.send("PUT", `/api/projects/graphics/frame?${query.toString()}`, png);
  }
  async commitGraphics(directory: string, key: string, manifest: GraphicsManifest): Promise<void> {
    await this.send("POST", "/api/projects/graphics/commit", { directory, key, manifest });
  }
  async soundsMissing(directory: string, keys: string[]): Promise<string[]> {
    const body = await this.request<{ missing: string[] }>("POST", "/api/projects/sounds/missing", { directory, keys });
    return body.missing;
  }
  async putSound(directory: string, key: string, wav: Blob): Promise<void> {
    const query = new URLSearchParams({ directory, key });
    await this.send("PUT", `/api/projects/sounds/file?${query.toString()}`, wav);
  }
  async waveform(directory: string, path: string): Promise<Waveform> {
    const query = new URLSearchParams({ directory, path });
    const body = await this.request<{ rate: number; peaks: string }>("GET", `/api/projects/waveform?${query.toString()}`);
    return { rate: body.rate, peaks: decodePeaks(body.peaks) };
  }

  // diagnostics
  diagnosticsReport(projectPath?: string, appLogDir?: string) {
    return this.request<{ path: string }>("POST", "/api/diagnostics/report", {
      project_path: projectPath ?? null,
      app_log_dir: appLogDir ?? null,
    });
  }
}
