// Local voice servers in the web version: the TypeScript twins of
// engine/storycut_engine/providers/tts/chatterbox.py and kokoro.py (ADR 0079).
//
// The page talks to the server on the user's own computer (http://127.0.0.1:…). Both servers
// allow any origin (CORS "*"); the browser may ask once for access to the local network. The
// browser cannot start programs: the user runs the server's start script themselves.

import type { HealthStatus, Language, ProviderInfo, TtsVoice } from "../../engine/types";
import { ProviderError, type ErrorKind } from "./llm";
import { TTS_LANGUAGES, wavDurationUs, type SynthOptions, type TtsProvider } from "./tts";

/** The user's settings of a local server, or null while it is disabled. */
export type LocalOptions = () => { base_url?: string } | null;

/** Fields every voice of a local server shares: nothing to download. */
const LOCAL_VOICE: Pick<TtsVoice, "gender" | "quality" | "installed" | "size_mb" | "license_url"> = { gender: null, quality: null, installed: true, size_mb: null, license_url: null };

const LOCALES: Record<string, string> = { en: "en-US", ru: "ru-RU", es: "es-ES", de: "de-DE" };

function statusKind(status: number): ErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "quota";
  if (status >= 500) return "unavailable";
  return "bad_request";
}

async function wavAudio(provider: string, response: Response) {
  const buffer = await response.arrayBuffer();
  const duration = wavDurationUs(buffer);
  if (!duration) throw new ProviderError(provider, "bad_response", "empty or not a WAV file");
  return { blob: new Blob([buffer], { type: "audio/wav" }), ext: "wav" as const, duration_us: duration };
}

function base(options: LocalOptions, fallback: string): string {
  return ((options()?.base_url ?? "").trim() || fallback).replace(/\/+$/, "");
}

async function call(provider: string, url: string, hint: string, fetchFn: typeof fetch, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ProviderError(provider, "unavailable", `no server at ${new URL(url).origin} (${reason}); ${hint}`);
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 300);
    throw new ProviderError(provider, response.status === 503 ? "unavailable" : statusKind(response.status), text || `HTTP ${response.status}`);
  }
  return response;
}

// -- Chatterbox -----------------------------------------------------------------------------
export const CHATTERBOX_URL = "http://127.0.0.1:8004";
const CHATTERBOX_HINT = "start Chatterbox-TTS-Server (start.bat in its folder) and choose the multilingual model";
const CHUNK_CHARS = 240;

/** "anna_reading-2.wav" → "Anna Reading 2". */
export function chatterboxName(filename: string): string {
  const stem = filename.replace(/\.[^.]+$/, "");
  const words = stem.split(/[_\-\s]+/).filter(Boolean);
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ") || filename;
}

export function chatterbox(fetchFn: typeof fetch, options: LocalOptions): TtsProvider {
  const info: ProviderInfo = {
    id: "chatterbox",
    category: "tts",
    mode: "local",
    name: "Chatterbox Multilingual",
    license: "Chatterbox",
    needs_key: false,
    key_url: "https://github.com/devnen/Chatterbox-TTS-Server",
    vram_mb: 4096,
    languages: TTS_LANGUAGES,
    default_model: null,
  };
  const url = (path: string) => `${base(options, CHATTERBOX_URL)}${path}`;
  const json = async (path: string): Promise<unknown> => {
    const response = await call("chatterbox", url(path), CHATTERBOX_HINT, fetchFn);
    try {
      return await response.json();
    } catch {
      throw new ProviderError("chatterbox", "bad_response", `${path}: not JSON`);
    }
  };
  const modelInfo = async () => {
    const data = await json("/api/model-info");
    return (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  };

  return {
    info,
    async voices(language: Language) {
      if (options() === null) return [];
      const [predefined, references] = await Promise.all([json("/get_predefined_voices"), json("/get_reference_files")]);
      const locale = LOCALES[language] ?? language;
      const result: TtsVoice[] = [];
      for (const name of Array.isArray(references) ? references : []) {
        if (typeof name === "string" && name) {
          result.push({ ...LOCAL_VOICE, id: `c:${name}`, provider: "chatterbox", name: chatterboxName(name), language, locale, cloned: true });
        }
      }
      for (const item of Array.isArray(predefined) ? predefined : []) {
        const filename = item && typeof item === "object" ? String((item as Record<string, unknown>).filename ?? "") : "";
        if (!filename) continue;
        const shown = String((item as Record<string, unknown>).display_name ?? "") || chatterboxName(filename);
        result.push({ ...LOCAL_VOICE, id: `p:${filename}`, provider: "chatterbox", name: shown, language, locale });
      }
      return result;
    },
    async needsDownload() {
      return false;
    },
    async download() {},
    async synthesize(text, voice, speed, signal, extra?: SynthOptions) {
      const cloned = voice.startsWith("c:");
      if (!cloned && !voice.startsWith("p:")) throw new ProviderError("chatterbox", "bad_request", `unknown Chatterbox voice: ${voice}`);
      const language = extra?.language ?? "en";
      if (language !== "en") {
        const model = await modelInfo();
        if (Object.keys(model).length && !model.supports_multilingual) {
          throw new ProviderError("chatterbox", "bad_request", "the server has the English model loaded: choose “Multilingual” in the Chatterbox server");
        }
      }
      const body: Record<string, unknown> = {
        text,
        voice_mode: cloned ? "clone" : "predefined",
        output_format: "wav",
        split_text: true,
        chunk_size: CHUNK_CHARS,
        speed_factor: Math.round(speed * 1000) / 1000,
        language,
        exaggeration: Math.min(2, Math.max(0.25, extra?.exaggeration ?? 0.5)),
        cfg_weight: Math.min(1, Math.max(0.2, extra?.cfg_weight ?? 0.5)),
      };
      body[cloned ? "reference_audio_filename" : "predefined_voice_id"] = voice.slice(2);
      const response = await call("chatterbox", url("/tts"), CHATTERBOX_HINT, fetchFn, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      return wavAudio("chatterbox", response);
    },
    async health(): Promise<HealthStatus> {
      const model = await modelInfo();
      if (!model.loaded) return { ok: false, message: `the model is not loaded yet; ${CHATTERBOX_HINT}`, models: [] };
      const kind = String(model.type ?? "");
      if (!model.supports_multilingual) {
        return { ok: false, message: `the ${kind || "English"} model is loaded: choose Multilingual in the Chatterbox server`, models: [] };
      }
      return { ok: true, message: [kind, String(model.device ?? "")].filter(Boolean).join(" · "), models: [] };
    },
  };
}

// -- Kokoro ---------------------------------------------------------------------------------
export const KOKORO_URL = "http://127.0.0.1:8880";
const KOKORO_HINT = "start Kokoro-FastAPI (start-gpu.ps1 or start-cpu.ps1 in its folder)";
const KOKORO_PREFIXES: Record<string, [Language, string, string]> = {
  a: ["en", "en-US", "a"],
  b: ["en", "en-GB", "b"],
  e: ["es", "es-ES", "e"],
};

/** [language, locale, lang_code] of a Kokoro voice id ("af_heart"), or null. */
export function kokoroLanguage(voice: string): [Language, string, string] | null {
  return voice.length > 3 && voice[2] === "_" ? (KOKORO_PREFIXES[voice[0]!.toLowerCase()] ?? null) : null;
}

/** "af_heart" → "Heart"; a blend stays as it is. */
export function kokoroName(voice: string): string {
  if (voice.includes("+") || !voice.includes("_")) return voice;
  return voice
    .split("_")
    .slice(1)
    .join(" ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function kokoro(fetchFn: typeof fetch, options: LocalOptions): TtsProvider {
  const info: ProviderInfo = {
    id: "kokoro",
    category: "tts",
    mode: "local",
    name: "Kokoro (English, Spanish)",
    license: "Apache-2.0",
    needs_key: false,
    key_url: "https://github.com/remsky/Kokoro-FastAPI",
    vram_mb: 1024,
    languages: ["en", "es"],
    default_model: null,
  };
  const url = (path: string) => `${base(options, KOKORO_URL)}${path}`;
  const voiceIds = async (): Promise<string[]> => {
    const response = await call("kokoro", url("/v1/audio/voices"), KOKORO_HINT, fetchFn);
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ProviderError("kokoro", "bad_response", "voices: not JSON");
    }
    const items = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).voices : data;
    const out: string[] = [];
    for (const item of Array.isArray(items) ? items : []) {
      const name = typeof item === "string" ? item : item && typeof item === "object" ? ((item as Record<string, unknown>).id ?? (item as Record<string, unknown>).name) : null;
      if (typeof name === "string" && name) out.push(name);
    }
    return out;
  };

  return {
    info,
    async voices(language: Language) {
      if (options() === null || (language !== "en" && language !== "es")) return [];
      const result: TtsVoice[] = [];
      for (const voice of await voiceIds()) {
        const found = kokoroLanguage(voice);
        if (!found || found[0] !== language) continue;
        const g = voice[1]?.toLowerCase();
        result.push({
          ...LOCAL_VOICE,
          id: voice,
          provider: "kokoro",
          name: kokoroName(voice),
          language,
          locale: found[1],
          gender: g === "f" ? "female" : g === "m" ? "male" : null,
          license_url: "https://huggingface.co/hexgrad/Kokoro-82M",
        });
      }
      return result;
    },
    async needsDownload() {
      return false;
    },
    async download() {},
    async synthesize(text, voice, speed, signal, extra?: SynthOptions) {
      if (extra?.language && extra.language !== "en" && extra.language !== "es") {
        throw new ProviderError("kokoro", "bad_request", `Kokoro does not speak ${extra.language}: choose Chatterbox, Edge TTS or Piper`);
      }
      const found = kokoroLanguage(voice);
      if (!found) throw new ProviderError("kokoro", "bad_request", `unknown Kokoro voice: ${voice}`);
      const response = await call("kokoro", url("/v1/audio/speech"), KOKORO_HINT, fetchFn, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "kokoro",
          input: text,
          voice,
          response_format: "wav",
          speed: Math.min(2, Math.max(0.5, Math.round(speed * 1000) / 1000)),
          lang_code: found[2],
          stream: false,
        }),
        signal,
      });
      return wavAudio("kokoro", response);
    },
    async health(): Promise<HealthStatus> {
      const usable = (await voiceIds()).filter((v) => kokoroLanguage(v));
      if (!usable.length) return { ok: false, message: "the server lists no English or Spanish voices", models: [] };
      return { ok: true, message: `${usable.length} voices (en, es)`, models: usable.slice(0, 50) };
    },
  };
}
