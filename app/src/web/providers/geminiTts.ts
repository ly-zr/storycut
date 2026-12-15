// Gemini TTS in the web version: the twin of engine/storycut_engine/providers/tts/gemini.py.
// Google's API allows calls from a page (CORS), with the same key as the Gemini text provider.
// The answer is raw 16-bit PCM, 24 kHz mono, wrapped here into a WAV file.

import type { Language } from "../../engine/types";
import { ProviderError } from "./llm";
import type { Audio, TtsProvider } from "./tts";

const API = "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_TTS_MODEL = "gemini-2.5-flash-preview-tts";
const RATE = 24_000;
const MAX_CHARS = 1500;
const RETRY_DELAYS_MS = [10_000, 30_000, 60_000];
const LOCALES: Record<Language, string> = { en: "en-US", ru: "ru-RU", es: "es-ES", de: "de-DE" };

export const GEMINI_VOICES: Record<string, "male" | "female"> = {
  Zephyr: "female", Puck: "male", Charon: "male", Kore: "female", Fenrir: "male", Leda: "female",
  Orus: "male", Aoede: "female", Callirrhoe: "female", Autonoe: "female", Enceladus: "male",
  Iapetus: "male", Umbriel: "male", Algieba: "male", Despina: "female", Erinome: "female",
  Algenib: "male", Rasalgethi: "male", Laomedeia: "female", Achernar: "female", Alnilam: "male",
  Schedar: "male", Gacrux: "female", Pulcherrima: "female", Achird: "male", Zubenelgenubi: "male",
  Vindemiatrix: "female", Sadachbia: "male", Sadaltager: "male", Sulafat: "female",
};

/** The text with a spoken instruction about the pace (the API has no speed field). */
export function pacePrompt(text: string, speed: number): string {
  if (speed >= 1.15) return `Read aloud at a brisk pace: ${text}`;
  if (speed > 1.02) return `Read aloud slightly faster than usual: ${text}`;
  if (speed <= 0.85) return `Read aloud slowly and calmly: ${text}`;
  if (speed < 0.98) return `Read aloud slightly slower than usual: ${text}`;
  return `Read aloud in a calm documentary narrator voice: ${text}`;
}

/** Pieces of at most `limit` characters, cut between sentences where possible. */
export function splitText(text: string, limit = MAX_CHARS): string[] {
  const pieces: string[] = [];
  let current = "";
  for (let sentence of text.trim().split(/(?<=[.!?…])\s+/)) {
    while (sentence.length > limit) {
      let cut = sentence.lastIndexOf(" ", limit);
      if (cut <= 0) cut = limit;
      if (current) pieces.push(current);
      current = "";
      pieces.push(sentence.slice(0, cut).trim());
      sentence = sentence.slice(cut).trim();
    }
    if (current && current.length + 1 + sentence.length > limit) {
      pieces.push(current);
      current = sentence;
    } else current = `${current} ${sentence}`.trim();
  }
  if (current) pieces.push(current);
  return pieces.filter(Boolean);
}

export function pcmToWav(pcm: Uint8Array, rate = RATE): Blob {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm.length, true);
  return new Blob([header, pcm as BlobPart], { type: "audio/wav" });
}

export function decode(base64: string): Uint8Array {
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function geminiTts(fetchFn: typeof fetch, key: () => string | null, delays = RETRY_DELAYS_MS): TtsProvider {
  const speak = async (apiKey: string, text: string, voice: string, signal?: AbortSignal) => {
    const body = JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    });
    const left = [...delays];
    for (;;) {
      let response: Response;
      try {
        response = await fetchFn(`${API}/models/${GEMINI_TTS_MODEL}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          body,
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ProviderError("gemini_tts", "unavailable", `no answer (${String(error)})`);
      }
      if ([429, 500, 503].includes(response.status) && left.length) {
        await wait(left.shift()!);
        continue;
      }
      if (!response.ok) {
        const kind = response.status === 401 || response.status === 403 ? "auth" : response.status === 429 ? "quota" : "unavailable";
        throw new ProviderError("gemini_tts", kind, `HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      }
      const data = (await response.json()) as {
        candidates?: { content?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] } }[];
      };
      const part = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!part?.data) throw new ProviderError("gemini_tts", "bad_response", "no audio in the answer");
      const rate = Number(/rate=(\d+)/.exec(part.mimeType ?? "")?.[1] ?? RATE);
      return { pcm: decode(part.data), rate };
    }
  };

  return {
    info: {
      id: "gemini_tts",
      category: "tts",
      mode: "free_api",
      name: "Gemini TTS",
      license: "gemini",
      needs_key: true,
      key_url: "https://aistudio.google.com/apikey",
      vram_mb: null,
      languages: ["en", "ru", "es", "de"],
      default_model: GEMINI_TTS_MODEL,
      key_name: "gemini",
    },
    async voices(language: Language) {
      return Object.entries(GEMINI_VOICES).map(([name, gender]) => ({
        id: name,
        provider: "gemini_tts" as const,
        name,
        language,
        locale: LOCALES[language],
        gender,
        quality: null,
        installed: true,
        size_mb: null,
        license_url: null,
      }));
    },
    async needsDownload() {
      return false;
    },
    async download() {},
    async synthesize(text, voice, speed, signal): Promise<Audio> {
      const apiKey = key();
      if (!apiKey) throw new ProviderError("gemini_tts", "no_key", "add the Gemini key in Settings → AI providers");
      if (!(voice in GEMINI_VOICES)) throw new ProviderError("gemini_tts", "bad_request", `unknown voice ${voice}`);
      const chunks: Uint8Array[] = [];
      let rate = RATE;
      for (const piece of splitText(text.split("́").join(""))) {
        const result = await speak(apiKey, pacePrompt(piece, speed), voice, signal);
        chunks.push(result.pcm);
        rate = result.rate;
      }
      const size = chunks.reduce((sum, c) => sum + c.length, 0);
      if (!size) throw new ProviderError("gemini_tts", "bad_response", "empty audio");
      const pcm = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) {
        pcm.set(c, at);
        at += c.length;
      }
      return { blob: pcmToWav(pcm, rate), ext: "wav", duration_us: Math.round(((size / 2) * 1_000_000) / rate) };
    },
    async health() {
      const ok = Boolean(key());
      return { ok, message: ok ? `${Object.keys(GEMINI_VOICES).length} voices` : "no Gemini key", models: [GEMINI_TTS_MODEL] };
    },
  };
}
