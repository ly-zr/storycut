// Google Cloud Text-to-Speech in the web version: the twin of
// engine/storycut_engine/providers/tts/google_cloud.py (ADR 0094). The API allows calls from a
// page (CORS) with an API key. Audio comes as 24 kHz LINEAR16 WAV per request; the pieces are
// joined into one WAV.

import type { Language, TtsVoice } from "../../engine/types";
import { decode, pcmToWav, splitText } from "./geminiTts";
import { ProviderError } from "./llm";
import type { Audio, TtsProvider } from "./tts";

const API = "https://texttospeech.googleapis.com/v1";
const RATE = 24_000;
/** The API takes at most 5000 bytes of text; Cyrillic takes two bytes a letter. */
const MAX_CHARS = 2000;
const RETRY_DELAYS_MS = [5_000, 20_000];
const LOCALES: Record<Language, string> = { en: "en-US", ru: "ru-RU", es: "es-ES", de: "de-DE" };
/** Voice types from the best to the plainest, as they appear in voice names. */
const TIERS = ["Chirp3-HD", "Chirp-HD", "Studio", "Neural2", "Polyglot", "News", "Wavenet", "Standard"];
const TIER_NAMES: Record<string, string> = { "Chirp3-HD": "Chirp 3 HD", "Chirp-HD": "Chirp HD" };

export const tierOf = (name: string): string => TIERS.find((t) => name.includes(`-${t}-`)) ?? "";

/** "Charon · Chirp 3 HD" for "en-US-Chirp3-HD-Charon". */
export function googleDisplayName(name: string, locale: string): string {
  const tier = tierOf(name);
  let rest = name.startsWith(`${locale}-`) ? name.slice(locale.length + 1) : name;
  if (tier && rest.startsWith(`${tier}-`)) rest = rest.slice(tier.length + 1);
  const label = TIER_NAMES[tier] ?? tier;
  return label ? `${rest} · ${label}` : rest;
}

const rank = (name: string) => {
  const index = TIERS.indexOf(tierOf(name));
  return index < 0 ? TIERS.length : index;
};

/** The PCM frames and rate of a WAV answer (finds the "data" chunk); raw PCM as it is. */
export function wavFrames(bytes: Uint8Array): { pcm: Uint8Array; rate: number } {
  const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || text(0) !== "RIFF") return { pcm: bytes, rate: RATE };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let rate = RATE;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = text(at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") rate = view.getUint32(at + 12, true);
    if (id === "data") return { pcm: bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + size)), rate };
    at += 8 + size + (size % 2);
  }
  return { pcm: new Uint8Array(), rate };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function googleCloudTts(fetchFn: typeof fetch, key: () => string | null, delays = RETRY_DELAYS_MS): TtsProvider {
  const cache = new Map<Language, TtsVoice[]>();
  const requireKey = () => {
    const apiKey = key();
    if (!apiKey) throw new ProviderError("google_tts", "no_key", "add the Google Cloud key in Settings → AI providers");
    return apiKey;
  };
  const call = async (path: string, apiKey: string, init: RequestInit = {}, signal?: AbortSignal): Promise<unknown> => {
    const left = [...delays];
    for (;;) {
      let response: Response;
      try {
        response = await fetchFn(`${API}${path}`, {
          ...init,
          headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ProviderError("google_tts", "unavailable", `no answer (${String(error)})`);
      }
      if ([429, 500, 503].includes(response.status) && left.length) {
        await wait(left.shift()!);
        continue;
      }
      if (!response.ok) {
        const kind = response.status === 401 || response.status === 403 ? "auth" : response.status === 429 ? "quota" : response.status === 400 ? "bad_request" : "unavailable";
        throw new ProviderError("google_tts", kind, `HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      }
      return response.json();
    }
  };

  const voices = async (language: Language): Promise<TtsVoice[]> => {
    if (!key() || !LOCALES[language]) return [];
    const cached = cache.get(language);
    if (cached) return cached;
    const locale = LOCALES[language];
    const data = (await call(`/voices?languageCode=${locale}`, requireKey())) as {
      voices?: { name?: string; languageCodes?: string[]; ssmlGender?: string }[];
    };
    const found = (data.voices ?? [])
      .filter((v) => v.name?.startsWith(`${locale}-`) && v.languageCodes?.includes(locale))
      .map((v) => ({
        id: v.name!,
        provider: "google_tts" as const,
        name: googleDisplayName(v.name!, locale),
        language,
        locale,
        gender: v.ssmlGender === "MALE" ? ("male" as const) : v.ssmlGender === "FEMALE" ? ("female" as const) : null,
        quality: null,
        installed: true,
        size_mb: null,
        license_url: null,
      }))
      .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
    cache.set(language, found);
    return found;
  };

  return {
    info: {
      id: "google_tts",
      category: "tts",
      mode: "user_key",
      name: "Google Cloud TTS",
      license: "google-cloud",
      needs_key: true,
      key_url: "https://console.cloud.google.com/apis/library/texttospeech.googleapis.com",
      vram_mb: null,
      languages: ["en", "ru", "es", "de"],
      default_model: null,
    },
    voices,
    async needsDownload() {
      return false;
    },
    async download() {},
    async synthesize(text, voice, speed, signal): Promise<Audio> {
      const apiKey = requireKey();
      const locale = /^([a-z]{2,3}-[A-Z]{2})-/.exec(voice)?.[1];
      if (!locale) throw new ProviderError("google_tts", "bad_request", `unknown voice ${voice}`);
      const audioConfig: Record<string, unknown> = { audioEncoding: "LINEAR16", sampleRateHertz: RATE };
      if (Math.abs(speed - 1) > 0.01) audioConfig.speakingRate = Math.round(Math.min(Math.max(speed, 0.25), 4) * 100) / 100;
      const chunks: Uint8Array[] = [];
      let rate = RATE;
      // Stress marks (U+0301) are dropped: Google's voices do not read them.
      for (const piece of splitText(text.split("́").join(""), MAX_CHARS)) {
        const body = JSON.stringify({ input: { text: piece }, voice: { languageCode: locale, name: voice }, audioConfig });
        const data = (await call("/text:synthesize", apiKey, { method: "POST", body }, signal)) as { audioContent?: string };
        if (!data.audioContent) throw new ProviderError("google_tts", "bad_response", "no audio in the answer");
        const frames = wavFrames(decode(data.audioContent));
        chunks.push(frames.pcm);
        rate = frames.rate;
      }
      const size = chunks.reduce((sum, c) => sum + c.length, 0);
      if (!size) throw new ProviderError("google_tts", "bad_response", "empty audio");
      const pcm = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) {
        pcm.set(c, at);
        at += c.length;
      }
      return { blob: pcmToWav(pcm, rate), ext: "wav", duration_us: Math.round(((size / 2) * 1_000_000) / rate) };
    },
    async health() {
      if (!key()) return { ok: false, message: "no Google Cloud key", models: [] };
      cache.delete("en");
      try {
        const found = await voices("en");
        return { ok: true, message: `${found.length} English voices`, models: [] };
      } catch (error) {
        if (error instanceof ProviderError) return { ok: false, message: `${error.kind}: ${error.detail}`, models: [] };
        throw error;
      }
    },
  };
}
