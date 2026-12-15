// Voice providers of the web version: the TypeScript twins of
// engine/storycut_engine/providers/tts. Same ids, voices and audio formats.
//
// - Edge TTS: the same unofficial Microsoft service as the edge-tts library, spoken to over a
//   WebSocket straight from the page. No key; MP3 at a constant 48 kbit/s.
// - Piper: the same voices, run in the browser (onnxruntime-web + espeak-ng in WebAssembly,
//   @mintplex-labs/piper-tts-web). Models are downloaded once into the site's storage (OPFS).

import type { HealthStatus, Language, ProviderInfo, TtsVoice, VoiceProviderId } from "../../engine/types";
// The ONNX Runtime binary of the installed version, served with the site: the library points at
// a CDN copy of 1.18.0, which does not match the runtime it imports (1.31) and fails to start.
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { secMsGecV2 } from "./edgeToken";
import { ProviderError } from "./llm";
import { geminiTts } from "./geminiTts";
import { googleCloudTts } from "./googleCloudTts";
import { chatterbox, kokoro, type LocalOptions } from "./localTts";

export const TTS_LANGUAGES: Language[] = ["en", "ru", "es", "de"];

export interface Audio {
  blob: Blob;
  ext: "mp3" | "wav";
  duration_us: number;
}

export type Progress = (fraction: number, message: string) => void;

/** What some providers use besides the text: the language and Chatterbox's style. */
export interface SynthOptions {
  language?: Language;
  exaggeration?: number;
  cfg_weight?: number;
}

export interface TtsProvider {
  info: ProviderInfo;
  voices(language: Language): Promise<TtsVoice[]>;
  /** True when the voice model has to be downloaded before synthesis. */
  needsDownload(voice: string): Promise<boolean>;
  download(voice: string, progress: Progress): Promise<void>;
  synthesize(text: string, voice: string, speed: number, signal?: AbortSignal, options?: SynthOptions): Promise<Audio>;
  health(): Promise<HealthStatus>;
}

const info = (partial: Pick<ProviderInfo, "id" | "name" | "mode" | "key_url">): ProviderInfo => ({
  category: "tts",
  license: partial.id === "edge" ? "edge-tts" : partial.id,
  needs_key: false,
  vram_mb: null,
  languages: TTS_LANGUAGES,
  default_model: null,
  ...partial,
});

/** Waits `ms`; rejects at once when `signal` aborts. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/** At most `limit` tasks at a time. */
class Slots {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

// -- Edge TTS -------------------------------------------------------------------------------
// Constants of the edge-tts library (https://github.com/rany2/edge-tts, constants.py).
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_BASE = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
// Version 1 tokens ("1-…", plain SHA-256) are refused with HTTP 403.
const SEC_MS_GEC_VERSION = "2-143.0.3650.75";
/** "audio-24khz-48kbitrate-mono-mp3": a constant bitrate, so the duration follows from the size. */
export const MP3_BYTES_PER_SECOND = 48_000 / 8;
const CATALOG_TTL_MS = 24 * 3600 * 1000;
const RETRY_DELAYS_MS = [2000, 5000, 10000];
const MAX_PARALLEL = 2;
/** The service refuses longer SSML; a fragment is cut at spaces below this many bytes. */
const MAX_CHUNK_BYTES = 4000;
const RECEIVE_TIMEOUT_MS = 60_000;

/** Used when the voice list cannot be fetched (it may refuse this site): known good voices. */
export const EDGE_FALLBACK_VOICES: [string, "male" | "female"][] = [
  ["en-US-AndrewMultilingualNeural", "male"],
  ["en-US-AvaMultilingualNeural", "female"],
  ["en-US-BrianMultilingualNeural", "male"],
  ["en-US-EmmaMultilingualNeural", "female"],
  ["en-US-GuyNeural", "male"],
  ["en-US-JennyNeural", "female"],
  ["en-GB-RyanNeural", "male"],
  ["en-GB-SoniaNeural", "female"],
  ["ru-RU-DmitryNeural", "male"],
  ["ru-RU-SvetlanaNeural", "female"],
  ["es-ES-AlvaroNeural", "male"],
  ["es-ES-ElviraNeural", "female"],
  ["es-MX-JorgeNeural", "male"],
  ["es-MX-DaliaNeural", "female"],
  ["de-DE-ConradNeural", "male"],
  ["de-DE-KatjaNeural", "female"],
  ["de-DE-FlorianMultilingualNeural", "male"],
  ["de-DE-SeraphinaMultilingualNeural", "female"],
  ["fr-FR-RemyMultilingualNeural", "male"],
  ["fr-FR-VivienneMultilingualNeural", "female"],
];

/**
 * The service accepts only Microsoft Edge's User-Agent (HTTP 403 otherwise, checked 2026-12-06),
 * and a page cannot change it: Edge TTS works in the web version only in Microsoft Edge.
 */
export function isEdgeBrowser(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /\bEdg\//.test(userAgent);
}

/** The Sec-MS-GEC token of the current 5-minute window (version 2, see edgeToken.ts). */
export async function secMsGec(nowMs = Date.now()): Promise<string> {
  return secMsGecV2(nowMs);
}

/** 1.0 → "+0%", 1.15 → "+15%", 0.9 → "-10%". */
export function rateOf(speed: number): string {
  const percent = Math.round((speed - 1) * 100);
  return `${percent >= 0 ? "+" : ""}${percent}%`;
}

/** "ru-RU-DmitryNeural" → "Dmitry (ru-RU)"; multilingual voices keep the mark. */
export function displayName(shortName: string, locale: string): string {
  let name = shortName.startsWith(`${locale}-`) ? shortName.slice(locale.length + 1) : shortName;
  if (name.endsWith("Neural")) name = name.slice(0, -"Neural".length);
  if (name.endsWith("Multilingual")) name = `${name.slice(0, -"Multilingual".length)} · multilingual`;
  return `${name} (${locale})`;
}

const isMultilingual = (shortName: string) => shortName.includes("Multilingual");

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Splits text into pieces of at most `maxBytes` UTF-8 bytes, at spaces where possible. */
export function splitBytes(text: string, maxBytes = MAX_CHUNK_BYTES): string[] {
  const encoder = new TextEncoder();
  const out: string[] = [];
  let current = "";
  for (const word of text.split(/(\s+)/)) {
    if (encoder.encode(current + word).length <= maxBytes) {
      current += word;
      continue;
    }
    if (current.trim()) out.push(current.trim());
    current = "";
    // A single "word" longer than the limit is cut by characters.
    let rest = word;
    while (encoder.encode(rest).length > maxBytes) {
      let cut = Math.min(rest.length, maxBytes);
      while (encoder.encode(rest.slice(0, cut)).length > maxBytes) cut--;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const timestamp = () => new Date().toUTCString().replace("GMT", "GMT+0000 (Coordinated Universal Time)");
const requestId = () => crypto.randomUUID().replace(/-/g, "");

export function ssml(text: string, voice: string, speed: number): string {
  // The service wants the long voice name.
  const match = /^([a-z]{2,3}-[A-Z]{2,})-(.+)$/.exec(voice);
  const name = match ? `Microsoft Server Speech Text to Speech Voice (${match[1]}, ${match[2]})` : voice;
  return (
    "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
    `<voice name='${name}'><prosody pitch='+0Hz' rate='${rateOf(speed)}' volume='+0%'>` +
    `${escapeXml(text)}</prosody></voice></speak>`
  );
}

export type SocketFactory = (url: string) => WebSocket;

export function edge(fetchFn: typeof fetch, socket: SocketFactory): TtsProvider {
  let catalog: TtsVoice[] | null = null;
  let catalogAt = 0;
  const slots = new Slots(MAX_PARALLEL);
  const providerInfo = info({ id: "edge", name: "Edge TTS", mode: "free_api", key_url: null });

  const toVoice = (shortName: string, locale: string, gender: string): TtsVoice => {
    const g = gender.toLowerCase();
    return {
      id: shortName,
      provider: "edge",
      name: displayName(shortName, locale),
      language: locale.split("-")[0]!.toLowerCase() as Language,
      locale,
      gender: g === "male" || g === "female" ? g : null,
      quality: null,
      installed: true,
      size_mb: null,
      license_url: null,
    };
  };

  async function fetchCatalog(): Promise<TtsVoice[]> {
    const url =
      `https://${EDGE_BASE}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${await secMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
    const response = await fetchFn(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const raw = (await response.json()) as Record<string, unknown>[];
    if (!Array.isArray(raw)) throw new Error("unexpected voice list");
    return raw.map((item) => toVoice(String(item.ShortName ?? ""), String(item.Locale ?? ""), String(item.Gender ?? "")));
  }

  async function allVoices(): Promise<TtsVoice[]> {
    if (catalog && Date.now() - catalogAt < CATALOG_TTL_MS) return catalog;
    let voices: TtsVoice[];
    try {
      voices = await fetchCatalog();
    } catch (error) {
      // The list endpoint may refuse requests from a web page; synthesis may still work.
      console.warn("Edge TTS voice list unavailable, using a built-in one:", error);
      voices = EDGE_FALLBACK_VOICES.map(([id, gender]) => toVoice(id, id.split("-").slice(0, 2).join("-"), gender));
    }
    voices = voices
      .filter((v) => v.id && (TTS_LANGUAGES.includes(v.language) || isMultilingual(v.id)))
      .sort((a, b) => (a.locale + a.name < b.locale + b.name ? -1 : a.locale + a.name > b.locale + b.name ? 1 : 0));
    catalog = voices;
    catalogAt = Date.now();
    return voices;
  }

  /** One request over one WebSocket: the MP3 bytes of `text`. */
  async function stream(text: string, voice: string, speed: number, signal?: AbortSignal): Promise<Uint8Array[]> {
    const url =
      `wss://${EDGE_BASE}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&ConnectionId=${requestId()}&Sec-MS-GEC=${await secMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;
    return new Promise<Uint8Array[]>((resolve, reject) => {
      const ws = socket(url);
      ws.binaryType = "arraybuffer";
      const chunks: Uint8Array[] = [];
      let finished = false;
      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        try {
          ws.close();
        } catch {
          // already closed
        }
        if (error) reject(error);
        else resolve(chunks);
      };
      const timer = setTimeout(() => finish(new Error("no answer in time")), RECEIVE_TIMEOUT_MS);
      const onAbort = () => finish(new DOMException("aborted", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });

      ws.onopen = () => {
        const config = JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
                outputFormat: "audio-24khz-48kbitrate-mono-mp3",
              },
            },
          },
        });
        ws.send(
          `X-Timestamp:${timestamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${config}\r\n`,
        );
        ws.send(
          `X-RequestId:${requestId()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp()}Z\r\nPath:ssml\r\n\r\n` +
            ssml(text, voice, speed),
        );
      };
      ws.onmessage = (event: MessageEvent) => {
        if (typeof event.data === "string") {
          if (event.data.includes("Path:turn.end")) finish();
          return;
        }
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        if (bytes.length < 2) return;
        const headerLength = (bytes[0]! << 8) | bytes[1]!;
        const header = new TextDecoder().decode(bytes.subarray(2, 2 + headerLength));
        if (header.includes("Path:audio")) {
          const body = bytes.subarray(2 + headerLength);
          if (body.length) chunks.push(body.slice());
        }
      };
      // A browser does not say why a WebSocket failed (a refused origin looks the same).
      ws.onerror = () => finish(new Error("connection failed"));
      ws.onclose = (event: CloseEvent) => {
        if (!finished) finish(new Error(`connection closed (${event.code}${event.reason ? `: ${event.reason}` : ""})`));
      };
    });
  }

  async function synthesizeOnce(text: string, voice: string, speed: number, signal?: AbortSignal): Promise<Audio> {
    const parts: Uint8Array[] = [];
    try {
      for (const piece of splitBytes(text)) parts.push(...(await stream(piece, voice, speed, signal)));
    } catch (error) {
      if (signal?.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      const hint = isEdgeBrowser() ? "" : " (the service accepts only the Microsoft Edge browser: open the site in Edge or use Piper)";
      throw new ProviderError("edge", "unavailable", reason + hint);
    }
    const size = parts.reduce((sum, p) => sum + p.length, 0);
    if (!size) throw new ProviderError("edge", "bad_response", "no audio received");
    return {
      blob: new Blob(parts as BlobPart[], { type: "audio/mpeg" }),
      ext: "mp3",
      duration_us: Math.floor((size * 1_000_000) / MP3_BYTES_PER_SECOND),
    };
  }

  return {
    info: providerInfo,
    async voices(language) {
      const voices = await allVoices();
      // Native voices first; multilingual ones also read the language and fail less often.
      const native = voices.filter((v) => v.language === language);
      const others = voices.filter((v) => v.language !== language && isMultilingual(v.id)).map((v) => ({ ...v, language }));
      return [...native, ...others];
    },
    async needsDownload() {
      return false;
    },
    async download() {},
    async synthesize(text, voice, speed, signal) {
      // The service now and then closes the connection before any audio, for texts it reads
      // fine a few seconds later: retry with growing pauses before giving up.
      let last: ProviderError | null = null;
      for (const [attempt, delay] of [0, ...RETRY_DELAYS_MS].entries()) {
        if (delay) await wait(delay, signal);
        try {
          return await slots.run(() => synthesizeOnce(text, voice, speed, signal));
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          console.warn(`Edge TTS attempt ${attempt + 1} for ${voice} failed:`, error.detail);
          last = error;
        }
      }
      throw last!;
    },
    async health() {
      const voices = await allVoices();
      // The voice list may come from the built-in fallback: only synthesis proves the service works.
      await synthesizeOnce("Test.", "en-US-AndrewMultilingualNeural", 1);
      return { ok: true, message: `${voices.length} voices`, models: [] };
    },
  };
}

// -- Piper (WebAssembly) --------------------------------------------------------------------
const PIPER_CARD_BASE = "https://huggingface.co/rhasspy/piper-voices/blob/main";
/** espeak-ng phonemizer of the library (its default location, pinned to a version). */
const PIPER_PHONEMIZE_BASE = "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize";
const PIPER_WASM_PATHS = {
  // ONNX Runtime takes { wasm } and keeps the loader bundled into "onnxruntime-web/wasm";
  // the library types this field as a string prefix.
  onnxWasm: { wasm: ortWasmUrl } as unknown as string,
  piperData: `${PIPER_PHONEMIZE_BASE}.data`,
  piperWasm: `${PIPER_PHONEMIZE_BASE}.wasm`,
};

/** The duration of a PCM WAV file, from its header. */
export function wavDurationUs(buffer: ArrayBuffer): number {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || view.getUint32(0, false) !== 0x52494646 /* RIFF */) return 0;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= buffer.byteLength) {
    const id = view.getUint32(offset, false);
    const size = view.getUint32(offset + 4, true);
    if (id === 0x666d7420 /* "fmt " */) byteRate = view.getUint32(offset + 16, true);
    if (id === 0x64617461 /* "data" */) {
      const dataSize = Math.min(size, buffer.byteLength - offset - 8);
      return byteRate ? Math.floor((dataSize * 1_000_000) / byteRate) : 0;
    }
    offset += 8 + size + (size % 2);
  }
  return 0;
}

type PiperModule = typeof import("@mintplex-labs/piper-tts-web");

export function piper(load: () => Promise<PiperModule> = () => import("@mintplex-labs/piper-tts-web")): TtsProvider {
  // One model in memory at a time, one synthesis at a time (it uses every CPU thread).
  const slots = new Slots(1);
  let loaded: string | null = null;

  const providerInfo = info({
    id: "piper",
    name: "Piper (in the browser)",
    mode: "local",
    key_url: "https://huggingface.co/rhasspy/piper-voices",
  });

  const wrap = async <T>(task: () => Promise<T>): Promise<T> => {
    try {
      return await task();
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("piper", "unavailable", error instanceof Error ? error.message : String(error));
    }
  };

  return {
    info: providerInfo,
    async voices(language) {
      return wrap(async () => {
        const lib = await load();
        const [all, stored] = await Promise.all([lib.voices(), lib.stored().catch(() => [] as string[])]);
        const result: TtsVoice[] = [];
        for (const entry of all) {
          if (entry.language?.family !== language) continue;
          const files = Object.entries(entry.files ?? {}).filter(([path]) => path.endsWith(".onnx") || path.endsWith(".onnx.json"));
          const size = files.reduce((sum, [, meta]) => sum + Number(meta?.size_bytes ?? 0), 0);
          const model = files.find(([path]) => path.endsWith(".onnx"))?.[0] ?? "";
          const card = model ? `${model.slice(0, model.lastIndexOf("/"))}/MODEL_CARD` : null;
          const locale = String(entry.language.code ?? "").replace(/_/g, "-");
          const name = String(entry.name ?? entry.key)
            .replace(/_/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase());
          result.push({
            id: entry.key,
            provider: "piper",
            name: `${name} (${locale}, ${entry.quality})`,
            language,
            locale,
            gender: null,
            quality: entry.quality ?? null,
            installed: stored.includes(entry.key),
            size_mb: size ? Math.round(size / 100_000) / 10 : null,
            license_url: card ? `${PIPER_CARD_BASE}/${card}` : null,
          });
        }
        return result.sort((a, b) =>
          a.installed !== b.installed ? (a.installed ? -1 : 1) : (a.locale + a.name).localeCompare(b.locale + b.name),
        );
      });
    },
    async needsDownload(voice) {
      const lib = await load();
      return !(await lib.stored().catch(() => [] as string[])).includes(voice);
    },
    async download(voice, progress) {
      await wrap(async () => {
        const lib = await load();
        await lib.download(voice, (p) => {
          if (p.total) progress(p.loaded / p.total, `${Math.round(p.loaded / 1e6)} / ${Math.round(p.total / 1e6)} MB`);
        });
      });
    },
    async synthesize(text, voice, _speed, signal) {
      // The library reads the model's own speech rate; speed is not adjustable here (ADR 0009).
      return slots.run(() =>
        wrap(async () => {
          if (signal?.aborted) throw new DOMException("aborted", "AbortError");
          const lib = await load();
          // The library keeps one session; it has to be dropped to switch voices.
          if (loaded !== voice) lib.TtsSession._instance = null;
          const session = await lib.TtsSession.create({ voiceId: voice, wasmPaths: PIPER_WASM_PATHS });
          loaded = voice;
          // Stress marks (U+0301, ADR 0040) are not read by Piper's phonemizer: dropped.
          const wav = await session.predict(text.split("\u0301").join(""));
          const duration = wavDurationUs(await wav.arrayBuffer());
          if (!duration) throw new ProviderError("piper", "bad_response", "empty audio");
          return { blob: new Blob([wav], { type: "audio/wav" }), ext: "wav" as const, duration_us: duration };
        }),
      );
    },
    async health() {
      const voices = await this.voices("en");
      return { ok: voices.length > 0, message: `${voices.length} English voices`, models: [] };
    },
  };
}

export function buildTtsProviders(
  fetchFn: typeof fetch,
  socket: SocketFactory,
  geminiKey: () => string | null = () => null,
  localOptions: (id: string) => ReturnType<LocalOptions> = () => null,
  googleKey: () => string | null = () => null,
): Map<VoiceProviderId, TtsProvider> {
  return new Map<VoiceProviderId, TtsProvider>([
    ["edge", edge(fetchFn, socket)],
    ["piper", piper()],
    ["gemini_tts", geminiTts(fetchFn, geminiKey)],
    ["google_tts", googleCloudTts(fetchFn, googleKey)],
    ["chatterbox", chatterbox(fetchFn, () => localOptions("chatterbox"))],
    ["kokoro", kokoro(fetchFn, () => localOptions("kokoro"))],
  ]);
}

/** The voice servers on the user's computer, configured in Settings (start disabled). */
export const LOCAL_TTS: VoiceProviderId[] = ["chatterbox", "kokoro"];

/** Voices with settings in the AI providers screen: local servers and Google Cloud TTS (own key). */
export const TTS_SETTINGS: VoiceProviderId[] = [...LOCAL_TTS, "google_tts"];

export function isLocalTts(id: string): boolean {
  return (LOCAL_TTS as string[]).includes(id);
}
