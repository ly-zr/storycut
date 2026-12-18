// The engine of the web version: runs inside the page, written in TypeScript.
// Projects, version snapshots and the job queue live in IndexedDB. Local AI models are not
// available here; the web version uses online providers (see docs/decisions/0002-web-version.md).

import { applyGenders } from "./providers/voiceGenders";
import { LIMITS } from "./providers/limits";
import type { EngineApi, EngineCapabilities, EngineEvents, ImportSource } from "../engine/api";
import type {
  BrowserInfo,
  EngineEvent,
  HealthStatus,
  Job,
  Language,
  Project,
  ProjectResponse,
  ProviderSettings,
  ProvidersState,
  PreflightResult,
  RecentProject,
  Snapshot,
  SnapshotKind,
  SnapshotRequest,
  SystemInfo,
  VoiceCatalog,
  VoiceProviderId,
  VoiceSettings,
  Waveform,
} from "../engine/types";
import { BrowserJobQueue, debugCountdown } from "./jobQueue";
import { bordersHandlers } from "./pipeline/borders";
import { factsHandlers } from "./pipeline/facts";
import { stressHandlers } from "./pipeline/stress";
import { ImportStaging, libraryHandlers } from "./pipeline/library";
import { mediaHandlers, mediaKey, SearchCache, type MediaSourceList } from "./pipeline/media";
import { musicHandlers } from "./pipeline/music";
import { sfxHandlers } from "./pipeline/sfx";
import { overlaysHandlers } from "./pipeline/overlays";
import { storyboardHandlers } from "./pipeline/storyboard";
import { alignHandler, voiceHandlers } from "./pipeline/voice";
import { voiceImportHandler } from "./pipeline/voiceImport";
import { exportHandler, readRender, removeRenders, RENDERS_DIR } from "./render/export";
import { pagePictureOps, proxyHandler, thumbnail, waveform, type PictureOps } from "./render/previewMedia";
import { writingHandlers } from "./pipeline/writing";
import { publishHandlers } from "./pipeline/publish";
import { shortsHandlers } from "./pipeline/shorts";
import { translateHandlers } from "./pipeline/translate";
import {
  buildLlmProviders,
  defaultProviderSettings,
  CUSTOM_ID,
  customLlm,
  keyIdOf,
  LlmChain,
  llmOptions,
  normalizeSettings,
  probe as probeLlm,
  LAST_QUOTA,
  openrouterCredits,
  ProviderError,
  validCustomLlm,
} from "./providers/llm";
import { buildMediaProviders, type MediaProvider } from "./providers/media";
import { buildImageProviders, type ImageOptions, type ImageProvider } from "./providers/image";
import { imageHandlers, type ImageGeneratorList } from "./pipeline/images";
import { ClipRanker, type Ranker, type RankerList } from "./providers/ranking";
import { buildTtsProviders, isEdgeBrowser, TTS_LANGUAGES, TTS_SETTINGS, type SocketFactory, type TtsProvider } from "./providers/tts";
import { newProject, nowSeconds, parseProject, redactProject } from "./project";
import type { KeyValueStore } from "./storage";
import { LUT_DIR, lutFileName, parseCube } from "../lib/filters";
import { fingerprintText, snapshotsToDelete, summarize } from "../lib/versions";

export const BROWSER_ENGINE_VERSION = "0.1.0-web";
/** Project "paths" in the web version: there are no folders, only ids in browser storage. */
export const BROWSER_PATH_PREFIX = "browser:";
const MAX_RECENT = 20;

export const browserPath = (projectId: string): string => BROWSER_PATH_PREFIX + projectId;

function projectIdOf(path: string): string {
  const id = path.startsWith(BROWSER_PATH_PREFIX) ? path.slice(BROWSER_PATH_PREFIX.length) : path;
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`not a project in browser storage: ${path}`);
  return id;
}

interface RecentEntry {
  path: string;
  title: string;
  opened_at: number;
}

interface StoredSnapshot {
  saved_at: number;
  project: Project;
  /** Missing in snapshots made before ADR 0017 (they were all saved by the user). */
  kind?: SnapshotKind;
  reason?: string | null;
  label?: string;
  /** SHA-256 of the canonical project text, to skip a snapshot identical to the last one. */
  hash?: string;
}

/** Hooks into the page environment; replaced in tests. */
export interface BrowserEnvironment {
  /** Network access for online providers. */
  fetch: typeof fetch;
  /** Offers a file to the user for download. */
  download(fileName: string, content: string, mime: string): void;
  browserInfo(): Promise<BrowserInfo>;
  /** Opens a WebSocket (Edge TTS); the page's own WebSocket when not given. */
  socket?: SocketFactory;
  /** Picture and audio decoding for thumbnails, waveforms and proxies; the page's own when not given. */
  pictures?: PictureOps;
  /** The picture ranker (CLIP, ADR 0050); the WebAssembly model when not given. */
  ranker?: Ranker;
}

class LocalEvents implements EngineEvents {
  private listeners = new Set<(event: EngineEvent) => void>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private active = false;

  emit(event: EngineEvent): void {
    if (this.active) this.listeners.forEach((l) => l(event));
  }
  start(): void {
    this.active = true;
    this.statusListeners.forEach((l) => l(true));
    this.emit({ type: "hello", data: { version: BROWSER_ENGINE_VERSION } });
  }
  stop(): void {
    this.active = false;
  }
  on(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatus(listener: (connected: boolean) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }
}

export class BrowserEngine implements EngineApi {
  readonly kind = "browser";
  readonly capabilities: EngineCapabilities = {
    projectFolders: false,
    localModels: false,
    // Edge TTS over a WebSocket and Piper in WebAssembly (ADR 0009).
    voice: true,
    // Groq Whisper with the Groq key.
    wordTimings: true,
    // Wikimedia Commons, Pexels and Pixabay answer cross-origin requests.
    mediaSearch: true,
    // WebCodecs with the preview's compositor (ADR 0009); Chromium browsers have it.
    render: typeof VideoEncoder !== "undefined" && typeof AudioEncoder !== "undefined",
    preferredVoiceProvider: isEdgeBrowser() ? "edge" : "piper",
    // Picture proxies, made in the page (ADR 0010).
    proxies: true,
    // The export draws with the preview's compositor: nothing to compare (ADR 0014).
    exactPreview: false,
  };
  private readonly streams = new Set<LocalEvents>();
  private readonly queue: BrowserJobQueue;
  private readonly llm: LlmChain;
  private readonly media: Map<string, MediaProvider>;
  private readonly images: Map<string, ImageProvider>;
  private readonly rankers: Map<string, Ranker>;
  private readonly tts: Map<VoiceProviderId, TtsProvider>;
  private providerSettings: ProviderSettings = defaultProviderSettings();
  /** API keys, loaded from the "settings" collection at start (see ADR 0003). */
  private readonly keys = new Map<string, string>();
  private readonly cache: SearchCache;
  private readonly pictures: PictureOps;
  private readonly staging = new ImportStaging();

  private constructor(
    private readonly store: KeyValueStore,
    private readonly env: BrowserEnvironment,
  ) {
    this.pictures = env.pictures ?? pagePictureOps;
    this.queue = new BrowserJobQueue(store, (job) => this.broadcast({ type: "job.updated", data: job }));
    this.queue.register("debug.countdown", debugCountdown, "cpu");
    this.queue.register("debug.gpu_countdown", debugCountdown, "gpu");
    this.llm = new LlmChain(
      buildLlmProviders((...args) => env.fetch(...args)),
      () => this.providerSettings,
      (id) => this.keys.get(id) ?? null,
    );
    this.media = buildMediaProviders((...args) => env.fetch(...args));
    this.images = buildImageProviders((...args) => env.fetch(...args));
    this.rankers = new Map<string, Ranker>([["clip", env.ranker ?? new ClipRanker(store, (...args) => env.fetch(...args))]]);
    const rankers: RankerList = { active: () => this.activeRanker() };
    const sources: MediaSourceList = { usable: () => this.usableMedia() };
    this.cache = new SearchCache(store);
    this.tts = buildTtsProviders(
      (...args) => env.fetch(...args),
      env.socket ?? ((url) => new WebSocket(url)),
      () => this.keys.get("gemini") ?? null,
      (id) => {
        const entry = (this.providerSettings.tts ?? []).find((e) => e.id === id);
        return entry?.enabled ? { base_url: entry.base_url } : null;
      },
      () => ((this.providerSettings.tts ?? []).find((e) => e.id === "google_tts")?.enabled ? (this.keys.get("google_tts") ?? null) : null),
    );
    const handlers = {
      ...writingHandlers(this.llm),
      ...factsHandlers(this.llm, (...args) => env.fetch(...args)),
      ...translateHandlers(this.llm),
      ...publishHandlers(this.llm),
      ...shortsHandlers(this.llm),
      ...storyboardHandlers(this.llm),
      ...overlaysHandlers(this.llm),
      ...mediaHandlers(sources, this.cache, store, (...args) => env.fetch(...args), projectIdOf, rankers),
      ...musicHandlers(this.llm, sources, this.cache, store, (...args) => env.fetch(...args), projectIdOf),
      ...sfxHandlers(this.llm, sources, this.cache, store, (...args) => env.fetch(...args), projectIdOf),
      ...voiceHandlers(this.tts, store, projectIdOf),
      ...libraryHandlers(store, this.pictures, this.staging, projectIdOf),
      ...bordersHandlers(store, (...args) => env.fetch(...args), projectIdOf),
      ...stressHandlers(store, (...args) => env.fetch(...args)),
    };
    for (const [kind, handler] of Object.entries(handlers)) {
      this.queue.register(kind, handler, "cpu");
    }
    // Same pool as the desktop engine, where Whisper may sit on the GPU.
    this.queue.register(
      "voice.align",
      alignHandler(store, (...args) => env.fetch(...args), () => this.keys.get("groq") ?? null, projectIdOf),
      "gpu",
    );
    this.queue.register(
      "voice.import",
      voiceImportHandler(store, (...args) => env.fetch(...args), () => this.keys.get("groq") ?? null, projectIdOf),
      "gpu",
    );
    // Heavy work: one export at a time, like the GPU pool.
    this.queue.register("render.export", exportHandler(store, (id) => this.readProject(id), projectIdOf), "gpu");
    this.queue.register("media.proxy", proxyHandler(store, this.pictures, projectIdOf), "cpu");
    // Same pool as the desktop engine, where the generator holds the GPU.
    const generators: ImageGeneratorList = {
      active: () => this.activeImageGenerator(),
      pick: (providerId, model) => this.pickImageGenerator(providerId, model),
      chain: () =>
        (this.providerSettings.image ?? []).flatMap((entry): [ImageProvider, ImageOptions][] => {
          const provider = this.images.get(entry.id);
          return provider && entry.enabled ? [[provider, this.imageOptions(entry.id)]] : [];
        }),
    };
    this.queue.register("image.generate", imageHandlers(generators, store, projectIdOf)["image.generate"]!, "gpu");
  }

  static async create(store: KeyValueStore, env: BrowserEnvironment): Promise<BrowserEngine> {
    const engine = new BrowserEngine(store, env);
    await engine.loadSettings();
    await engine.queue.init();
    void engine.cache.prune().catch(() => undefined);
    return engine;
  }

  private async loadSettings(): Promise<void> {
    const saved = await this.store.get<ProviderSettings>("settings", "providers");
    this.providerSettings = this.normalize(saved ?? defaultProviderSettings());
    for (const [key, value] of await this.store.entries<string>("settings", "key:")) {
      this.keys.set(key.slice(4), value);
    }
  }

  private normalize(settings: ProviderSettings): ProviderSettings {
    // The user's own text services (ADR 0082) join the chain's providers first.
    const custom = new Map((settings.custom_llm ?? []).map(validCustomLlm).filter((c) => c !== null).map((c) => [c.id, c]));
    for (const id of [...this.llm.providers.keys()]) {
      if (CUSTOM_ID.test(id) && !custom.has(id)) {
        this.llm.providers.delete(id);
        this.keys.delete(id);
        void this.store.delete("settings", `key:${id}`);
      }
    }
    for (const [id, service] of custom) this.llm.providers.set(id, customLlm((...args) => this.env.fetch(...args), service));
    return normalizeSettings(
      settings,
      [...this.llm.providers.keys()],
      [...this.media.keys()],
      [...this.images.keys()],
      [...this.rankers.keys()],
      TTS_SETTINGS,
    );
  }

  /** Enabled media sources that can work, in the user's order; and why the others are skipped. */
  private usableMedia(): ReturnType<MediaSourceList["usable"]> {
    const sources: [MediaProvider, string | null][] = [];
    const skipped: Record<string, string> = {};
    for (const entry of this.providerSettings.media ?? []) {
      const provider = this.media.get(entry.id);
      if (!provider || !entry.enabled) continue;
      const key = this.keys.get(entry.id) ?? null;
      if (provider.info.needs_key && !key) {
        skipped[entry.id] = "no_key";
        continue;
      }
      sources.push([provider, key]);
    }
    return { sources, skipped };
  }

  private broadcast(event: EngineEvent): void {
    this.streams.forEach((s) => s.emit(event));
  }

  events(): EngineEvents {
    const stream = new LocalEvents();
    this.streams.add(stream);
    return stream;
  }

  async health() {
    return { status: "ok", version: BROWSER_ENGINE_VERSION };
  }

  async system(): Promise<SystemInfo> {
    const browser = await this.env.browserInfo();
    const nav = typeof navigator === "undefined" ? undefined : navigator;
    const memoryGb = (nav as { deviceMemory?: number } | undefined)?.deviceMemory;
    return {
      engine_version: BROWSER_ENGINE_VERSION,
      os: nav?.platform || "unknown",
      machine: "",
      python: "",
      cpu: "",
      cpu_cores: null,
      cpu_threads: nav?.hardwareConcurrency ?? null,
      // deviceMemory is a rough lower bound (Chromium only); free memory is not exposed.
      ram_total_mb: memoryGb ? memoryGb * 1024 : 0,
      ram_available_mb: 0,
      gpus: [],
      vram_budget_mb: 0,
      ffmpeg: { found: false },
      models: { vram_budget_mb: 0, vram_used_mb: 0, loaded: [] },
      data_dir: "IndexedDB",
      browser,
    };
  }

  // -- projects ---------------------------------------------------------------------------
  private async writeProject(project: Project): Promise<void> {
    await this.store.put("projects", project.id, project);
  }

  private async readProject(id: string): Promise<Project> {
    const raw = await this.store.get<unknown>("projects", id);
    if (raw === undefined) throw new Error("project not found in browser storage");
    return parseProject(raw);
  }

  private async touchRecent(project: Project): Promise<void> {
    await this.store.put<RecentEntry>("recent", project.id, {
      path: browserPath(project.id),
      title: project.title,
      opened_at: nowSeconds(),
    });
    const all = (await this.store.entries<RecentEntry>("recent")).sort(
      ([, a], [, b]) => b.opened_at - a.opened_at,
    );
    for (const [key] of all.slice(MAX_RECENT)) await this.store.delete("recent", key);
  }

  async createProject(_directory: string, title: string, language: Language): Promise<ProjectResponse> {
    const project = newProject(title, language);
    await this.writeProject(project);
    await this.touchRecent(project);
    return { directory: browserPath(project.id), project };
  }

  async openProject(path: string): Promise<ProjectResponse> {
    const project = await this.readProject(projectIdOf(path));
    await this.touchRecent(project);
    return { directory: browserPath(project.id), project };
  }

  /**
   * Imports a project file (project.storycut.json exported from the web or desktop version).
   * A project with the same id that already exists is kept as a snapshot before overwriting.
   */
  async importProject(text: string): Promise<ProjectResponse> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error("the file is not valid JSON");
    }
    const project = parseProject(raw);
    if ((await this.store.get("projects", project.id)) !== undefined) {
      await this.snapshot(project.id, { kind: "import" });
    }
    await this.writeProject(project);
    await this.touchRecent(project);
    return { directory: browserPath(project.id), project };
  }

  /** Downloads the project as project.storycut.json, readable by both versions. */
  async exportProject(path: string): Promise<void> {
    const project = await this.readProject(projectIdOf(path));
    this.env.download("project.storycut.json", JSON.stringify(project, null, 2), "application/json");
  }

  async saveProject(directory: string, project: Project, snapshot: SnapshotRequest | null = null) {
    const id = projectIdOf(directory);
    if (project.id !== id) throw new Error("project id does not match its location");
    const saved = { ...project, updated_at: nowSeconds() };
    await this.writeProject(parseProject(saved));
    if (snapshot) await this.snapshot(id, snapshot);
    return { updated_at: saved.updated_at };
  }

  async recentProjects(): Promise<RecentProject[]> {
    const entries = await this.store.entries<RecentEntry>("recent");
    const result: RecentProject[] = [];
    for (const [key, entry] of entries) {
      const exists = (await this.store.get("projects", key)) !== undefined;
      result.push({ ...entry, exists });
    }
    return result.sort((a, b) => b.opened_at - a.opened_at);
  }

  deleteProject(path: string) {
    return this.forgetRecent(path);
  }

  /** In the web version "forget" deletes the project: browser storage is its only copy. */
  async forgetRecent(path: string) {
    const id = projectIdOf(path);
    await this.store.delete("recent", id);
    await this.store.delete("projects", id);
    for (const [key] of await this.store.entries("snapshots", `${id}/`)) {
      await this.store.delete("snapshots", key);
    }
    for (const key of await this.store.keys("media", `${id}/`)) await this.store.delete("media", key);
    await removeRenders(id);
    return { ok: true };
  }

  /** A media file of the project, from browser storage. */
  async readMedia(directory: string, path: string): Promise<Blob> {
    const id = projectIdOf(directory);
    if (!path || path.split("/").some((part) => part === ".." || part === "")) throw new Error(`bad media path: ${path}`);
    // Finished videos live in the site's private file storage (OPFS), not in IndexedDB.
    if (path.startsWith(`${RENDERS_DIR}/`)) return readRender(id, path);
    const blob = await this.store.get<Blob>("media", mediaKey(id, path));
    if (!blob) throw new Error(`media file not found: ${path}`);
    return blob;
  }

  async thumbnail(directory: string, path: string, kind: "image" | "video", atUs: number, height: number): Promise<Blob> {
    return thumbnail(this.store, this.pictures, projectIdOf(directory), path, kind, atUs, height);
  }

  /** Series presets (ADR 0059): the web twin of the engine's presets folder. */
  async seriesPresets(): Promise<Record<string, unknown>[]> {
    const ids = (await this.store.keys("presets")).filter((key) => !key.includes("/"));
    const presets: Record<string, unknown>[] = [];
    for (const id of ids) {
      const preset = await this.store.get<Record<string, unknown>>("presets", id);
      if (preset && preset.id === id) presets.push(preset);
    }
    return presets.sort((a, b) => Number(b.saved_at ?? 0) - Number(a.saved_at ?? 0));
  }

  async saveSeriesPreset(directory: string, preset: Record<string, unknown>): Promise<Record<string, unknown>> {
    const projectId = projectIdOf(directory);
    const id = checkPresetId(preset.id);
    const name = typeof preset.name === "string" ? preset.name.trim().slice(0, 100) : "";
    if (!name) throw new Error("a preset needs a name");
    const files: string[] = [];
    const blobs: Blob[] = [];
    for (const item of Array.isArray(preset.files) ? preset.files : []) {
      const path = presetFilePath(item);
      if (!path || files.includes(path) || files.length >= MAX_PRESET_FILES) continue;
      // A file the project lost is left out rather than failing the whole preset.
      const blob = await this.store.get<Blob>("media", mediaKey(projectId, path));
      if (!blob) continue;
      files.push(path);
      blobs.push(blob);
    }
    await this.deleteSeriesPreset(id);
    for (let i = 0; i < files.length; i++) await this.store.put("presets", `${id}/${files[i]}`, blobs[i]);
    const saved = { ...preset, name, files, saved_at: Date.now() / 1000 };
    await this.store.put("presets", id, saved);
    return saved;
  }

  async deleteSeriesPreset(id: string): Promise<{ ok: boolean }> {
    checkPresetId(id);
    for (const key of await this.store.keys("presets", `${id}/`)) await this.store.delete("presets", key);
    await this.store.delete("presets", id);
    return { ok: true };
  }

  async copySeriesPresetFiles(directory: string, id: string): Promise<{ files: string[] }> {
    const projectId = projectIdOf(directory);
    const preset = await this.store.get<Record<string, unknown>>("presets", checkPresetId(id));
    if (!preset) throw new Error("no such preset");
    const copied: string[] = [];
    for (const item of Array.isArray(preset.files) ? preset.files : []) {
      const path = presetFilePath(item);
      const blob = path ? await this.store.get<Blob>("presets", `${id}/${path}`) : undefined;
      if (!path || !blob) continue;
      const key = mediaKey(projectId, path);
      if ((await this.store.get("media", key)) === undefined) await this.store.put("media", key, blob);
      copied.push(path);
    }
    return { files: copied };
  }

  /** Adds a .cube LUT to the project's media in browser storage, after checking it parses. */
  async addLut(directory: string, name: string, text: string): Promise<{ path: string }> {
    const id = projectIdOf(directory);
    parseCube(text);
    const prefix = mediaKey(id, `${LUT_DIR}/`);
    const taken = new Set((await this.store.keys("media", prefix)).map((key) => key.slice(prefix.length).toLowerCase()));
    const path = `${LUT_DIR}/${lutFileName(name, taken)}`;
    await this.store.put("media", mediaKey(id, path), new Blob([text], { type: "text/plain" }));
    return { path };
  }

  /** The picked files wait in memory for their media.import job (params must be JSON). */
  async importMedia(directory: string, files: ImportSource[], projectId?: string): Promise<Job> {
    const picked = files.flatMap((f) => ("file" in f ? [f] : []));
    if (!picked.length) throw new Error("no files to import");
    const tokens = picked.map((f) => this.staging.add(f.file));
    return this.submitJob("media.import", { directory, files: tokens, names: picked.map((f) => f.name) }, projectId);
  }

  async waveform(directory: string, path: string): Promise<Waveform> {
    return waveform(this.store, this.pictures, projectIdOf(directory), path);
  }

  // -- voices -----------------------------------------------------------------------------
  async ttsVoices(language: Language): Promise<VoiceCatalog> {
    if (!TTS_LANGUAGES.includes(language)) throw new Error(`unsupported language: ${language}`);
    const result: VoiceCatalog = { providers: [...this.tts.values()].map((p) => p.info), voices: [], errors: {} };
    for (const [id, provider] of this.tts) {
      try {
        result.voices.push(...(await provider.voices(language)));
      } catch (error) {
        result.errors[id] = error instanceof ProviderError ? `${error.kind}: ${error.detail}` : String(error);
      }
    }
    applyGenders(result.voices, (await this.store.get<Record<string, "male" | "female">>("settings", "voice_genders")) ?? {});
    return result;
  }

  async setVoiceGender(provider: string, voice: string, gender: "male" | "female" | null) {
    const chosen = { ...((await this.store.get<Record<string, "male" | "female">>("settings", "voice_genders")) ?? {}) };
    if (gender) chosen[`${provider}/${voice}`] = gender;
    else delete chosen[`${provider}/${voice}`];
    await this.store.put("settings", "voice_genders", chosen);
    return { ok: true };
  }

  async ttsPreview(settings: Omit<VoiceSettings, "split">, text: string, language?: Language): Promise<Blob> {
    const provider = this.tts.get(settings.provider);
    if (!provider) throw new Error("no such voice provider");
    if (await provider.needsDownload(settings.voice)) throw new Error("voice is not downloaded");
    if (!text || text.length > 500) throw new Error("text: 1–500 characters");
    try {
      const style = { language, exaggeration: settings.exaggeration, cfg_weight: settings.cfg_weight };
      return (await provider.synthesize(text, settings.voice, settings.speed, undefined, style)).blob;
    } catch (error) {
      if (error instanceof ProviderError) throw new Error(`${error.provider}: ${error.kind}: ${error.detail}`);
      throw error;
    }
  }

  // -- snapshots (ADR 0017) ---------------------------------------------------------------
  private async snapshot(id: string, request: SnapshotRequest): Promise<string> {
    const project = await this.readProject(id);
    const hash = await sha256(fingerprintText(project));
    const existing = await this.store.entries<StoredSnapshot>("snapshots", `${id}/`);
    const last = existing[existing.length - 1];
    const label = cleanLabel(request.label);
    if (last && last[1].hash === hash) {
      // Nothing changed since the last snapshot: a user's save only marks it as theirs.
      if (request.kind === "manual" || label) {
        await this.store.put<StoredSnapshot>("snapshots", last[0], {
          ...last[1],
          kind: request.kind === "manual" ? "manual" : last[1].kind,
          label: label || last[1].label,
        });
      }
      return last[0].slice(id.length + 1);
    }
    // Names are zero-padded milliseconds, strictly increasing, so key order = time order
    // even for two snapshots within one millisecond.
    const lastMs = last ? Number.parseInt(last[0].slice(id.length + 1), 10) || 0 : 0;
    const ms = Math.max(Date.now(), lastMs + 1);
    const name = `${String(ms).padStart(15, "0")}.json`;
    await this.store.put<StoredSnapshot>("snapshots", `${id}/${name}`, {
      saved_at: ms / 1000,
      project,
      kind: request.kind,
      reason: request.reason ?? null,
      label,
      hash,
    });
    const all = await this.store.entries<StoredSnapshot>("snapshots", `${id}/`);
    const items = all.map(([key, value]) => ({ name: key, saved_at: value.saved_at, kept: isKept(value) }));
    for (const key of snapshotsToDelete(items, ms / 1000)) await this.store.delete("snapshots", key);
    return name;
  }

  private async storedSnapshot(directory: string, name: string): Promise<[string, StoredSnapshot]> {
    const key = `${projectIdOf(directory)}/${name}`;
    const stored = await this.store.get<StoredSnapshot>("snapshots", key);
    if (!stored) throw new Error(`no such snapshot: ${name}`);
    return [key, stored];
  }

  async snapshots(directory: string): Promise<Snapshot[]> {
    const id = projectIdOf(directory);
    const entries = await this.store.entries<StoredSnapshot>("snapshots", `${id}/`);
    return entries.map(([key, value]) => describeSnapshot(key.slice(id.length + 1), value)).reverse();
  }

  async snapshotProject(directory: string, name: string): Promise<Project> {
    const [, stored] = await this.storedSnapshot(directory, name);
    return parseProject(stored.project);
  }

  async labelSnapshot(directory: string, name: string, label: string): Promise<Snapshot> {
    const [key, stored] = await this.storedSnapshot(directory, name);
    const next = { ...stored, label: cleanLabel(label) };
    await this.store.put<StoredSnapshot>("snapshots", key, next);
    return describeSnapshot(name, next);
  }

  async deleteSnapshot(directory: string, name: string): Promise<{ ok: boolean }> {
    const [key] = await this.storedSnapshot(directory, name);
    await this.store.delete("snapshots", key);
    return { ok: true };
  }

  async restoreSnapshot(directory: string, name: string): Promise<ProjectResponse> {
    const id = projectIdOf(directory);
    const [, stored] = await this.storedSnapshot(directory, name);
    const project = parseProject(stored.project);
    await this.snapshot(id, { kind: "restore" }); // keep the current state, so the restore can be undone
    const restored = { ...project, updated_at: nowSeconds() };
    await this.writeProject(restored);
    return { directory: browserPath(id), project: restored };
  }

  // -- jobs -------------------------------------------------------------------------------
  async jobs(limit = 200): Promise<Job[]> {
    return this.queue.list(limit);
  }

  submitJob(kind: string, params: Record<string, unknown> = {}, projectId?: string): Promise<Job> {
    return this.queue.submit(kind, params, projectId ?? null);
  }

  cancelJob(id: string): Promise<Job> {
    return this.queue.cancel(id);
  }

  // -- providers --------------------------------------------------------------------------
  async providers(): Promise<ProvidersState> {
    return {
      settings: structuredClone(this.providerSettings),
      providers: [
        ...this.llm.providers.values(),
        ...this.media.values(),
        ...this.images.values(),
        ...this.rankers.values(),
        ...TTS_SETTINGS.map((id) => this.tts.get(id)!),
      ].map((p) => ({
        ...p.info,
        has_key: this.keys.has(p.info.key_name ?? p.info.id) || (p.info.id === "kie_image" && this.keys.has("cloudflare")),
      })),
      keys_persistent: true,
    };
  }

  async saveProviderSettings(settings: ProviderSettings): Promise<ProvidersState> {
    this.providerSettings = this.normalize(settings);
    await this.store.put("settings", "providers", this.providerSettings);
    return this.providers();
  }

  async setProviderKey(providerId: string, key: string | null): Promise<ProvidersState> {
    if (!this.llm.providers.has(providerId) && !this.media.has(providerId) && !this.images.has(providerId)) throw new Error("no such provider");
    // Workers AI text shares the Cloudflare key (ADR 0125).
    providerId = keyIdOf(this.llm.providers.get(providerId), providerId);
    const value = (key ?? "").trim();
    if (value) {
      this.keys.set(providerId, value);
      await this.store.put("settings", `key:${providerId}`, value);
    } else {
      this.keys.delete(providerId);
      await this.store.delete("settings", `key:${providerId}`);
    }
    return this.providers();
  }

  private imageOptions(providerId: string): ImageOptions {
    const entry = (this.providerSettings.image ?? []).find((e) => e.id === providerId);
    let key = this.keys.get(providerId);
    let base = entry?.base_url;
    if (providerId === "kie_image" && !base?.trim()) {
      // kie.ai goes through the same StoryCut Worker as Cloudflare (ADR 0076).
      base = (this.providerSettings.image ?? []).find((e) => e.id === "cloudflare")?.base_url;
      key = key ?? this.keys.get("cloudflare");
    }
    return { model: entry?.model, base_url: base, ...(key ? { key } : {}) };
  }

  /** The named generator (enabled or not) with an optional model, or the first enabled one. */
  private pickImageGenerator(providerId: string, model: string): [ImageProvider, ImageOptions] | null {
    if (!providerId) return this.activeImageGenerator();
    const provider = this.images.get(providerId);
    if (!provider) throw new Error(`no image generator ${providerId}`);
    const options = this.imageOptions(providerId);
    return [provider, model ? { ...options, model } : options];
  }

  private activeImageGenerator(): [ImageProvider, ImageOptions] | null {
    for (const entry of this.providerSettings.image ?? []) {
      const provider = this.images.get(entry.id);
      if (provider && entry.enabled) return [provider, this.imageOptions(entry.id)];
    }
    return null;
  }

  private activeRanker(): Ranker | null {
    for (const entry of this.providerSettings.ranking ?? []) {
      const ranker = this.rankers.get(entry.id);
      if (ranker && entry.enabled) return ranker;
    }
    return null;
  }

  async preflight(kind: "llm" | "image" | "tts", provider?: string): Promise<PreflightResult> {
    if (kind === "tts") {
      if (!provider || !(TTS_SETTINGS as string[]).includes(provider)) return { ok: true, worker: provider ?? "", problems: [] };
      const status = await this.testProvider(provider);
      return { ok: status.ok, worker: provider, problems: status.ok ? [] : [`${provider}: ${status.message}`] };
    }
    const chain = kind === "image" ? (this.providerSettings.image ?? []) : this.providerSettings.llm;
    const ids = kind === "image" && provider ? [provider] : chain.filter((e) => e.enabled).map((e) => e.id);
    const problems: string[] = [];
    for (const id of ids) {
      const remembered = LIMITS.blocked(id);
      if (remembered) {
        problems.push(`${id}: quota: ${remembered}`);
        continue;
      }
      const status = await this.testProvider(id).catch((error: unknown) => ({ ok: false, message: String(error) }));
      if (status.ok) return { ok: true, worker: id, problems };
      problems.push(`${id}: ${status.message}`);
    }
    if (!ids.length) problems.push("no provider is enabled — open Settings → AI providers");
    return { ok: false, worker: "", problems };
  }

  async testProvider(providerId: string): Promise<HealthStatus> {
    const voice = (TTS_SETTINGS as string[]).includes(providerId) ? this.tts.get(providerId as VoiceProviderId) : undefined;
    if (voice) {
      try {
        return await voice.health();
      } catch (error) {
        if (error instanceof ProviderError) return { ok: false, message: `${error.kind}: ${error.detail}`, models: [] };
        return { ok: false, message: error instanceof Error ? error.message : String(error), models: [] };
      }
    }
    const ranker = this.rankers.get(providerId);
    if (ranker) {
      try {
        return await ranker.health();
      } catch (error) {
        if (error instanceof ProviderError) return { ok: false, message: `${error.kind}: ${error.detail}`, models: [] };
        return { ok: false, message: error instanceof Error ? error.message : String(error), models: [] };
      }
    }
    const painter = this.images.get(providerId);
    if (painter) {
      try {
        return await painter.health(this.imageOptions(providerId));
      } catch (error) {
        if (error instanceof ProviderError) return { ok: false, message: `${error.kind}: ${error.detail}`, models: [] };
        throw error;
      }
    }
    const source = this.media.get(providerId);
    if (source) {
      try {
        return await source.health(this.keys.get(providerId) ?? null);
      } catch (error) {
        if (error instanceof ProviderError) return { ok: false, message: `${error.kind}: ${error.detail}`, models: [] };
        throw error;
      }
    }
    const provider = this.llm.providers.get(providerId);
    if (!provider) throw new Error("no such provider");
    const entry = this.providerSettings.llm.find((e) => e.id === providerId);
    const key = this.keys.get(keyIdOf(provider, providerId)) ?? null;
    const options = llmOptions(entry, this.providerSettings);
    let status: HealthStatus;
    try {
      status = await provider.health(key, options);
    } catch (error) {
      if (error instanceof ProviderError) return { ok: false, message: `${error.kind}: ${error.detail}`, models: [] };
      throw error;
    }
    status = await probeLlm(provider, key, options, status);
    const quota = { ...(LAST_QUOTA.get(providerId) ?? {}) };
    if (providerId === "openrouter" && key) Object.assign(quota, await openrouterCredits((...args) => this.env.fetch(...args), key));
    return Object.keys(quota).length ? { ...status, quota } : status;
  }

  // -- diagnostics ------------------------------------------------------------------------
  async diagnosticsReport(projectPath?: string): Promise<{ path: string }> {
    const report: Record<string, unknown> = {
      created_at: new Date().toISOString(),
      system: await this.system(),
      jobs: this.queue.list(100).map((j) => ({ ...j, params: Object.keys(j.params) })),
    };
    if (projectPath) {
      try {
        report.project = redactProject(await this.readProject(projectIdOf(projectPath)));
      } catch (error) {
        report.project_error = String(error);
      }
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
    const fileName = `storycut-report-${stamp}.json`;
    this.env.download(fileName, JSON.stringify(report, null, 2), "application/json");
    return { path: fileName };
  }
}

const MAX_LABEL = 120;
const cleanLabel = (label: string | undefined): string => (label ?? "").trim().slice(0, MAX_LABEL);
const isKept = (s: StoredSnapshot): boolean => (s.kind ?? "manual") === "manual" || !!s.label;

function describeSnapshot(name: string, s: StoredSnapshot): Snapshot {
  return {
    name,
    saved_at: s.saved_at,
    size: JSON.stringify(s.project).length,
    kind: s.kind ?? "manual",
    reason: s.reason ?? null,
    label: s.label ?? "",
    kept: isKept(s),
    summary: summarize(s.project),
  };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// -- series presets (ADR 0059), the same checks as engine/storycut_engine/project/presets.py --

const MAX_PRESET_FILES = 50;
const PRESET_ID = /^[A-Za-z0-9_-]{1,64}$/;

function checkPresetId(id: unknown): string {
  if (typeof id !== "string" || !PRESET_ID.test(id)) throw new Error("bad preset id");
  return id;
}

/** A project file path a preset may carry ("luts/Film.cube"), or null. */
export function presetFilePath(path: unknown): string | null {
  if (typeof path !== "string" || path.includes("\\") || path.includes(":")) return null;
  const parts = path.split("/");
  if (parts.length < 2 || !["luts", "media"].includes(parts[0]!)) return null;
  return parts.some((p) => p === "" || p === "." || p === "..") ? null : path;
}
