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
  audio: {
    volume_db: number;
    fade_in_us: number;
    fade_out_us: number;
    ducking: boolean;
    /** Key points of the gain, in source time (lib/envelope.ts, ADR 0034). */
    envelope?: { at_us: number; gain_db: number }[];
  } | null;
  params: Record<string, unknown>;
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  /** Solo (ADR 0091): when any track is solo, only solo tracks are heard (preview and render). */
  solo?: boolean;
  locked: boolean;
  hidden: boolean;
  volume_db: number;
  /** Settings of the track as a whole: the subtitles track keeps its `style` here (ADR 0016). */
  params?: Record<string, unknown>;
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
  /** Checked claims of the script (FactClaim, ADR 0056). */
  facts: Record<string, unknown>[];
  pronunciation: Record<string, Record<string, string>>;
  /** Automatic stress marks by language: the script's words looked up (ADR 0041). */
  stress?: Record<string, AutoStress>;
  voices: Record<string, Record<string, unknown>>;
  scenes: Record<string, unknown>[];
  assets: Record<string, unknown>;
  timeline: Timeline;
  /** Other language versions of the video, by language (LanguageVersion, ADR 0063). */
  variants: Record<string, Record<string, unknown>>;
  /** How the open version was translated; null for a version written in its language. */
  translation?: Translation | null;
  publish: Record<string, unknown>;
  /** Shorts cut from this long video, and the one that is open (ADR 0088). */
  shorts?: ShortsState;
  /** "Show translation": texts translated into the interface language, by text hash, then language (ADR 0091). */
  reader_translations?: Record<string, Record<string, string>>;
}

/** A Short cut from the long video (ADR 0088): its part of the video and its own 9:16 edit. */
export interface ShortCut {
  id: string;
  title: string;
  /** A line for the Short's description on YouTube. */
  description: string;
  hashtags: string[];
  /** The part of the long video it was cut from, on the long video's timeline. */
  start_us: number;
  end_us: number;
  /** The Short's edit and its export; while it is open they live in the project instead. */
  timeline: Timeline;
  publish: Record<string, unknown>;
  created_at: number;
}

/** project.shorts. */
export interface ShortsState {
  items: ShortCut[];
  /** The open Short, and the long video's own parts waiting meanwhile. */
  open: { id: string; timeline: Timeline; resolution: [number, number]; publish: Record<string, unknown> } | null;
  /** A shorts.pick job finding moments, and its error. */
  job_id?: string | null;
  error?: string | null;
  /** What was asked of the last search: how many Shorts and how long each. */
  count?: number;
  max_s?: number;
}

/** A name or term and its translation, kept the same in every chapter (ADR 0063). */
export interface GlossaryTerm {
  source: string;
  target: string;
}

/** project.translation: the open language version is a translation of another one. */
export interface Translation {
  /** The language of the version it was translated from (kept in project.variants). */
  from: Language;
  glossary: GlossaryTerm[];
  /** The video title was translated (script.translate of kind "texts"). */
  title_done?: boolean;
  /** A running script.translate job for texts outside the chapters (the title). */
  texts_job_id?: string | null;
  texts_error?: string | null;
  /** A running script.translate job for texts of graphics clips, and the clips it carries (ADR 0064). */
  graphics_job_id?: string | null;
  graphics_ids?: string[];
  graphics_error?: string | null;
}

/** project.stress[language]: the answer of pronunciation.stress for the script's words. */
export interface AutoStress {
  /** Whether the voice reads the words with these marks. */
  auto: boolean;
  /** Word (lowercase) → its stressed form, "ё" restored ("черный" → "чёрный"). */
  words: Record<string, string>;
  /** Words whose stress depends on meaning (за́мок / замо́к): left to the voice or the user. */
  homographs: Record<string, string[]>;
  /** Words the dictionary does not have. */
  missing: string[];
  /** The dictionary and its revision ("ruaccent@b78ae5e"). */
  source?: string;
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

/**
 * Why a snapshot was made (ADR 0017): saved by the user (Ctrl+S or the history dialog), by
 * the timer while editing, before a mass AI operation, before a restore, or before an import
 * replaced the project.
 */
export type SnapshotKind = "manual" | "auto" | "ai" | "restore" | "import";

export interface SnapshotRequest {
  kind: SnapshotKind;
  /** For "ai": which operation (an id such as "script" or "assembly", shown translated). */
  reason?: string | null;
  /** The user's name for the version. */
  label?: string;
}

export interface SnapshotSummary {
  title: string;
  chapters: number;
  words: number;
  scenes: number;
  clips: number;
  assets: number;
  duration_us: number;
}

export interface Snapshot {
  name: string;
  saved_at: number;
  size: number;
  kind: SnapshotKind;
  reason: string | null;
  label: string;
  /** Saved or named by the user: kept when old automatic snapshots are thinned out. */
  kept: boolean;
  summary: SnapshotSummary;
}

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

/** The providers of a long job, checked before it starts (ADR 0092). */
export interface PreflightResult {
  ok: boolean;
  worker: string;
  problems: string[];
  /** HealthStatus.warning codes of the provider that will work ("cpu"). */
  warnings?: string[];
}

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
  /** Who did the work ("Gemini · gemini-2.5-flash") and who was passed over (ADR 0092). */
  worker?: string;
  /** Providers passed over on the way; `message` is the real error text (tooltip). */
  fallbacks?: { provider: string; kind: string; message?: string }[];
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
  ffmpeg: { found: boolean; path?: string; version?: string; nvenc_encoders?: string[]; gpu_decode?: boolean; gpu_decode_note?: string; gpu_compose?: boolean; gpu_compose_note?: string };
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

// -- AI providers (engine/storycut_engine/providers, api/routes_providers.py) --------------

export type ProviderCategory = "llm" | "tts" | "stt" | "image" | "video" | "music" | "media" | "sfx" | "ranking" | "depth" | "upscale" | "colorize";

export interface ProviderInfo {
  id: string;
  category: ProviderCategory;
  mode: "local" | "free_api" | "user_key" | "manual";
  name: string;
  license: string;
  needs_key: boolean;
  key_url: string | null;
  vram_mb: number | null;
  languages: string[] | null;
  default_model: string | null;
  /** Paid services (ADR 0071): approximate USD per `price_unit`, by model. */
  prices?: Record<string, number> | null;
  price_unit?: "image" | "second" | null;
  /** Providers of one service share a key (kie.ai). */
  key_name?: string | null;
}

export interface ProviderStatus extends ProviderInfo {
  has_key: boolean;
}

export interface ChainEntry {
  id: string;
  enabled: boolean;
  /** Empty: the provider's default model. */
  model: string;
  /** For local servers (Ollama); empty: the default address. */
  base_url: string;
  /** Folder of a local server StoryCut starts and stops itself (ACE-Step); empty: started by hand. */
  server_dir?: string;
  /** Chatterbox (ADR 0095): characters per generation chunk; 0 or missing: the default (400). */
  chunk_chars?: number;
  /** Chatterbox: requests the server gets at once; 2 is experimental. */
  parallel?: number;
}

export interface ProviderSettings {
  llm: ChainEntry[];
  /** Media sources (archives, stocks) in search order; optional for older settings. */
  media?: ChainEntry[];
  /** Music generators (local servers, ADR 0035); the first enabled one makes the music. */
  music?: ChainEntry[];
  /** Local voice servers (Chatterbox, ADR 0038); Edge TTS and Piper need no settings. */
  tts?: ChainEntry[];
  /** Image generators (local servers, ComfyUI, ADR 0042); the first enabled one makes the pictures. */
  image?: ChainEntry[];
  /** Rankers of found pictures (CLIP, ADR 0050); the first enabled one compares them. */
  ranking?: ChainEntry[];
  /** Video generators (image-to-video in ComfyUI, ADR 0061); the first enabled one animates clips. */
  video?: ChainEntry[];
  /** Text services the user added (ADR 0082): OpenAI-compatible chat APIs. */
  custom_llm?: CustomLlm[];
}

/** A text service the user added: any OpenAI-compatible chat API (LM Studio, OpenAI, DeepSeek…). */
export interface CustomLlm {
  /** "custom_" + lowercase letters, digits and "_". */
  id: string;
  name: string;
  /** Address of the API, up to /v1 (…/chat/completions is added). */
  base_url: string;
  /** Empty: the first model the service lists. */
  model: string;
  needs_key: boolean;
}

export interface ProvidersState {
  settings: ProviderSettings;
  providers: ProviderStatus[];
  /** Whether saved keys survive a restart (system key storage / browser storage). */
  keys_persistent: boolean;
}

export interface HealthStatus {
  ok: boolean;
  message: string;
  models: string[];
  /** A provider that works, but badly: "cpu" — a local model runs on the processor. */
  warning?: string;
  /** Real remaining free quota the service reported (ADR 0126): requests_day, tokens_minute… */
  quota?: Record<string, number>;
}

// -- Wizard steps 1–4: project.brief and project.script (docs/project-format.md) -----------

export interface Topic {
  title: string;
  summary: string;
  hook: string;
  /** 1–5: how much real visual material exists. */
  visual_richness: number;
}

export type Pace = "slow" | "medium" | "fast";
/** How long the storyboard's scenes are: 5–8 s, 8–12 s, 10–15 s, or 1.5–3 s in a Short (lib/storyboard.ts). */
export type ShotLength = "short" | "medium" | "long" | "flash";

/** A long video (16:9) or a YouTube Short (9:16), chosen when the project is made (ADR 0087). */
export type VideoFormat = "long" | "short";

export interface Narration {
  genre: string;
  style: string;
  mood: string;
  pace: Pace;
  audience: string;
  duration_min: number;
  /** A Short (ADR 0087); none = a long video. */
  format?: VideoFormat;
  /** A Short's length in seconds (15–90). */
  duration_s?: number;
  /**
   * The narrator's real speech rate at the chosen speed (lib/voiceRate.ts); the script's length
   * is counted from it. Older projects have none and use the rate of `pace`.
   */
  words_per_minute?: number;
  /** A chapter count chosen in the wizard (3–20, ADR 0096); none = from the duration. */
  chapters?: number;
  /** False: "No graphics needed" (ADR 0091), the AI director does not run in the background. */
  graphics?: boolean;
  /** Length of scenes; older projects have none and keep 5–8 s ("short"). */
  shot_length?: ShotLength;
  /** Moving or still pictures first when the visuals are searched; none = "video". */
  media?: MediaPreference;
}

export type MediaPreference = "video" | "mixed" | "photo";

export interface ConceptChapter {
  title: string;
  beats: string[];
}

export interface Concept {
  title: string;
  logline: string;
  angle: string;
  /** What the first 30 seconds open with (older concepts have none). */
  hook?: string;
  /** What the viewer finally learns or feels at the end. */
  payoff?: string;
  /** Script craft (docs/script-craft.md): what is at risk, the open loop, the ring image. */
  stakes?: string;
  question?: string;
  ring?: string;
  chapters: ConceptChapter[];
}

export interface Brief {
  query?: string;
  topics?: Topic[];
  topic?: Topic | null;
  narration?: Narration;
  concepts?: Concept[];
  concept?: Concept | null;
  /** Jobs whose results have not been applied to the project yet, by purpose. */
  jobs?: Partial<Record<BriefJob, string>>;
  /** The last failure of a job, by purpose. */
  errors?: Partial<Record<BriefJob, string>>;
}

/** voice_import: a ready voice-over being recognized and cut (ADR 0074). */
export type BriefJob = "topics" | "concepts" | "concept" | "voice_import";

export interface Paragraph {
  id: string;
  text: string;
  stale: boolean;
  /** A running script.rewrite job that will replace `original` (a part of `text`). */
  pending?: { job_id: string; original: string } | null;
  error?: string | null;
  /** Voice-over of the paragraph (step 5). */
  audio?: ParagraphAudio | null;
  /** How words of this paragraph are read, over the project's dictionary (ADR 0040). */
  pronunciation?: Record<string, string>;
  /**
   * A translated paragraph: the number of words in each part where the source's scenes change,
   * so the scenes keep their pictures in the translation (ADR 0063).
   */
  pieces?: number[];
}

// -- Step 5: voice-over (docs/audio.md, ADR 0004) ------------------------------------------

export type VoiceProviderId = "edge" | "piper" | "chatterbox" | "kokoro" | "gemini_tts" | "google_tts";
export type VoiceSplit = "paragraph" | "sentence";

/** project.voices.narrator */
export interface VoiceSettings {
  provider: VoiceProviderId;
  voice: string;
  speed: number;
  split: VoiceSplit;
  /** Chatterbox only (ADR 0038): 0.25 calm … 0.5 neutral … 2 very emotional. */
  exaggeration?: number;
  /** Chatterbox only: how closely speech follows the voice sample and its pace (0.2–1). */
  cfg_weight?: number;
}

export interface TtsVoice {
  id: string;
  provider: VoiceProviderId;
  name: string;
  language: Language;
  locale: string;
  gender: "male" | "female" | null;
  quality: string | null;
  /** False for local voices whose model is not downloaded yet. */
  installed: boolean;
  size_mb: number | null;
  license_url: string | null;
  /** A voice cloned from the user's own sample (Chatterbox). */
  cloned?: boolean;
  /** The user set the gender (cloned and multi-speaker voices; remembered). */
  gender_set_by_user?: boolean;
}

export interface VoiceCatalog {
  providers: ProviderInfo[];
  voices: TtsVoice[];
  /** Providers whose voice list could not be loaded, with the reason. */
  errors: Record<string, string>;
}

/** One audio fragment of a paragraph (a sentence or a group of sentences). */
export interface VoiceSegment {
  id: string;
  /** The text as written in the script (markup removed). */
  text: string;
  asset_id: string | null;
  duration_us: number;
  /** Silence after the fragment, from [[pause:ms]] markup. */
  pause_after_us: number;
  /** Who reads it, from [[voice:role]] markup; the narrator when absent (ADR 0039). */
  role?: string | null;
  /** Emotion from [[voice:role:emotion]] markup: a preset name or an exaggeration value. */
  emotion?: string | null;
  /** The text sent to the voice: dictionaries and stress applied (ADR 0040). A different
   * result of the dictionaries now means the fragment is stale. */
  spoken?: string;
  /** A voice.synthesize job regenerating only this fragment. */
  job_id?: string | null;
  error?: string | null;
  /** When each word of `text` is spoken, from the start of the fragment's audio (voice.align). */
  words?: WordTiming[] | null;
  /** Share of words the recognizer heard exactly as written (0..1). */
  words_match?: number | null;
}

export interface WordTiming {
  text: string;
  start_us: number;
  end_us: number;
}

export interface ParagraphAudio {
  /** The paragraph text the audio was made from: a different text means the audio is stale. */
  source_text: string;
  /** provider|voice|speed|split of the audio (and of its roles' voices): a different voice means
   * the audio is stale. */
  voice_key: string;
  segments: VoiceSegment[];
  /** A voice.synthesize job voicing the whole paragraph. */
  job_id?: string | null;
  error?: string | null;
  /** A voice.align job computing word timings of the paragraph's fragments. */
  align_job_id?: string | null;
  align_error?: string | null;
}

export interface AudioAsset {
  id: string;
  kind: "audio";
  path: string;
  proxy_path: null;
  width: null;
  height: null;
  duration_us: number;
  /** Voice-over fragments are "generated"; sounds the user imported are "user" (ADR 0015). */
  origin: {
    type: "generated" | "user";
    provider: string | null;
    url: string | null;
    author: null;
    license: string | null;
    attribution: null;
    prompt: string | null;
    seed: null;
    model: string | null;
  };
}

export type FactStatus = "confirmed" | "not_found" | "contradicts";

/** Where a claim was confirmed or contradicted: a Wikipedia article or a Wikidata item. */
export interface FactSource {
  kind: "wikipedia" | "wikidata" | string;
  title: string;
  url: string;
}

/** A checked claim of the script, an item of project.facts (ADR 0056). */
export interface FactClaim {
  id: string;
  chapter_id: string;
  paragraph_id: string;
  /** The words of the script where the claim is made. */
  quote: string;
  /** The claim as one English sentence. */
  claim: string;
  status: FactStatus;
  /** For "contradicts": what the source says instead, in the project language. */
  found: string;
  sources: FactSource[];
  /** Hidden by the user from the list; its sources stay in the project's list. */
  dismissed?: boolean;
}

export interface ScriptChapter {
  id: string;
  title: string;
  beats: string[];
  paragraphs: Paragraph[];
  /** A running script.chapter job writing this chapter. */
  job_id?: string | null;
  error?: string | null;
  /** A running facts.check job checking this chapter (ADR 0056). */
  facts_job_id?: string | null;
  facts_error?: string | null;
  /** The chapter was checked (it may have no checkable claims). */
  facts_checked?: boolean;
  /** Background music of the chapter (step 9, ADR 0033). */
  music?: ChapterMusic;
  /** Ambience beds of the chapter (step 9, ADR 0036). */
  ambience?: ChapterAmbience;
  /** Spot effects on words of the chapter (step 9, ADR 0037). */
  spots?: ChapterSpots;
  /** In a translated version: false until script.translate (in job_id) translates it (ADR 0063). */
  translated?: boolean;
}

/** A short sound effect on words of a scene (lib/spots.ts, ADR 0037). */
export interface SpotCue {
  scene_id: string;
  /** Words of the scene on which the effect is heard. */
  anchor: string;
  /** Kind id from engine/storycut_engine/prompts/spots.json. */
  kind: string;
  /** 3 — a key moment, 2 — a clear event, 1 — a detail for a rich soundtrack. */
  strength: number;
}

export interface ChapterSpots {
  cues: SpotCue[];
  /** The scenes were read for spot effects (none may have been found). */
  checked: boolean;
  /** A running sfx.spots job. */
  job_id?: string | null;
  error?: string | null;
}

/** How many spot effects the video gets ("Minimum / Moderate / Cinematic"). */
export type SfxDensity = "minimal" | "moderate" | "cinematic";

/** A stretch of scenes under which an ambience sounds (lib/ambience.ts, ADR 0036). */
export interface AmbienceBed {
  from_scene_id: string;
  to_scene_id: string;
  /** Kind id from engine/storycut_engine/prompts/ambience.json. */
  kind: string;
}

export interface ChapterAmbience {
  beds: AmbienceBed[];
  /** The scenes were read for ambience (none may have been found). */
  checked: boolean;
  /** A running sfx.ambience job. */
  job_id?: string | null;
  error?: string | null;
}

/** The recording of a kind of ambience or spot effect, shared by the whole video. */
export interface AmbienceSound {
  /** Recordings found for the kind, best first. */
  candidates: MediaCandidate[];
  asset_id: string | null;
  candidate_id: string | null;
  /** Integrated loudness (LUFS); null when it could not be measured. */
  loudness_lufs: number | null;
  /** A running sfx.search or sfx.download job. */
  job_id?: string | null;
  error?: string | null;
}

/** A downloaded piece of music laid in a chapter. */
export interface MusicTrack {
  asset_id: string;
  candidate_id: string;
  /** Integrated loudness (LUFS); null when it could not be measured. */
  loudness_lufs: number | null;
}

/** Background music of a chapter (lib/music.ts, ADR 0033). */
export interface ChapterMusic {
  /** Mood id from engine/storycut_engine/prompts/music_moods.json; "" — not chosen yet. */
  mood: string;
  style: string;
  /** Pieces found for the mood, best first. */
  candidates: MediaCandidate[];
  /** Pieces laid one after another to cover the chapter. */
  tracks: MusicTrack[];
  /** A running music.plan job choosing the mood. */
  plan_job_id?: string | null;
  /** A running music.search or music.download job. */
  job_id?: string | null;
  error?: string | null;
  /** The climax and the line heard in silence, marked in the scenes (ADR 0034). */
  moments?: MusicMoment[];
  /** The scenes were read for moments (none may have been found). */
  moments_checked?: boolean;
  /** A running music.moments job. */
  moments_job_id?: string | null;
}

/** A moment where the music acts: it swells to a climax or falls silent for a line (ADR 0034). */
export interface MusicMoment {
  scene_id: string;
  kind: "swell" | "pause";
  /** Words of the scene on which the music peaks or falls silent. */
  anchor: string;
}

export interface Script {
  chapters: ScriptChapter[];
  /** Recordings of the kinds of ambience, by kind id (ADR 0036). */
  ambience?: Record<string, AmbienceSound>;
  /** Recordings of the kinds of spot effects, by kind id (ADR 0037). */
  spot_sounds?: Record<string, AmbienceSound>;
  /** Density of the spot effects; "moderate" when missing. */
  sfx_density?: SfxDensity;
}

// -- Steps 6–7: storyboard and visuals (docs/project-format.md, ADR 0006) -------------------

export type ShotType = "archive_photo" | "painting" | "footage" | "map" | "generated" | "graphic";
export const SHOT_TYPES: ShotType[] = ["archive_photo", "painting", "footage", "map", "generated", "graphic"];
export type MotionType = "ken_burns" | "parallax" | "static";

/** A found picture or clip, not downloaded yet (engine/storycut_engine/providers/media). */
export interface MediaCandidate {
  id: string;
  provider: string;
  kind: "image" | "video" | "audio";
  title: string;
  page_url: string;
  thumb_url: string;
  download_url: string;
  width: number;
  height: number;
  duration_us: number | null;
  author: string;
  license: string;
  license_url: string | null;
  attribution: string;
  rank: number;
  /** Words describing a piece of music (moods, genre, instruments). */
  tags?: string[];
  /** A generated piece (ADR 0035): what it was made from, to make it again. */
  prompt?: string | null;
  seed?: number | null;
  model?: string | null;
  /** A picture from a paid service (ADR 0071): what it cost, in USD. */
  cost_usd?: number | null;
  /** A generated picture (ADR 0042): its file in the project, shown instead of `thumb_url`. */
  path?: string | null;
}

/** A motion graphic the text model suggests for a scene: a template, its texts, the words it appears at. */
export interface OverlaySuggestion {
  id: string;
  /** What was found: date, quote, number, comparison, list, term, person, place, route, kinship, cause. */
  kind: string;
  template_id: string;
  /** Words of the scene at which the graphic appears. */
  anchor: string;
  params: Record<string, string>;
}

/** One shot of the video: 5–8 seconds of the voice-over and the picture that goes with it. */
export interface Scene {
  id: string;
  chapter_id: string;
  paragraph_ids: string[];
  /** Where the scene's words start: a paragraph and the index of the word in it. */
  first_word: { paragraph_id: string; index: number };
  word_count: number;
  /** The words of the scene as they are in the script (markup removed). */
  text: string;
  start_us: number;
  end_us: number;
  visual_description: string;
  search_queries: string[];
  /** Named people, monuments, buildings, events the frame must show (Wikidata search). */
  entities?: string[];
  image_prompt: string;
  shot_type: ShotType;
  motion: { type: MotionType; params: Record<string, unknown> };
  /** Best candidates found for the scene, best first. */
  candidates: MediaCandidate[];
  /** The asset on screen, and the candidate it was downloaded from. */
  chosen: string | null;
  chosen_candidate: string | null;
  /** Graphics suggested for the scene (overlays.suggest, ADR 0031): at most one. */
  overlays: OverlaySuggestion[];
  /** The script of the scene was read for graphics (an empty `overlays` then means none). */
  overlays_checked?: boolean;
  /** overlays.suggest job reading this scene. */
  overlays_job_id?: string | null;
  overlays_error?: string | null;
  /** storyboard.describe job planning this scene. */
  describe_job_id?: string | null;
  describe_error?: string | null;
  /** media.search or media.download job finding the scene's picture. */
  media_job_id?: string | null;
  media_error?: string | null;
  /** "More" (ADR 0091): the last page asked for, and true when it brought nothing new. */
  search_page?: number;
  search_exhausted?: boolean;
}

export interface MediaAsset {
  id: string;
  kind: "image" | "video";
  path: string;
  /** A light copy for the preview (proxies/…): 1280 px picture or 540p all-intra video. */
  proxy_path: string | null;
  width: number;
  height: number;
  duration_us: number | null;
  /**
   * Found in archives and stocks, the user's own file ("user": no license known, ADR 0015), or
   * music or a picture made by a generator ("generated": its prompt, seed and model, ADR 0035, 0042),
   * or by a web generator the user ran by hand ("manual_ai": the service and the prompt, ADR 0045).
   */
  origin: {
    type: "archive" | "stock" | "user" | "generated" | "manual_ai";
    provider: string | null;
    url: string | null;
    author: string | null;
    license: string | null;
    attribution: string | null;
    prompt: string | null;
    seed: number | null;
    model: string | null;
    /** Made by a paid service (ADR 0071): what it cost, in USD. */
    cost_usd?: number | null;
  };
}

/** Any media asset of the project: what the media library shows. */
export type LibraryAsset = MediaAsset | AudioAsset;

/** Peaks of an audio file for the timeline: one byte (0..255) per 1/rate second. */
export interface Waveform {
  rate: number;
  peaks: Uint8Array;
}
