// Step 5, voice-over: preparing paragraph text for TTS and applying voice.synthesize results.
// The engine only turns fragments of plain text into audio files; what a fragment is, the
// pronunciation dictionary and the project records live here (ADR 0004).

import type {
  AudioAsset,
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
import { newId, scriptOf, withScript } from "./wizard";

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
  const provider = saved.provider === "piper" || saved.provider === "chatterbox" ? saved.provider : "edge";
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

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces whole words and phrases by their pronunciation ("Людовик XIV" → "…Четырнадцатый"). */
export function applyPronunciation(text: string, dictionary: Record<string, string> | undefined): string {
  const entries = Object.entries(dictionary ?? {})
    .filter(([from, to]) => from.trim() && to.trim())
    .sort((a, b) => b[0].length - a[0].length);
  let result = text;
  for (const [from, to] of entries) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(from.trim())}(?![\\p{L}\\p{N}])`, "gu");
    result = result.replace(pattern, to.trim());
  }
  return result;
}

export function sentences(text: string, language: Language): string[] {
  const segmenter = new Intl.Segmenter(language, { granularity: "sentence" });
  return [...segmenter.segment(text)].map((s) => s.segment.trim()).filter(Boolean);
}

export interface Fragment {
  text: string;
  pause_after_us: number;
}

/** Splits a paragraph into voice fragments; [[pause:ms]] always ends a fragment. */
export function splitFragments(text: string, split: VoiceSettings["split"], language: Language): Fragment[] {
  const fragments: Fragment[] = [];
  const parts = text.split(/\[\[pause:(\d+)\]\]/i);
  for (let i = 0; i < parts.length; i += 2) {
    const chunk = stripMarkup(parts[i] ?? "");
    const pause = Number(parts[i + 1] ?? 0) * 1000;
    if (!chunk) {
      const last = fragments.at(-1);
      if (last) last.pause_after_us += pause;
      continue;
    }
    const groups: string[] = [];
    for (const sentence of sentences(chunk, language)) {
      const current = groups.at(-1);
      if (split === "paragraph" && current !== undefined && current.length + 1 + sentence.length <= MAX_FRAGMENT_CHARS) {
        groups[groups.length - 1] = `${current} ${sentence}`;
      } else {
        groups.push(sentence);
      }
    }
    groups.forEach((g, index) => fragments.push({ text: g, pause_after_us: index === groups.length - 1 ? pause : 0 }));
  }
  return fragments;
}

export type VoiceStatus = "none" | "working" | "error" | "stale" | "ready";

export function voiceStatus(paragraph: Paragraph, key: string): VoiceStatus {
  const audio = paragraph.audio;
  if (audio?.job_id || audio?.segments.some((s) => s.job_id)) return "working";
  if (audio?.error) return "error";
  if (!audio?.segments.length || audio.segments.some((s) => !s.asset_id)) return "none";
  if (audio.source_text !== paragraph.text || audio.voice_key !== key) return "stale";
  return "ready";
}

export const audioDurationUs = (audio: ParagraphAudio | null | undefined): number =>
  (audio?.segments ?? []).reduce((sum, s) => sum + s.duration_us + s.pause_after_us, 0);

export interface VoiceJobRequest {
  params: Record<string, unknown>;
  segments: VoiceSegment[];
}

interface Context {
  directory: string;
  language: Language;
  settings: VoiceSettings;
  pronunciation: Record<string, string> | undefined;
  licenseUrl: string | null;
}

const voiceParams = (ctx: Context) => ({
  directory: ctx.directory,
  language: ctx.language,
  voice: {
    provider: ctx.settings.provider,
    voice: ctx.settings.voice,
    speed: ctx.settings.speed,
    ...(ctx.settings.provider === "chatterbox"
      ? { exaggeration: ctx.settings.exaggeration, cfg_weight: ctx.settings.cfg_weight }
      : {}),
  },
  voice_key: voiceKey(ctx.settings),
  license_url: ctx.licenseUrl,
});

/** A voice.synthesize request for the whole paragraph. */
export function paragraphJob(paragraph: Paragraph, ctx: Context): VoiceJobRequest | null {
  const segments: VoiceSegment[] = splitFragments(paragraph.text, ctx.settings.split, ctx.language).map((f) => ({
    id: newId(),
    text: f.text,
    asset_id: null,
    duration_us: 0,
    pause_after_us: f.pause_after_us,
  }));
  if (!segments.length) return null;
  return {
    segments,
    params: {
      ...voiceParams(ctx),
      paragraph_id: paragraph.id,
      source_text: paragraph.text,
      segments,
      items: segments.map((s) => ({ id: s.id, text: applyPronunciation(s.text, ctx.pronunciation) })),
    },
  };
}

/** A voice.synthesize request regenerating one fragment of the paragraph. */
export function segmentJob(paragraph: Paragraph, segment: VoiceSegment, ctx: Context): VoiceJobRequest {
  return {
    segments: [segment],
    params: {
      ...voiceParams(ctx),
      paragraph_id: paragraph.id,
      segment_id: segment.id,
      items: [{ id: segment.id, text: applyPronunciation(segment.text, ctx.pronunciation) }],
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
};

interface ResultItem {
  id: string;
  path: string;
  duration_us: number;
}

function makeAsset(item: ResultItem, text: string, job: Job): AudioAsset {
  const provider = String((job.params.voice as { provider?: string } | undefined)?.provider ?? "");
  const voice = String((job.params.voice as { voice?: string } | undefined)?.voice ?? "");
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
          // New audio: the old word timings no longer apply.
          return { ...s, asset_id: asset.id, duration_us: item.duration_us, job_id: null, error: null, words: null, words_match: null };
        }),
      },
    }));
    return { ...next, assets };
  }
  return null;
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
