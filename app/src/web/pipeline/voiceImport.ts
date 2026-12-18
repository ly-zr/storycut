// Importing a ready voice-over in the web engine (voice.import, ADR 0074). Mirrors
// engine/storycut_engine/pipeline/voice_import.py: same params and result. The audio is decoded
// once at 24 kHz mono; Groq Whisper hears it in pieces of about 5 minutes (its upload limit is
// 25 MB), cut at the quietest moment near each boundary; each paragraph becomes its own WAV.

import { encodeWav } from "../../motion/sound/sound";
import { CancelledError, type JobHandler } from "../jobQueue";
import type { KeyValueStore } from "../storage";
import { mediaKey } from "./media";
import { alignWords, groqTranscribe, STT_MODEL, type RecognizedWord, type WordTiming } from "./voice";

export const IMPORT_DIR = "generated/voice/imported";
export const IMPORT_RATE = 24_000;
const MIN_WORDS = 40;
const MAX_WORDS = 90;
const PAUSE_US = 700_000;
/** Seconds of audio Groq hears at once: 5 minutes of 16-bit 24 kHz mono is 14.4 MB. */
const PIECE_S = 300;
/** How far from a piece boundary the quietest moment is looked for. */
const SEARCH_S = 10;
const SENTENCE_END = /[.!?…]["'»”)]*$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface ImportParagraph {
  id: string;
  text: string;
}

export interface ImportPart {
  id: string | null;
  text: string;
  start_us: number;
  end_us: number;
  words: WordTiming[];
  match: number;
  path?: string;
  duration_us?: number;
}

/** Recognized words grouped into paragraphs: whole sentences, 40–90 words, broken at pauses. */
export function paragraphsFromWords(recognized: RecognizedWord[]): RecognizedWord[][] {
  const sentences: RecognizedWord[][] = [[]];
  for (const word of recognized) {
    sentences.at(-1)!.push(word);
    if (SENTENCE_END.test(word.text)) sentences.push([]);
  }
  const whole = sentences.filter((s) => s.length);
  const paragraphs: RecognizedWord[][] = [];
  let current: RecognizedWord[] = [];
  for (const [index, sentence] of whole.entries()) {
    current.push(...sentence);
    const following = whole[index + 1];
    if (!following) break;
    const pause = following[0]!.start_us - sentence.at(-1)!.end_us;
    const longEnough = current.length >= MIN_WORDS && pause >= PAUSE_US;
    if (longEnough || (current.length + following.length > MAX_WORDS && current.length >= MIN_WORDS / 2)) {
      paragraphs.push(current);
      current = [];
    }
  }
  if (current.length) paragraphs.push(current);
  return paragraphs;
}

/** Paragraph texts with their audio spans and word timings from the span start. */
export function planParts(recognized: RecognizedWord[], paragraphs: ImportParagraph[], durationUs: number): ImportPart[] {
  if (!recognized.length) throw new Error("no speech was recognized in the audio");
  let spans: [string | null, string, WordTiming[], number][];
  if (paragraphs.length) {
    const owners = paragraphs.flatMap((p, i) => (p.text.match(/\S+/g) ?? []).map(() => i));
    const [words, match] = alignWords(paragraphs.map((p) => p.text).join("\n"), recognized);
    const grouped: WordTiming[][] = paragraphs.map(() => []);
    words.forEach((w, i) => grouped[owners[i]!]!.push(w));
    spans = paragraphs.map((p, i) => [p.id, p.text, grouped[i]!, match]);
  } else {
    spans = paragraphsFromWords(recognized).map((group) => [
      null,
      group.map((w) => w.text).join(" ").trim(),
      group.map((w) => ({ text: w.text, start_us: w.start_us, end_us: w.end_us })),
      1,
    ]);
  }
  const endOfAudio = Math.max(durationUs, recognized.at(-1)!.end_us);
  const cuts = [0];
  for (let i = 0; i + 1 < spans.length; i++) {
    const before = spans[i]![2];
    const after = spans[i + 1]![2];
    const last = before.length ? before.at(-1)!.end_us : cuts.at(-1)!;
    const first = after.length ? after[0]!.start_us : last;
    cuts.push(Math.max(cuts.at(-1)!, Math.floor((last + Math.max(last, first)) / 2)));
  }
  cuts.push(endOfAudio);
  return spans.map(([id, text, words, match], i) => {
    const start = cuts[i]!;
    const end = Math.max(start, cuts[i + 1]!);
    const clamp = (t: number) => Math.min(Math.max(0, t - start), end - start);
    return {
      id,
      text,
      start_us: start,
      end_us: end,
      words: words.map((w) => ({ text: w.text, start_us: clamp(w.start_us), end_us: clamp(w.end_us) })),
      match: Math.round(match * 1000) / 1000,
    };
  });
}

/** Sample indexes where the audio is cut into pieces for recognition: the quietest 50 ms near each boundary. */
export function pieceBoundaries(samples: Float32Array, rate: number, pieceS = PIECE_S): number[] {
  const out: number[] = [];
  const window = Math.round(rate * 0.05);
  for (let target = pieceS * rate; target < samples.length - rate; target += pieceS * rate) {
    const from = Math.max(out.at(-1) ?? 0, target - SEARCH_S * rate);
    const to = Math.min(samples.length - window, target + SEARCH_S * rate);
    let best = target;
    let quietest = Infinity;
    for (let at = from; at < to; at += window) {
      let energy = 0;
      for (let i = at; i < at + window; i++) energy += samples[i]! * samples[i]!;
      if (energy < quietest) {
        quietest = energy;
        best = at + Math.floor(window / 2);
      }
    }
    out.push(best);
  }
  return out;
}

export type AudioDecoder = (blob: Blob, rate: number) => Promise<Float32Array>;

/** The page's own decoder: mono samples at `rate`. */
export const pageDecoder: AudioDecoder = async (blob, rate) => {
  const context = new OfflineAudioContext(1, 1, rate);
  const buffer = await context.decodeAudioData(await blob.arrayBuffer());
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const channel = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += channel[i]! / buffer.numberOfChannels;
  }
  return out;
};

function paragraphsOf(value: unknown): ImportParagraph[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 5000) throw new Error("paragraphs: up to 5000 expected");
  return value.map((v) => {
    const p = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    const id = String(p.id ?? "");
    const text = String(p.text ?? "");
    if (!ID.test(id)) throw new Error("paragraph id: invalid");
    if (!text || text.length > 5000) throw new Error("paragraph text: 1–5000 characters");
    return { id, text };
  });
}

export function voiceImportHandler(
  store: KeyValueStore,
  fetchFn: typeof fetch,
  groqKey: () => string | null,
  projectIdOf: (directory: string) => string,
  decode: AudioDecoder = pageDecoder,
): JobHandler {
  return async (ctx) => {
    const params = ctx.params;
    const projectId = projectIdOf(String(params.directory ?? ""));
    const language = String(params.language ?? "");
    if (!/^(en|ru|es|de)$/.test(language)) throw new Error("language: en, ru, es or de");
    const path = String(params.path ?? "");
    if (!path || path.split("/").some((part) => part === ".." || part === "")) throw new Error(`path is outside the project: ${path}`);
    const paragraphs = paragraphsOf(params.paragraphs);
    const key = groqKey();
    if (!key) throw new Error("no Groq API key (Settings → AI providers): it is needed to recognize the voice-over");
    const source = await store.get<Blob>("media", mediaKey(projectId, path));
    if (!source) throw new Error(`audio file not found: ${path}`);

    ctx.progress(0.02, "decoding");
    const samples = await decode(source, IMPORT_RATE);
    const durationUs = Math.round((samples.length / IMPORT_RATE) * 1e6);
    const bounds = [0, ...pieceBoundaries(samples, IMPORT_RATE), samples.length];
    const prompt = paragraphs.map((p) => p.text).join(" ").slice(0, 800) || null;
    const recognized: RecognizedWord[] = [];
    for (let i = 0; i + 1 < bounds.length; i++) {
      ctx.progress(0.05 + (0.8 * i) / (bounds.length - 1), `${i + 1}/${bounds.length - 1} · Groq ${STT_MODEL}`);
      const piece = samples.subarray(bounds[i]!, bounds[i + 1]!);
      const wav = new Blob([encodeWav(piece, IMPORT_RATE)], { type: "audio/wav" });
      const offset = Math.round((bounds[i]! / IMPORT_RATE) * 1e6);
      const heard = await groqTranscribe(fetchFn, key, wav, `piece_${i}.wav`, language, i === 0 ? prompt : null, ctx.signal);
      if (ctx.signal.aborted) throw new CancelledError();
      for (const w of heard) recognized.push({ text: w.text, start_us: w.start_us + offset, end_us: w.end_us + offset });
    }
    const parts = planParts(recognized, paragraphs, durationUs);
    ctx.progress(0.9, `${parts.length} paragraph(s)`);
    const stem = ctx.jobId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
    for (const [index, part] of parts.entries()) {
      const from = Math.round((part.start_us / 1e6) * IMPORT_RATE);
      const to = Math.min(samples.length, Math.round((part.end_us / 1e6) * IMPORT_RATE));
      const file = `${IMPORT_DIR}/${stem}_${String(index).padStart(4, "0")}.wav`;
      await store.put("media", mediaKey(projectId, file), new Blob([encodeWav(samples.slice(from, to), IMPORT_RATE)], { type: "audio/wav" }));
      part.path = file;
      part.duration_us = part.end_us - part.start_us;
    }
    ctx.progress(1, `${parts.length} paragraph(s)`);
    return { duration_us: parts.at(-1)!.end_us, parts };
  };
}
