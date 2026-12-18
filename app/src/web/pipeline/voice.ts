// Step 5 of the web engine: voice-over (voice.synthesize / voice.download) and word timings
// (voice.align). Mirrors engine/storycut_engine/pipeline/voice.py and align.py: same params
// and results. Audio files go into the "media" collection under the project id, at the same
// paths as on disk (generated/voice/...). Recognition uses Groq Whisper (the Groq key).

import { reportWorker, workerLabel } from "../providers/limits";
import type { Language, VoiceProviderId } from "../../engine/types";
import { CancelledError, type JobHandler } from "../jobQueue";
import { classify, ProviderError } from "../providers/llm";
import { pyRound } from "../providers/media";
import type { TtsProvider } from "../providers/tts";
import type { KeyValueStore } from "../storage";
import { SequenceMatcher } from "./difflib";
import { mediaKey } from "./media";

export const VOICE_DIR = "generated/voice";
const ID = /^[A-Za-z0-9_-]{1,64}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function toItems(value: unknown, fields: string[]): Obj[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 300) throw new Error("items: 1–300 expected");
  return value.map((v) => {
    const item = isObj(v) ? v : {};
    if (!ID.test(String(item.id ?? ""))) throw new Error("item id: invalid");
    const text = String(item.text ?? "");
    if (!text || text.length > 5000) throw new Error("item text: 1–5000 characters");
    for (const field of fields) if (!item[field]) throw new Error(`item ${field}: required`);
    return item;
  });
}

function providerOf(providers: Map<VoiceProviderId, TtsProvider>, id: unknown): TtsProvider {
  const provider = providers.get(String(id) as VoiceProviderId);
  if (!provider) throw new Error(`unknown voice provider: ${String(id)}`);
  return provider;
}

const rethrowIfCancelled = (signal: AbortSignal) => {
  if (signal.aborted) throw new CancelledError();
};

// -- synthesis ------------------------------------------------------------------------------
interface ItemVoice {
  provider: string;
  voice: string;
  speed: number;
  exaggeration?: number;
  cfg_weight?: number;
}

function voiceOf(value: unknown): ItemVoice {
  const settings = isObj(value) ? value : {};
  const voice = String(settings.voice ?? "");
  if (!voice) throw new Error("voice: required");
  const speed = Number(settings.speed ?? 1);
  if (!(speed >= 0.5 && speed <= 2)) throw new Error("speed: 0.5–2");
  const style = (key: string) => (typeof settings[key] === "number" ? (settings[key] as number) : undefined);
  return { provider: String(settings.provider ?? ""), voice, speed, exaggeration: style("exaggeration"), cfg_weight: style("cfg_weight") };
}

interface Written extends Obj {
  id: string;
  path: string;
  duration_us: number;
  format: string;
}

export function voiceHandlers(
  providers: Map<VoiceProviderId, TtsProvider>,
  store: KeyValueStore,
  projectIdOf: (directory: string) => string,
): Record<string, JobHandler> {
  const synthesize: JobHandler = async (ctx) => {
    const params = ctx.params;
    const projectId = projectIdOf(String(params.directory ?? ""));
    const items = toItems(params.items, []);
    const language = /^(en|ru|es|de)$/.test(String(params.language ?? "")) ? String(params.language) : undefined;
    // A fragment may carry its own voice: a role from [[voice:…]] markup (ADR 0039).
    const settingsOf = new Map(items.map((i) => [String(i.id), voiceOf(isObj(i.voice) ? i.voice : params.voice)]));
    const used = new Map<string, { provider: TtsProvider; voice: string }>();
    for (const s of settingsOf.values()) used.set(`${s.provider}|${s.voice}`, { provider: providerOf(providers, s.provider), voice: s.voice });

    const pending: { provider: TtsProvider; voice: string }[] = [];
    for (const u of used.values()) if (await u.provider.needsDownload(u.voice)) pending.push(u);
    for (const [index, u] of pending.entries()) {
      const share = 0.3 / pending.length;
      await u.provider.download(u.voice, (f, m) => ctx.progress((index + f) * share, m));
    }
    // Fragments already written before a reload are not synthesized again.
    const done: Record<string, Written> = { ...((ctx.checkpoint?.done as Record<string, Written>) ?? {}) };
    const total = items.length;
    for (const [index, item] of items.entries()) {
      const id = String(item.id);
      const previous = done[id];
      if (previous && (await store.keys("media", mediaKey(projectId, previous.path))).length) continue;
      ctx.progress(0.3 + (0.7 * index) / total, `fragment ${index + 1}/${total}`);
      const settings = settingsOf.get(id)!;
      const { provider } = used.get(`${settings.provider}|${settings.voice}`)!;
      reportWorker(ctx.signal, workerLabel(provider.info.name, settings.voice));
      let audio;
      try {
        audio = await provider.synthesize(String(item.text), settings.voice, settings.speed, ctx.signal, {
          language: language as Language | undefined,
          exaggeration: settings.exaggeration,
          cfg_weight: settings.cfg_weight,
        });
      } catch (error) {
        rethrowIfCancelled(ctx.signal);
        throw error;
      }
      rethrowIfCancelled(ctx.signal);
      const path = `${VOICE_DIR}/${ctx.jobId.slice(0, 12)}_${id}.${audio.ext}`;
      await store.put("media", mediaKey(projectId, path), audio.blob);
      done[id] = { id, path, duration_us: audio.duration_us, format: audio.ext, provider: provider.info.id, voice: settings.voice };
      await ctx.saveCheckpoint({ done });
    }
    ctx.progress(1, `${total} fragment(s)`);
    const main = voiceOf(params.voice);
    return { items: items.map((i) => done[String(i.id)]!), provider: main.provider, voice: main.voice };
  };

  const download: JobHandler = async (ctx) => {
    const provider = providerOf(providers, ctx.params.provider);
    const voice = String(ctx.params.voice ?? "");
    if (!voice) throw new Error("voice: required");
    if (await provider.needsDownload(voice)) await provider.download(voice, (f, m) => ctx.progress(f, m));
    return { provider: provider.info.id, voice };
  };

  return { "voice.synthesize": synthesize, "voice.download": download };
}

// -- word alignment -------------------------------------------------------------------------
export interface RecognizedWord {
  text: string;
  start_us: number;
  end_us: number;
}

export interface WordTiming {
  text: string;
  start_us: number;
  end_us: number;
}

/** Python's re.sub(r"[\W_]+", "", word.lower()) with ё = е. */
export function normalize(word: string): string {
  return word.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Splits [start, end] between words in proportion to their length. */
function spread(words: string[], startUs: number, endUs: number): [number, number][] {
  const weights = words.map((w) => Math.max(1, normalize(w).length || 1));
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, endUs - startUs);
  const out: [number, number][] = [];
  let at = startUs;
  weights.forEach((weight, index) => {
    const next = index === words.length - 1 ? endUs : at + pyRound((span * weight) / total);
    out.push([at, next]);
    at = next;
  });
  return out;
}

/** Timings for every word of `text`; returns the words and the share matched exactly. */
export function alignWords(text: string, recognized: RecognizedWord[]): [WordTiming[], number] {
  const script = text.match(/\S+/g) ?? [];
  if (!script.length) return [[], 1];
  if (!recognized.length) return [[], 0];
  const keys = script.map(normalize);
  const heard = recognized.map((w) => normalize(w.text));
  const times: ([number, number] | null)[] = script.map(() => null);
  let matched = 0;
  for (const [tag, i1, i2, j1, j2] of new SequenceMatcher(keys, heard).opcodes()) {
    if (tag === "equal") {
      for (let offset = 0; offset < i2 - i1; offset++) {
        const word = recognized[j1 + offset]!;
        times[i1 + offset] = [word.start_us, word.end_us];
      }
      matched += i2 - i1;
    } else if (tag === "replace") {
      const spans = spread(script.slice(i1, i2), recognized[j1]!.start_us, recognized[j2 - 1]!.end_us);
      spans.forEach((span, k) => (times[i1 + k] = span));
    }
    // "delete" (not heard) is interpolated below; "insert" (heard, not written) is dropped.
  }

  // Fill runs of unheard words between their neighbours' times.
  const endOfAudio = recognized[recognized.length - 1]!.end_us;
  let index = 0;
  while (index < script.length) {
    if (times[index]) {
      index++;
      continue;
    }
    let runEnd = index;
    while (runEnd < script.length && !times[runEnd]) runEnd++;
    const before = index > 0 && times[index - 1] ? times[index - 1]![1] : 0;
    const after = runEnd < script.length && times[runEnd] ? times[runEnd]![0] : endOfAudio;
    spread(script.slice(index, runEnd), before, Math.max(before, after)).forEach((span, k) => (times[index + k] = span));
    index = runEnd;
  }

  const words: WordTiming[] = [];
  let lastEnd = 0;
  script.forEach((word, i) => {
    const span = times[i]!;
    const start = Math.max(span[0], lastEnd);
    const end = Math.max(span[1], start);
    words.push({ text: word, start_us: start, end_us: end });
    lastEnd = end;
  });
  return [words, matched / script.length];
}

// -- Groq Whisper ---------------------------------------------------------------------------
const GROQ_STT = "https://api.groq.com/openai/v1/audio/transcriptions";
export const STT_MODEL = "whisper-large-v3-turbo";

export async function groqTranscribe(
  fetchFn: typeof fetch,
  key: string | null,
  audio: Blob,
  fileName: string,
  language: string,
  prompt: string | null,
  signal?: AbortSignal,
): Promise<RecognizedWord[]> {
  if (!key) throw new ProviderError("groq-whisper", "no_key", "no Groq API key (Settings → AI providers)");
  const form = new FormData();
  form.append("model", STT_MODEL);
  form.append("language", language);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("temperature", "0");
  if (prompt) form.append("prompt", prompt.slice(0, 800));
  form.append("file", audio, fileName);
  let response: Response;
  try {
    response = await fetchFn(GROQ_STT, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal });
  } catch (error) {
    if (signal?.aborted) throw new CancelledError();
    throw new ProviderError("groq-whisper", "unavailable", `network error: ${String(error)}`);
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 300);
    throw new ProviderError("groq-whisper", classify(response.status), `HTTP ${response.status}: ${text}`);
  }
  try {
    const data = (await response.json()) as { words?: { word?: unknown; start: number; end: number }[] };
    return (data.words ?? [])
      .filter((w) => String(w.word ?? "").trim())
      .map((w) => ({ text: String(w.word).trim(), start_us: Math.round(w.start * 1e6), end_us: Math.round(w.end * 1e6) }));
  } catch (error) {
    throw new ProviderError("groq-whisper", "bad_response", String(error));
  }
}

export function alignHandler(
  store: KeyValueStore,
  fetchFn: typeof fetch,
  groqKey: () => string | null,
  projectIdOf: (directory: string) => string,
): JobHandler {
  return async (ctx) => {
    const params = ctx.params;
    const projectId = projectIdOf(String(params.directory ?? ""));
    const language = String(params.language ?? "");
    if (!/^(en|ru|es|de)$/.test(language)) throw new Error("language: en, ru, es or de");
    const items = toItems(params.items, ["path"]);
    const key = groqKey();
    if (!key) throw new Error("no Groq API key (Settings → AI providers)");
    const done: Record<string, Obj> = { ...((ctx.checkpoint?.done as Record<string, Obj>) ?? {}) };
    const total = items.length;
    for (const [index, item] of items.entries()) {
      const id = String(item.id);
      if (id in done) continue;
      const path = String(item.path);
      if (path.split("/").some((part) => part === ".." || part === "")) throw new Error(`path is outside the project: ${path}`);
      const audio = await store.get<Blob>("media", mediaKey(projectId, path));
      if (!audio) throw new Error(`audio file not found: ${path}`);
      ctx.progress(index / total, `${index + 1}/${total} · Groq ${STT_MODEL}`);
      const text = String(item.text ?? "");
      const recognized = await groqTranscribe(fetchFn, key, audio, path.split("/").pop()!, language, text, ctx.signal);
      rethrowIfCancelled(ctx.signal);
      // Empty text: plain transcription (subtitles of a voice clip without script text, ADR 0126).
      const [words, match] = text.trim()
        ? alignWords(text, recognized)
        : [recognized.filter((w) => w.text.trim()).map((w) => ({ text: w.text, start_us: w.start_us, end_us: w.end_us })), 1];
      done[id] = { id, words, match: Math.round(match * 1000) / 1000 };
      await ctx.saveCheckpoint({ done });
    }
    ctx.progress(1, `${total} fragment(s)`);
    return { items: items.map((i) => done[String(i.id)]!) };
  };
}
