// Step 5, voice-over: preparing paragraph text for TTS and applying voice.synthesize results.
// The engine only turns fragments of plain text into audio files; what a fragment is, the
// pronunciation dictionary and the project records live here (ADR 0004).

import type {
  AudioAsset,
  Clip,
  Job,
  Language,
  Paragraph,
  ParagraphAudio,
  Project,
  ScriptChapter,
  VoiceSegment,
  VoiceSettings,
  WordTiming,
} from "../engine/types";
import { applyPronunciation, mergedDictionary, type Dictionary } from "./pronunciation";
import { autoStressWords } from "./stress";
import { newId, scriptOf, withScript } from "./wizard";

export { applyPronunciation };

/** The voice key of imported voice-over (lib/voiceImport.ts, ADR 0074). */
export const IMPORTED_VOICE = "imported";

/** Voices that read long documentary narration well; any other voice can be chosen. */
export const DEFAULT_VOICES: Record<Language, string> = {
  en: "en-US-GuyNeural",
  ru: "ru-RU-DmitryNeural",
  es: "es-ES-AlvaroNeural",
  de: "de-DE-ConradNeural",
};

export const SAMPLE_TEXT: Record<Language, string> = {
  en: "In the spring of 1453, a city that had stood for a thousand years waited for the dawn.",
  ru: "Весной тысяча четыреста пятьдесят третьего года город, простоявший тысячу лет, ждал рассвета.",
  es: "En la primavera de 1453, una ciudad que había resistido mil años esperaba el amanecer.",
  de: "Im Frühjahr 1453 wartete eine Stadt, die tausend Jahre überdauert hatte, auf den Morgen.",
};

/** Fragments longer than this are split at sentence ends, so a TTS request stays reliable. */
export const MAX_FRAGMENT_CHARS = 400;

/** Chatterbox expressiveness defaults (ADR 0038): a neutral documentary narrator. */
export const DEFAULT_EXAGGERATION = 0.5;
export const DEFAULT_CFG_WEIGHT = 0.5;

const clamp = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function voiceSettingsOf(project: Project): VoiceSettings {
  const saved = (project.voices.narrator ?? {}) as Partial<VoiceSettings>;
  const provider = saved.provider === "piper" || saved.provider === "chatterbox" || saved.provider === "kokoro" || saved.provider === "gemini_tts" || saved.provider === "google_tts" ? saved.provider : "edge";
  const settings: VoiceSettings = {
    provider,
    voice: saved.voice || DEFAULT_VOICES[project.language],
    speed: typeof saved.speed === "number" ? saved.speed : 1,
    split: saved.split === "sentence" ? "sentence" : "paragraph",
  };
  if (provider === "chatterbox") {
    settings.exaggeration = clamp(saved.exaggeration, 0.25, 2, DEFAULT_EXAGGERATION);
    settings.cfg_weight = clamp(saved.cfg_weight, 0.2, 1, DEFAULT_CFG_WEIGHT);
  }
  return settings;
}

export const withVoiceSettings = (project: Project, settings: VoiceSettings): Project => ({
  ...project,
  voices: { ...project.voices, narrator: { ...settings } },
});

/** Fragments voiced with other settings are "stale"; expressiveness counts only for Chatterbox. */
export const voiceKey = (s: VoiceSettings): string =>
  `${s.provider}|${s.voice}|${s.speed}|${s.split}` +
  (s.provider === "chatterbox" ? `|${s.exaggeration ?? DEFAULT_EXAGGERATION}|${s.cfg_weight ?? DEFAULT_CFG_WEIGHT}` : "");

/** Removes script markup that is not spoken: [[voice:…]], [[/voice]], [[visual: …]]. */
export function stripMarkup(text: string): string {
  return text
    .replace(/\[\[visual:[^\]]*\]\]/gi, " ")
    .replace(/\[\[\/?voice(:[^\]]*)?\]\]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sentences(text: string, language: Language): string[] {
  const segmenter = new Intl.Segmenter(language, { granularity: "sentence" });
  return [...segmenter.segment(text)].map((s) => s.segment.trim()).filter(Boolean);
}

/** The narrator's role: text outside [[voice:…]] markup. */
export const NARRATOR = "narrator";
/** The role of characters' quotes, the one the script prompt marks (ADR 0039). */
export const QUOTE = "quote";

/**
 * Emotion presets of [[voice:role:emotion]] markup: Chatterbox expressiveness (ADR 0039).
 * A number (0.25–2) instead of a name sets `exaggeration` directly.
 */
export const EMOTIONS: Record<string, { exaggeration: number; cfg_weight: number }> = {
  calm: { exaggeration: 0.3, cfg_weight: 0.6 },
  solemn: { exaggeration: 0.4, cfg_weight: 0.35 },
  sad: { exaggeration: 0.55, cfg_weight: 0.35 },
  tense: { exaggeration: 0.8, cfg_weight: 0.4 },
  excited: { exaggeration: 1.2, cfg_weight: 0.35 },
  angry: { exaggeration: 1.6, cfg_weight: 0.3 },
};

const ROLE = /^[\p{L}\p{N}_-]{1,32}$/u;

/** A role name from markup: lowercase letters, digits, _ and -; anything else is the narrator. */
export const roleName = (raw: string | undefined): string => {
  const name = (raw ?? "").trim().toLowerCase();
  return ROLE.test(name) ? name : NARRATOR;
};

/** An emotion from markup: a known preset or a number; anything else is no emotion. */
export function emotionName(raw: string | undefined): string | undefined {
  const name = (raw ?? "").trim().toLowerCase();
  if (!name) return undefined;
  if (name in EMOTIONS) return name;
  const value = Number(name.replace(",", "."));
  return Number.isFinite(value) && value > 0 ? String(Math.min(2, Math.max(0.25, value))) : undefined;
}

export interface Fragment {
  text: string;
  pause_after_us: number;
  /** Set only for a role other than the narrator. */
  role?: string;
  /** Set only when markup gives an emotion. */
  emotion?: string;
}

/** Who speaks a run of text, and how. */
export interface Speaker {
  role: string;
  emotion?: string;
}

/** Roles used in a text's [[voice:…]] markup, the narrator excluded. */
export function rolesIn(text: string): string[] {
  const roles = new Set<string>();
  for (const m of text.matchAll(/\[\[voice:([^\]:]*)(?::[^\]]*)?\]\]/gi)) {
    const role = roleName(m[1]);
    if (role !== NARRATOR) roles.add(role);
  }
  return [...roles];
}

interface Run extends Speaker {
  text: string;
  pause_after_us: number;
}

/** Cuts text at [[pause:ms]], [[voice:role(:emotion)]] and [[/voice]]: runs of one speaker. */
function speakerRuns(text: string): Run[] {
  const runs: Run[] = [];
  let speaker: Speaker = { role: NARRATOR };
  const tokens = text.split(/(\[\[(?:pause:\d+|voice:[^\]]*|\/voice)\]\])/i);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (i % 2 === 0) {
      runs.push({ ...speaker, text: token, pause_after_us: 0 });
      continue;
    }
    const pause = /^\[\[pause:(\d+)\]\]$/i.exec(token);
    if (pause) {
      runs[runs.length - 1]!.pause_after_us += Number(pause[1]) * 1000;
      continue;
    }
    const voice = /^\[\[voice:([^\]:]*)(?::([^\]]*))?\]\]$/i.exec(token);
    const emotion = voice ? emotionName(voice[2]) : undefined;
    speaker = voice ? { role: roleName(voice[1]), ...(emotion ? { emotion } : {}) } : { role: NARRATOR };
  }
  return runs;
}

/**
 * Splits a paragraph into voice fragments; [[pause:ms]] always ends a fragment, and so does a
 * change of speaker, unless `sameVoice` says both speakers sound the same (a quote role with no
 * voice of its own is read on by the narrator, without a cut in the middle of a sentence).
 */
export function splitFragments(
  text: string,
  split: VoiceSettings["split"],
  language: Language,
  sameVoice: (a: Speaker, b: Speaker) => boolean = (a, b) => a.role === b.role && a.emotion === b.emotion,
): Fragment[] {
  // Runs of one voice with no pause between them are read as one chunk.
  const chunks: Run[] = [];
  for (const run of speakerRuns(text)) {
    const words = stripMarkup(run.text);
    const last = chunks.at(-1);
    if (!words) {
      if (last) last.pause_after_us += run.pause_after_us;
      continue;
    }
    if (last && !last.pause_after_us && sameVoice(last, run)) {
      last.text = `${last.text} ${words}`;
      last.pause_after_us = run.pause_after_us;
    } else {
      chunks.push({ ...run, text: words });
    }
  }
  const fragments: Fragment[] = [];
  for (const chunk of chunks) {
    const groups: string[] = [];
    for (const sentence of sentences(chunk.text, language)) {
      const current = groups.at(-1);
      if (split === "paragraph" && current !== undefined && current.length + 1 + sentence.length <= MAX_FRAGMENT_CHARS) {
        groups[groups.length - 1] = `${current} ${sentence}`;
      } else {
        groups.push(sentence);
      }
    }
    const extra = {
      ...(chunk.role !== NARRATOR ? { role: chunk.role } : {}),
      ...(chunk.emotion ? { emotion: chunk.emotion } : {}),
    };
    groups.forEach((g, index) =>
      fragments.push({ text: g, pause_after_us: index === groups.length - 1 ? chunk.pause_after_us : 0, ...extra }),
    );
  }
  return fragments;
}

// -- voices of roles (ADR 0039) ---------------------------------------------------------------

/** The voice a role was given; null when it reads with the narrator's voice. */
export function roleVoiceOf(project: Project, role: string): Pick<VoiceSettings, "provider" | "voice"> | null {
  if (role === NARRATOR) return null;
  const saved = (project.voices[role] ?? {}) as Partial<VoiceSettings>;
  const provider = saved.provider === "piper" || saved.provider === "chatterbox" || saved.provider === "kokoro" || saved.provider === "gemini_tts" || saved.provider === "google_tts" || saved.provider === "edge" ? saved.provider : null;
  return provider && saved.voice ? { provider, voice: saved.voice } : null;
}

export function withRoleVoice(project: Project, role: string, voice: Pick<VoiceSettings, "provider" | "voice"> | null): Project {
  const voices = { ...project.voices };
  if (voice) voices[role] = { provider: voice.provider, voice: voice.voice };
  else delete voices[role];
  return { ...project, voices };
}

/** Settings a speaker is voiced with: its role's voice, the narrator's pace, its emotion. */
export function speakerSettings(project: Project, speaker: Speaker): VoiceSettings {
  const narrator = voiceSettingsOf(project);
  const own = roleVoiceOf(project, speaker.role);
  const settings: VoiceSettings = own ? { provider: own.provider, voice: own.voice, speed: narrator.speed, split: narrator.split } : { ...narrator };
  if (settings.provider !== "chatterbox") {
    delete settings.exaggeration;
    delete settings.cfg_weight;
    return settings;
  }
  settings.exaggeration = narrator.exaggeration ?? DEFAULT_EXAGGERATION;
  settings.cfg_weight = narrator.cfg_weight ?? DEFAULT_CFG_WEIGHT;
  const emotion = speaker.emotion;
  if (emotion && EMOTIONS[emotion]) Object.assign(settings, EMOTIONS[emotion]);
  else if (emotion) settings.exaggeration = Number(emotion);
  return settings;
}

const speakerOf = (f: { role?: string | null; emotion?: string | null }): Speaker => ({
  role: f.role || NARRATOR,
  ...(f.emotion ? { emotion: f.emotion } : {}),
});

/**
 * The paragraph's voice key: the narrator's, plus every other voice its markup uses. A paragraph
 * without markup keeps the narrator's key, so audio made before roles existed stays ready.
 */
export function paragraphVoiceKey(project: Project, paragraph: Paragraph): string {
  const narrator = voiceKey(voiceSettingsOf(project));
  const others = new Set<string>();
  for (const run of speakerRuns(paragraph.text)) {
    if (run.role === NARRATOR && !run.emotion) continue;
    const key = voiceKey(speakerSettings(project, run));
    if (key !== narrator) others.add(key);
  }
  return [narrator, ...[...others].sort()].join("||");
}

export type VoiceStatus = "none" | "working" | "error" | "stale" | "ready";

/**
 * `spoken` gives the text a fragment would be read as now: a fragment read from another text
 * (a dictionary entry or a stress changed) is stale. Fragments voiced before dictionaries kept
 * their spoken text are not checked.
 */
export function voiceStatus(paragraph: Paragraph, key: string, spoken?: (segment: VoiceSegment) => string): VoiceStatus {
  const audio = paragraph.audio;
  if (audio?.job_id || audio?.segments.some((s) => s.job_id)) return "working";
  if (audio?.error) return "error";
  if (!audio?.segments.length || audio.segments.some((s) => !s.asset_id)) return "none";
  // Imported voice-over (ADR 0074) does not depend on the voice settings, only on the text.
  if (audio.source_text !== paragraph.text || (audio.voice_key !== key && audio.voice_key !== IMPORTED_VOICE)) return "stale";
  if (spoken && audio.segments.some((s) => s.spoken !== undefined && s.spoken !== spoken(s))) return "stale";
  return "ready";
}

/** Fragments whose dictionary result changed since they were voiced. */
export const respokenSegments = (paragraph: Paragraph, ctx: Pick<VoiceContext, "pronunciation" | "stress">): VoiceSegment[] =>
  (paragraph.audio?.segments ?? []).filter((s) => s.spoken !== undefined && s.spoken !== spokenText(s.text, ctx, paragraph));

export const audioDurationUs = (audio: ParagraphAudio | null | undefined): number =>
  (audio?.segments ?? []).reduce((sum, s) => sum + s.duration_us + s.pause_after_us, 0);

/** A Short's fragments are cut to their words (ADR 0089): this much air before and after. */
export const TIGHT_PAD_IN_US = 40_000;
export const TIGHT_PAD_OUT_US = 90_000;
/** Between two cut fragments of a Short. */
export const TIGHT_JOIN_US = 60_000;

/** The part of a fragment's audio that is played, and the silence after it. */
export interface SegmentWindow {
  in_us: number;
  out_us: number;
  gap_us: number;
}

/**
 * Which part of a fragment is heard. Normally all of it; in a Short (`tight`) the silence the
 * voice left around the words goes (the words' timings say where they are). A [[pause]] the
 * author wrote stays in both.
 */
export function segmentWindow(segment: Pick<VoiceSegment, "text" | "duration_us" | "pause_after_us" | "words">, tight: boolean): SegmentWindow {
  const full = { in_us: 0, out_us: segment.duration_us, gap_us: segment.pause_after_us };
  const words = segment.words;
  if (!tight || !words?.length || segment.duration_us <= 0) return full;
  const first = words[0]!;
  const last = words[words.length - 1]!;
  const inUs = Math.max(0, Math.min(first.start_us - TIGHT_PAD_IN_US, segment.duration_us));
  const outUs = Math.min(segment.duration_us, Math.max(last.end_us + TIGHT_PAD_OUT_US, inUs + 1));
  if (outUs - inUs < 100_000) return full;
  return { in_us: Math.round(inUs), out_us: Math.round(outUs), gap_us: segment.pause_after_us + TIGHT_JOIN_US };
}

/** How long a paragraph's voice-over lasts on the timeline. */
export const paragraphSpanUs = (audio: ParagraphAudio | null | undefined, tight: boolean): number =>
  (audio?.segments ?? []).reduce((sum, s) => {
    const w = segmentWindow(s, tight);
    return sum + (w.out_us - w.in_us) + w.gap_us;
  }, 0);

export interface VoiceJobRequest {
  params: Record<string, unknown>;
  segments: VoiceSegment[];
}

export interface VoiceContext {
  directory: string;
  language: Language;
  /** The narrator's settings. */
  settings: VoiceSettings;
  /** Settings of any speaker; the narrator's when the project has no roles. */
  settingsOf?: (speaker: Speaker) => VoiceSettings;
  /** The voice key a paragraph's audio is made with; the narrator's when not given. */
  keyOf?: (paragraph: Paragraph) => string;
  /** The dictionaries for all projects and of the project, merged (ADR 0040). */
  pronunciation: Dictionary | undefined;
  /** Automatic stress: lowercase word → stressed form, when it is on (ADR 0041). */
  stress?: Dictionary;
  licenseUrl: string | null;
}

const engineVoice = (s: VoiceSettings) => ({
  provider: s.provider,
  voice: s.voice,
  speed: s.speed,
  ...(s.provider === "chatterbox" ? { exaggeration: s.exaggeration, cfg_weight: s.cfg_weight } : {}),
});

const voiceParams = (ctx: VoiceContext) => ({
  directory: ctx.directory,
  language: ctx.language,
  voice: engineVoice(ctx.settings),
  license_url: ctx.licenseUrl,
});

const settingsOf = (ctx: VoiceContext, speaker: Speaker): VoiceSettings => ctx.settingsOf?.(speaker) ?? ctx.settings;

/** The text a fragment is read as: the dictionaries and the paragraph's own words applied. */
export const spokenText = (text: string, ctx: Pick<VoiceContext, "pronunciation" | "stress">, paragraph?: Paragraph): string =>
  applyPronunciation(text, mergedDictionary(ctx.pronunciation, paragraph?.pronunciation), ctx.stress);

/** A fragment for the engine: its own `voice` only when it differs from the narrator's. */
function engineItem(segment: VoiceSegment, ctx: VoiceContext) {
  const item: Record<string, unknown> = { id: segment.id, text: segment.spoken ?? segment.text };
  const own = settingsOf(ctx, speakerOf(segment));
  if (voiceKey(own) !== voiceKey(ctx.settings)) item.voice = engineVoice(own);
  return item;
}

/** Context of a project's voice jobs. */
export const voiceContext = (
  project: Project,
  directory: string,
  licenseUrl: string | null,
  global?: Dictionary,
): VoiceContext => ({
  directory,
  language: project.language,
  settings: voiceSettingsOf(project),
  settingsOf: (speaker) => speakerSettings(project, speaker),
  keyOf: (paragraph) => paragraphVoiceKey(project, paragraph),
  pronunciation: mergedDictionary(global, project.pronunciation[project.language]),
  stress: autoStressWords(project),
  licenseUrl,
});

/** A voice.synthesize request for the whole paragraph. */
export function paragraphJob(paragraph: Paragraph, ctx: VoiceContext): VoiceJobRequest | null {
  const same = (a: Speaker, b: Speaker) => voiceKey(settingsOf(ctx, a)) === voiceKey(settingsOf(ctx, b));
  const segments: VoiceSegment[] = splitFragments(paragraph.text, ctx.settings.split, ctx.language, same).map((f) => ({
    id: newId(),
    text: f.text,
    asset_id: null,
    duration_us: 0,
    pause_after_us: f.pause_after_us,
    spoken: spokenText(f.text, ctx, paragraph),
    ...(f.role ? { role: f.role } : {}),
    ...(f.emotion ? { emotion: f.emotion } : {}),
  }));
  if (!segments.length) return null;
  return {
    segments,
    params: {
      ...voiceParams(ctx),
      voice_key: ctx.keyOf?.(paragraph) ?? voiceKey(ctx.settings),
      paragraph_id: paragraph.id,
      source_text: paragraph.text,
      segments,
      items: segments.map((s) => engineItem(s, ctx)),
    },
  };
}

/** A voice.synthesize request regenerating one fragment of the paragraph. */
export function segmentJob(paragraph: Paragraph, segment: VoiceSegment, ctx: VoiceContext): VoiceJobRequest {
  segment = { ...segment, spoken: spokenText(segment.text, ctx, paragraph) };
  return {
    segments: [segment],
    params: {
      ...voiceParams(ctx),
      paragraph_id: paragraph.id,
      segment_id: segment.id,
      items: [engineItem(segment, ctx)],
    },
  };
}

export function patchParagraph(project: Project, paragraphId: string, change: (p: Paragraph) => Paragraph): Project {
  return withScript(project, (s) => ({
    chapters: s.chapters.map((c) =>
      c.paragraphs.some((p) => p.id === paragraphId)
        ? { ...c, paragraphs: c.paragraphs.map((p) => (p.id === paragraphId ? change(p) : p)) }
        : c,
    ),
  }));
}

/** Marks a paragraph (or one of its fragments) as being voiced by `jobId`. */
export function markVoiceJob(project: Project, paragraphId: string, jobId: string, segmentId?: string): Project {
  return patchParagraph(project, paragraphId, (p) => {
    const audio: ParagraphAudio = p.audio ?? { source_text: "", voice_key: "", segments: [] };
    if (!segmentId) return { ...p, audio: { ...audio, job_id: jobId, error: null } };
    return {
      ...p,
      audio: {
        ...audio,
        segments: audio.segments.map((s) => (s.id === segmentId ? { ...s, job_id: jobId, error: null } : s)),
      },
    };
  });
}

export function voiceJobIds(project: Project): string[] {
  const ids: string[] = [];
  for (const chapter of scriptOf(project).chapters) {
    for (const p of chapter.paragraphs) {
      if (p.audio?.job_id) ids.push(p.audio.job_id);
      if (p.audio?.align_job_id) ids.push(p.audio.align_job_id);
      for (const s of p.audio?.segments ?? []) if (s.job_id) ids.push(s.job_id);
    }
  }
  return ids;
}

const VOICE_LICENSES: Record<string, string> = {
  edge: "Microsoft Edge TTS (unofficial access)",
  piper: "Piper voice: see its model card",
  // The generated speech belongs to the user; a cloned voice must be their own or licensed.
  chatterbox: "Chatterbox (MIT), generated locally",
  kokoro: "Kokoro-82M (Apache-2.0), generated locally",
  gemini_tts: "Google Gemini TTS (Gemini API terms)",
  google_tts: "Google Cloud Text-to-Speech (Google Cloud terms)",
};

interface ResultItem {
  id: string;
  path: string;
  duration_us: number;
}

function makeAsset(item: ResultItem, text: string, job: Job): AudioAsset {
  // A fragment voiced by a role has its own voice in the job's items (ADR 0039).
  const sent = ((job.params.items as { id: string; voice?: { provider?: string; voice?: string } }[] | undefined) ?? []).find(
    (i) => i.id === item.id,
  );
  const settings = (sent?.voice ?? job.params.voice) as { provider?: string; voice?: string } | undefined;
  const provider = String(settings?.provider ?? "");
  const voice = String(settings?.voice ?? "");
  return {
    id: newId(),
    kind: "audio",
    path: item.path,
    proxy_path: null,
    width: null,
    height: null,
    duration_us: item.duration_us,
    origin: {
      type: "generated",
      provider,
      url: (job.params.license_url as string | null | undefined) ?? null,
      author: null,
      license: VOICE_LICENSES[provider] ?? "Piper voice: see its model card",
      attribution: null,
      prompt: text,
      seed: null,
      model: voice,
    },
  };
}

const failure = (job: Job) => (job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"));

function findParagraph(project: Project, test: (p: Paragraph) => boolean): [ScriptChapter, Paragraph] | null {
  for (const chapter of scriptOf(project).chapters) {
    const paragraph = chapter.paragraphs.find(test);
    if (paragraph) return [chapter, paragraph];
  }
  return null;
}

/** Applies a finished voice.synthesize job; null when the job is not referenced by the project. */
export function applyVoiceJob(project: Project, job: Job): Project | null {
  if (job.kind === "voice.align") return applyAlignJob(project, job);
  const ok = job.status === "done" && job.result !== null;
  const items = new Map(((job.result?.items as ResultItem[] | undefined) ?? []).map((i) => [i.id, i]));
  const assets: Record<string, unknown> = { ...project.assets };

  const whole = findParagraph(project, (p) => p.audio?.job_id === job.id);
  if (whole) {
    const [, paragraph] = whole;
    const audio = paragraph.audio!;
    if (!ok) return patchParagraph(project, paragraph.id, (p) => ({ ...p, audio: { ...audio, job_id: null, error: failure(job) } }));
    const segments = ((job.params.segments as VoiceSegment[] | undefined) ?? []).map((s) => {
      const item = items.get(s.id);
      if (!item) return { ...s, error: "no audio" };
      const asset = makeAsset(item, s.text, job);
      assets[asset.id] = asset;
      return { ...s, asset_id: asset.id, duration_us: item.duration_us, job_id: null, error: null };
    });
    const next = patchParagraph(project, paragraph.id, (p) => ({
      ...p,
      audio: {
        source_text: String(job.params.source_text ?? p.text),
        voice_key: String(job.params.voice_key ?? ""),
        segments,
        job_id: null,
        error: null,
      },
    }));
    return { ...next, assets };
  }

  const single = findParagraph(project, (p) => !!p.audio?.segments.some((s) => s.job_id === job.id));
  if (single) {
    const [, paragraph] = single;
    const next = patchParagraph(project, paragraph.id, (p) => ({
      ...p,
      audio: {
        ...p.audio!,
        segments: p.audio!.segments.map((s) => {
          if (s.job_id !== job.id) return s;
          const item = items.get(s.id);
          if (!ok || !item) return { ...s, job_id: null, error: ok ? "no audio" : failure(job) };
          const asset = makeAsset(item, s.text, job);
          assets[asset.id] = asset;
          const sent = (job.params.items as { id: string; text?: string }[] | undefined)?.find((i) => i.id === s.id)?.text;
          // New audio: the old word timings no longer apply.
          return {
            ...s,
            ...(sent !== undefined ? { spoken: sent } : {}),
            asset_id: asset.id,
            duration_us: item.duration_us,
            job_id: null,
            error: null,
            words: null,
            words_match: null,
          };
        }),
      },
    }));
    const done = findParagraph(next, (p) => p.id === paragraph.id)?.[1].audio?.segments.find((s) => s.asset_id && s.job_id === null && items.has(s.id));
    return withRevoicedClip({ ...next, assets }, done);
  }
  return null;
}

/** Id of the timeline clip of a voice-over fragment (lib/assembly.ts). */
export const voiceClipId = (segmentId: string): string => `voice_${segmentId}`;

/** The fragment a voice clip of the timeline plays, with its paragraph. */
export function segmentOfClip(project: Project, clipId: string): { paragraph: Paragraph; segment: VoiceSegment } | null {
  if (!clipId.startsWith("voice_")) return null;
  const id = clipId.slice("voice_".length);
  for (const chapter of scriptOf(project).chapters) {
    for (const paragraph of chapter.paragraphs) {
      const segment = paragraph.audio?.segments.find((s) => s.id === id);
      if (segment) return { paragraph, segment };
    }
  }
  return null;
}

/**
 * A fragment voiced again (in the editor or in step 5) replaces its clip on the timeline: same
 * start, the new audio and length. When the new audio is longer than the room before the next
 * clip of the voice track, the later clips of that track move by the overlap; pictures stay.
 */
export function withRevoicedClip(project: Project, segment: VoiceSegment | undefined): Project {
  if (!segment?.asset_id) return project;
  const clipId = voiceClipId(segment.id);
  // Before the video is assembled there is no timeline clip to replace.
  const trackIndex = (project.timeline?.tracks ?? []).findIndex((t) => t.clips.some((c) => c.id === clipId));
  if (trackIndex < 0) return project;
  const track = project.timeline.tracks[trackIndex]!;
  const index = track.clips.findIndex((c) => c.id === clipId);
  const clip = track.clips[index]!;
  if (clip.asset_id === segment.asset_id) return project;
  const win = segmentWindow(segment, false);
  const changed: Clip = { ...clip, asset_id: segment.asset_id, in_us: win.in_us, out_us: win.out_us };
  const end = changed.start_us + Math.round((changed.out_us - changed.in_us) / changed.speed);
  const next = track.clips[index + 1];
  const overlap = next ? Math.max(0, end - next.start_us) : 0;
  const clips = track.clips.map((c, i) => (i === index ? changed : i > index ? { ...c, start_us: c.start_us + overlap } : c));
  const tracks = project.timeline.tracks.map((t, i) => (i === trackIndex ? { ...t, clips } : t));
  const duration = Math.max(project.timeline.duration_us, ...clips.map((c) => c.start_us + Math.round((c.out_us - c.in_us) / c.speed)));
  return { ...project, timeline: { ...project.timeline, tracks, duration_us: duration } };
}

// -- Word timings (voice.align, ADR 0005) ----------------------------------------------------

/** Voiced fragments of a ready paragraph that have no word timings yet. */
export function segmentsWithoutTimings(paragraph: Paragraph): VoiceSegment[] {
  return (paragraph.audio?.segments ?? []).filter((s) => s.asset_id && !s.words && !s.job_id);
}

export const needsTimings = (paragraph: Paragraph, status: VoiceStatus): boolean =>
  status === "ready" && !paragraph.audio?.align_job_id && segmentsWithoutTimings(paragraph).length > 0;

/** A voice.align request for the fragments of a paragraph that have no timings; null if none. */
export function alignJob(project: Project, paragraph: Paragraph, directory: string): Record<string, unknown> | null {
  const items = segmentsWithoutTimings(paragraph).flatMap((s) => {
    const asset = project.assets[s.asset_id!] as { path?: string } | undefined;
    return asset?.path ? [{ id: s.id, path: asset.path, text: s.text, asset_id: s.asset_id }] : [];
  });
  if (!items.length) return null;
  return { directory, language: project.language, paragraph_id: paragraph.id, items };
}

export function markAlignJob(project: Project, paragraphId: string, jobId: string): Project {
  return patchParagraph(project, paragraphId, (p) =>
    p.audio ? { ...p, audio: { ...p.audio, align_job_id: jobId, align_error: null } } : p,
  );
}

interface AlignItem {
  id: string;
  words: WordTiming[];
  match: number;
}

/** Applies a finished voice.align job; timings of re-voiced fragments are dropped. */
export function applyAlignJob(project: Project, job: Job): Project | null {
  const found = findParagraph(project, (p) => p.audio?.align_job_id === job.id);
  if (!found) return null;
  const [, paragraph] = found;
  if (job.status !== "done" || !job.result) {
    return patchParagraph(project, paragraph.id, (p) => ({ ...p, audio: { ...p.audio!, align_job_id: null, align_error: failure(job) } }));
  }
  const sent = new Map(((job.params.items as { id: string; asset_id: string }[] | undefined) ?? []).map((i) => [i.id, i.asset_id]));
  const items = new Map(((job.result.items as AlignItem[] | undefined) ?? []).map((i) => [i.id, i]));
  return patchParagraph(project, paragraph.id, (p) => ({
    ...p,
    audio: {
      ...p.audio!,
      align_job_id: null,
      align_error: null,
      segments: p.audio!.segments.map((s) => {
        const item = items.get(s.id);
        if (!item || sent.get(s.id) !== s.asset_id) return s;
        return { ...s, words: item.words, words_match: item.match };
      }),
    },
  }));
}

export interface TimingProgress {
  /** Voiced fragments in total and how many have word timings. */
  total: number;
  done: number;
}

export function timingProgress(paragraphs: Paragraph[]): TimingProgress {
  const voiced = paragraphs.flatMap((p) => (p.audio?.segments ?? []).filter((s) => s.asset_id));
  return { total: voiced.length, done: voiced.filter((s) => s.words).length };
}
