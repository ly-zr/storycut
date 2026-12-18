// LLM providers of the web version: the TypeScript twin of
// engine/storycut_engine/providers/llm. Same ids, defaults, chain and error kinds.
// All calls go straight from the browser to the service (they allow CORS); Ollama needs
// OLLAMA_ORIGINS to include this site.

import { LIMITS, reportWorker, workerLabel } from "./limits";
import type { ChainEntry, CustomLlm, HealthStatus, ProviderInfo, ProviderSettings } from "../../engine/types";

export type Role = "system" | "user" | "assistant";
export interface Message {
  role: Role;
  content: string;
}

export interface LlmOptions {
  model?: string;
  base_url?: string;
}

export interface GenerateOptions {
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type ErrorKind = "no_key" | "auth" | "billing" | "quota" | "unavailable" | "bad_request" | "bad_response";

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly kind: ErrorKind,
    readonly detail: string,
  ) {
    super(`${provider}: ${kind}: ${detail}`);
    this.name = "ProviderError";
  }
}

export interface LlmProvider {
  info: ProviderInfo;
  generate(messages: Message[], key: string | null, options: LlmOptions, gen: GenerateOptions): Promise<string>;
  health(key: string | null, options: LlmOptions): Promise<HealthStatus>;
}

type FetchFn = typeof fetch;

export function classify(status: number): ErrorKind {
  if (status === 401 || status === 403) return "auth";
  // 402: the account has no plan or budget for this API (Mistral without the free
  // "Experiment" plan answers "You need a subscription to access this API").
  if (status === 402) return "billing";
  if (status === 429) return "quota";
  if (status >= 500 || status === 404 || status === 408) return "unavailable";
  return "bad_request";
}

/** Seconds to wait before asking an overloaded service again (Gemini 503 "overloaded"). */
export const RETRY_DELAYS_S: number[] = [3, 8];
const TRANSIENT_STATUS = new Set([500, 502, 503, 504]);

function pause(seconds: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, seconds * 1000);
    signal?.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
}

/** The last rate-limit headers each provider answered with (ADR 0126): Settings shows them. */
export const LAST_QUOTA = new Map<string, Record<string, number>>();

const QUOTA_HEADERS: Record<string, string> = {
  "x-ratelimit-remaining-requests": "requests_day",
  "x-ratelimit-remaining-requests-day": "requests_day",
  "x-ratelimit-remaining-tokens": "tokens_minute",
  "x-ratelimit-remaining-tokens-minute": "tokens_minute",
  "x-ratelimit-remaining-requests-minute": "requests_minute",
};

/** Keeps the remaining quota a service reported in its rate-limit headers. */
export function recordQuota(provider: string, headers: Headers | undefined): void {
  if (!headers) return;
  const found: Record<string, number> = {};
  for (const [header, name] of Object.entries(QUOTA_HEADERS)) {
    const value = headers.get(header);
    if (value !== null && value !== "" && Number.isFinite(Number(value))) found[name] = Number(value);
  }
  if (Object.keys(found).length) LAST_QUOTA.set(provider, found);
}

/** OpenRouter's own report on a key: credits left and the daily free-request limit. */
export async function openrouterCredits(fetchFn: FetchFn, key: string): Promise<Record<string, number>> {
  try {
    const response = await fetchFn("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` } });
    const data = ((await response.json()) as { data?: { limit_remaining?: unknown; is_free_tier?: unknown } }).data ?? {};
    const quota: Record<string, number> = {};
    if (typeof data.limit_remaining === "number") quota.credits = data.limit_remaining;
    quota.requests_day_limit = data.is_free_tier === false ? 1000 : 50;
    return quota;
  } catch {
    return {};
  }
}

/** Fetches JSON; a busy service (HTTP 500/502/503/504) is asked again after a short pause. */
async function call(
  fetchFn: FetchFn,
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetchFn(url, init);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      // In a browser a CORS refusal looks the same as a network failure.
      throw new ProviderError(provider, "unavailable", `network error: ${String(error)}`);
    }
    if (!TRANSIENT_STATUS.has(response.status) || attempt >= RETRY_DELAYS_S.length) break;
    console.warn(`${provider}: HTTP ${response.status}, retrying`);
    await pause(RETRY_DELAYS_S[attempt]!, init.signal);
  }
  if (init.method === "POST") recordQuota(provider, response.headers);
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 300).replace(/\n/g, " ");
    throw new ProviderError(provider, classify(response.status), `HTTP ${response.status}: ${text}`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ProviderError(provider, "bad_response", "response is not JSON");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new ProviderError(provider, "bad_response", "unexpected response shape");
  }
  return data as Record<string, unknown>;
}

const postJson = (fetchFn: FetchFn, provider: string, url: string, body: unknown, headers: Record<string, string>, signal?: AbortSignal) =>
  call(fetchFn, provider, url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });

const modelOf = (info: ProviderInfo, options: LlmOptions) => options.model || info.default_model || "";

function requireKey(info: ProviderInfo, key: string | null): string {
  if (info.needs_key && !key) throw new ProviderError(info.id, "no_key", "API key is not set");
  return key ?? "";
}

function checkModel(info: ProviderInfo, options: LlmOptions, models: string[]): HealthStatus {
  const model = modelOf(info, options);
  if (!models.includes(model) && !models.includes(`${model}:latest`)) {
    return { ok: false, message: `model ${model} is not available`, models };
  }
  return { ok: true, message: model, models };
}

// -- default model that follows the service ------------------------------------------------
// Free services retire models often (Groq dropped llama-3.3-70b-versatile). When the user
// has not chosen a model and the default one is gone, an available one is picked instead.

/** Models that are not for chat: speech, safety, images, embeddings. */
const NOT_CHAT = /whisper|guard|tts|embed|image|audio|live|orpheus|playai|compound|aqa|imagen|veo|robotics|computer-use|native-audio/i;

/** The first preferred model the service has, else the first one matching `prefer`, else any chat model. */
export function pickModel(models: string[], preferred: string[], prefer?: RegExp): string | null {
  for (const m of preferred) if (models.includes(m)) return m;
  const chat = models.filter((m) => !NOT_CHAT.test(m));
  return (prefer && chat.find((m) => prefer.test(m))) || chat[0] || null;
}

/** An error that says the requested model does not exist (any more). */
export function isModelGone(error: ProviderError): boolean {
  if (error.kind !== "unavailable" && error.kind !== "bad_request") return false;
  return /decommission|model_not_found|not[_ ]found|does not exist|no endpoints|is not supported|deprecated|no longer available|unavailable for free/i.test(
    error.detail,
  );
}

/** The service is busy with this model right now (after the retries of `call`). */
export function isOverloaded(error: ProviderError): boolean {
  return error.kind === "unavailable" && /HTTP 50[234]|overloaded|high demand|UNAVAILABLE/i.test(error.detail);
}

/** Models an error message suggests instead ("please use models/gemini-…"). */
export function suggestedModels(detail: string): string[] {
  return [...detail.matchAll(/models\/([\w.-]+[\w])/g)].map((m) => m[1]!);
}

/** How many models a request tries when the default ones are gone. */
const MAX_MODEL_TRIES = 4;

export class AutoModel {
  /** The replacement for a retired default model, by API key. */
  private readonly picked = new Map<string, string>();
  constructor(
    private readonly info: ProviderInfo,
    private readonly preferred: string[],
    private readonly list: (key: string) => Promise<string[]>,
    private readonly prefer?: RegExp,
  ) {}

  current(options: LlmOptions, key: string): string {
    return options.model || this.picked.get(key) || this.info.default_model || "";
  }

  /**
   * Runs `call` with the model; with available ones if a default model is gone. An overloaded
   * default model is swapped for this request only: the default comes back once it is free.
   */
  async run<T>(options: LlmOptions, key: string, call: (model: string) => Promise<T>): Promise<T> {
    let model = this.current(options, key);
    const tried: string[] = [];
    let gone = false;
    let models: string[] | null = null;
    for (;;) {
      try {
        const result = await call(model);
        if (gone) this.picked.set(key, model);
        return result;
      } catch (error) {
        if (options.model || !(error instanceof ProviderError)) throw error;
        if (isModelGone(error)) gone = true;
        else if (!isOverloaded(error)) throw error;
        tried.push(model);
        if (tried.length >= MAX_MODEL_TRIES) throw error;
        models ??= await this.list(key);
        const left = models.filter((m) => !tried.includes(m));
        // A model the service itself suggests comes first, if the key can use it.
        const next = pickModel(left, [...suggestedModels(error.detail), ...this.preferred], this.prefer);
        if (!next) throw error;
        console.warn(`${this.info.id}: model ${model} failed (${error.detail.slice(0, 120)}), trying ${next}`);
        model = next;
      }
    }
  }

  /** The health of a service given its models: the chosen model, or a picked one. */
  health(options: LlmOptions, key: string, models: string[]): HealthStatus {
    if (options.model) return checkModel(this.info, options, models);
    const current = this.current(options, key);
    const model = models.includes(current) ? current : pickModel(models, this.preferred, this.prefer);
    if (!model) return { ok: false, message: "no suitable model is available", models };
    if (model === this.info.default_model) this.picked.delete(key);
    else this.picked.set(key, model);
    return { ok: true, message: model, models };
  }
}

const LANGS = ["en", "ru", "es", "de"];
const info = (partial: Partial<ProviderInfo> & Pick<ProviderInfo, "id" | "name" | "mode">): ProviderInfo => ({
  category: "llm",
  license: partial.id,
  needs_key: true,
  key_url: null,
  vram_mb: null,
  languages: LANGS,
  default_model: null,
  ...partial,
});

// -- Gemini ---------------------------------------------------------------------------------
const GEMINI = "https://generativelanguage.googleapis.com/v1beta";

/** Preferred models, best first: "gemini-flash-latest" follows Google's newest Flash model. */
export const GEMINI_MODELS = [
  "gemini-flash-latest",
  "gemini-3.5-flash",
  "gemini-3-flash",
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-2.5-flash",
];

export function gemini(fetchFn: FetchFn): LlmProvider {
  const providerInfo = info({
    id: "gemini",
    name: "Google Gemini",
    mode: "free_api",
    key_url: "https://aistudio.google.com/apikey",
    default_model: GEMINI_MODELS[0]!,
  });
  const listModels = async (apiKey: string) => {
    const data = await call(fetchFn, "gemini", `${GEMINI}/models?pageSize=200`, {
      headers: { "x-goog-api-key": apiKey },
    });
    return ((data.models as Record<string, unknown>[] | undefined) ?? [])
      .filter((m) => ((m.supportedGenerationMethods as string[] | undefined) ?? []).includes("generateContent"))
      .map((m) => String(m.name ?? "").replace(/^models\//, ""));
  };
  const auto = new AutoModel(providerInfo, GEMINI_MODELS, listModels, /flash/);
  const self: LlmProvider = {
    info: providerInfo,
    async generate(messages, key, options, gen) {
      const apiKey = requireKey(self.info, key);
      const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const body: Record<string, unknown> = {
        contents: messages
          .filter((m) => m.role !== "system")
          .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        generationConfig: {
          temperature: gen.temperature ?? 0.8,
          maxOutputTokens: gen.maxTokens ?? 8192,
          ...(gen.jsonMode ? { responseMimeType: "application/json" } : {}),
        },
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      return auto.run(options, apiKey, async (model) => {
        const data = await postJson(
          fetchFn,
          "gemini",
          `${GEMINI}/models/${model}:generateContent`,
          body,
          { "x-goog-api-key": apiKey },
          gen.signal,
        );
        return geminiText(data);
      });
    },
    async health(key, options) {
      const apiKey = requireKey(self.info, key);
      return auto.health(options, apiKey, await listModels(apiKey));
    },
  };
  return self;
}

function geminiText(data: Record<string, unknown>): string {
  const candidates = (data.candidates as Record<string, unknown>[] | undefined) ?? [];
  const first = candidates[0];
  if (!first) {
    const reason = (data.promptFeedback as { blockReason?: string } | undefined)?.blockReason ?? "no candidates";
    throw new ProviderError("gemini", "bad_response", `empty answer (${reason})`);
  }
  const parts = ((first.content as { parts?: { text?: string; thought?: boolean }[] } | undefined)?.parts) ?? [];
  const text = parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");
  if (!text) throw new ProviderError("gemini", "bad_response", `empty answer (${String(first.finishReason)})`);
  return text;
}

// -- OpenAI-compatible: Groq, Mistral, Cerebras, OpenRouter ----------------------------------------------------
function openAiCompatible(
  fetchFn: FetchFn,
  providerInfo: ProviderInfo,
  baseUrl: string,
  supportsJsonMode: boolean,
  preferred: string[],
  prefer?: RegExp,
  modelFilter?: string,
): LlmProvider {
  const headers = (key: string): Record<string, string> => ({
    Authorization: `Bearer ${key}`,
    ...(providerInfo.id === "openrouter" ? { "X-Title": "StoryCut" } : {}),
  });
  const listModels = async (apiKey: string) => {
    const data = await call(fetchFn, providerInfo.id, `${baseUrl}/models`, { headers: headers(apiKey) });
    const models = ((data.data as { id?: string }[] | undefined) ?? []).map((m) => String(m.id));
    return modelFilter ? models.filter((m) => m.includes(modelFilter)) : models;
  };
  const auto = new AutoModel(providerInfo, preferred, listModels, prefer);
  const self: LlmProvider = {
    info: providerInfo,
    async generate(messages, key, options, gen) {
      const apiKey = requireKey(providerInfo, key);
      return auto.run(options, apiKey, async (model) => {
        const body: Record<string, unknown> = {
          model,
          messages,
          temperature: gen.temperature ?? 0.8,
          max_tokens: gen.maxTokens ?? 8192,
        };
        // Reasoning models spend the answer's tokens on thinking: keep it short for long texts.
        if (model.includes("gpt-oss")) body.reasoning_effort = "low";
        const post = () => postJson(fetchFn, providerInfo.id, `${baseUrl}/chat/completions`, body, headers(apiKey), gen.signal);
        let data: Record<string, unknown>;
        if (gen.jsonMode && supportsJsonMode) {
          body.response_format = { type: "json_object" };
          try {
            data = await post();
          } catch (error) {
            // Strict JSON mode refuses some long answers (Groq: json_validate_failed); the
            // prompt asks for JSON anyway and the answer is parsed leniently.
            if (!(error instanceof ProviderError) || !error.detail.includes("json_validate_failed")) throw error;
            delete body.response_format;
            data = await post();
          }
        } else {
          data = await post();
        }
        if ("error" in data) throw new ProviderError(providerInfo.id, "unavailable", JSON.stringify(data.error).slice(0, 300));
        const choice = ((data.choices as Record<string, unknown>[] | undefined) ?? [])[0];
        if (!choice) throw new ProviderError(providerInfo.id, "bad_response", "no choices in the answer");
        const text = (choice.message as { content?: string } | undefined)?.content ?? "";
        if (!text) throw new ProviderError(providerInfo.id, "bad_response", `empty answer (${String(choice.finish_reason)})`);
        return text;
      });
    },
    async health(key, options) {
      const apiKey = requireKey(providerInfo, key);
      return auto.health(options, apiKey, await listModels(apiKey));
    },
  };
  return self;
}

/** Preferred models, best first: the first is the default (the Python engine has the same lists). */
export const GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "moonshotai/kimi-k2-instruct-0905",
  "moonshotai/kimi-k2-instruct",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
  "qwen/qwen3-32b",
  "llama-3.3-70b-versatile",
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant",
];
export const OPENROUTER_MODELS = [
  "meta-llama/llama-3.3-70b-instruct:free",
  "deepseek/deepseek-chat-v3.1:free",
  "openai/gpt-oss-120b:free",
  "qwen/qwen3-235b-a22b:free",
  "google/gemma-3-27b-it:free",
];

export const MISTRAL_MODELS = ["mistral-large-latest", "mistral-medium-latest", "mistral-small-latest", "open-mistral-nemo"];
export const CEREBRAS_MODELS = ["gpt-oss-120b", "qwen-3-235b-a22b-instruct-2507", "llama-3.3-70b", "qwen-3-32b", "llama3.1-8b"];

export const groq = (fetchFn: FetchFn) =>
  openAiCompatible(
    fetchFn,
    info({
      id: "groq",
      name: "Groq",
      mode: "free_api",
      key_url: "https://console.groq.com/keys",
      default_model: GROQ_MODELS[0]!,
    }),
    "https://api.groq.com/openai/v1",
    true,
    GROQ_MODELS,
    /gpt-oss|kimi|llama|qwen/,
  );

export const openrouter = (fetchFn: FetchFn) =>
  openAiCompatible(
    fetchFn,
    info({
      id: "openrouter",
      name: "OpenRouter (free models)",
      mode: "free_api",
      key_url: "https://openrouter.ai/keys",
      default_model: OPENROUTER_MODELS[0]!,
    }),
    "https://openrouter.ai/api/v1",
    false, // free models differ in JSON-mode support; the prompt asks for JSON instead
    OPENROUTER_MODELS,
    /llama|deepseek|qwen|gpt-oss|gemma/,
    ":free",
  );

export const mistral = (fetchFn: FetchFn) =>
  openAiCompatible(
    fetchFn,
    info({
      id: "mistral",
      name: "Mistral",
      mode: "free_api",
      key_url: "https://console.mistral.ai/api-keys",
      default_model: MISTRAL_MODELS[0]!,
    }),
    "https://api.mistral.ai/v1",
    true,
    MISTRAL_MODELS,
    /mistral-(large|medium|small)/,
  );

export const cerebras = (fetchFn: FetchFn) =>
  openAiCompatible(
    fetchFn,
    info({
      id: "cerebras",
      name: "Cerebras",
      mode: "free_api",
      key_url: "https://cloud.cerebras.ai/platform",
      default_model: CEREBRAS_MODELS[0]!,
    }),
    "https://api.cerebras.ai/v1",
    true,
    CEREBRAS_MODELS,
    /gpt-oss|qwen|llama/,
  );

// -- Cloudflare Workers AI (ADR 0125) -------------------------------------------------------
// The browser cannot call the Cloudflare API (no CORS): the text goes through the user's
// StoryCut Worker, the same one that makes FLUX pictures, with its STORYCUT_TOKEN as the key.
export const WORKERS_AI_MODELS = [
  "@cf/openai/gpt-oss-120b",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/openai/gpt-oss-20b",
];

export function workersAi(fetchFn: FetchFn): LlmProvider {
  const providerInfo = info({
    id: "workers_ai",
    name: "Cloudflare Workers AI",
    mode: "free_api",
    key_url: "https://dash.cloudflare.com/?to=/:account/workers-and-pages",
    default_model: WORKERS_AI_MODELS[0]!,
  });
  providerInfo.key_name = "cloudflare";
  const byWorker = new Map<string, LlmProvider>();
  const through = (options: LlmOptions): LlmProvider => {
    const base = (options.base_url ?? "").trim().replace(/\/+$/, "");
    if (!base) throw new ProviderError("workers_ai", "bad_request", "set the StoryCut Worker address (Settings → AI providers → Cloudflare)");
    if (!base.startsWith("https://")) throw new ProviderError("workers_ai", "bad_request", "the Worker address must start with https://");
    let provider = byWorker.get(base);
    if (!provider) {
      provider = openAiCompatible(fetchFn, providerInfo, `${base}/v1`, false, WORKERS_AI_MODELS, /gpt-oss|llama-3.3|mistral-small|qwen3/);
      byWorker.set(base, provider);
    }
    return provider;
  };
  return {
    info: providerInfo,
    generate: (messages, key, options, gen) => through(options).generate(messages, key, options, gen),
    health: (key, options) => through(options).health(key, options),
  };
}

/** The saved key a provider uses: its own, or a shared one (Workers AI uses the Cloudflare key). */
export function keyIdOf(provider: LlmProvider | undefined, providerId: string): string {
  return provider?.info.key_name ?? providerId;
}

/** A text provider's options; Workers AI falls back to the Cloudflare picture Worker. */
export function llmOptions(entry: ChainEntry | undefined, settings: ProviderSettings): LlmOptions {
  let base = entry?.base_url ?? "";
  if (entry?.id === "workers_ai" && !base.trim()) base = (settings.image ?? []).find((e) => e.id === "cloudflare")?.base_url ?? "";
  return { model: entry?.model, base_url: base };
}

// -- Ollama ---------------------------------------------------------------------------------
export const OLLAMA_URL = "http://127.0.0.1:11434";

export function ollama(fetchFn: FetchFn): LlmProvider {
  const url = (options: LlmOptions) => (options.base_url || OLLAMA_URL).replace(/\/+$/, "");
  const self: LlmProvider = {
    info: info({
      id: "ollama",
      name: "Ollama",
      mode: "local",
      needs_key: false,
      key_url: "https://ollama.com/download",
      vram_mb: 5500,
      default_model: "qwen3:8b",
    }),
    async generate(messages, _key, options, gen) {
      const body: Record<string, unknown> = {
        model: modelOf(self.info, options),
        messages,
        stream: false,
        think: false,
        options: { temperature: gen.temperature ?? 0.8, num_predict: gen.maxTokens ?? 8192, num_ctx: 16384 },
      };
      if (gen.jsonMode) body.format = "json";
      const data = await postJson(fetchFn, "ollama", `${url(options)}/api/chat`, body, {}, gen.signal);
      const text = (data.message as { content?: string } | undefined)?.content ?? "";
      if (!text) throw new ProviderError("ollama", "bad_response", "empty answer");
      return text;
    },
    async health(_key, options) {
      const data = await call(fetchFn, "ollama", `${url(options)}/api/tags`, {});
      const models = ((data.models as { name?: string }[] | undefined) ?? []).map((m) => String(m.name));
      const status = checkModel(self.info, options, models);
      if (!status.ok) status.message = `model ${modelOf(self.info, options)} is not pulled (ollama pull ${modelOf(self.info, options)})`;
      return status;
    },
  };
  return self;
}

// -- Anthropic Claude (paid, the user's own key, ADR 0081) ---------------------------------------
const ANTHROPIC = "https://api.anthropic.com/v1";
const ANTHROPIC_VERSION = "2026-10-21";
/** Preferred models, best first (the Python engine has the same list). */
export const ANTHROPIC_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

export function anthropicBody(model: string, messages: Message[], maxTokens: number, jsonMode: boolean): Record<string, unknown> {
  let system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  if (jsonMode) system = `${system}\n\nAnswer with JSON only, without any text around it.`.trim();
  const body: Record<string, unknown> = {
    model,
    // Adaptive thinking spends part of the budget: never less than 16k.
    max_tokens: Math.max(maxTokens, 16000),
    messages: messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
    output_config: { effort: "medium" },
    fallbacks: "default",
  };
  if (system) body.system = system;
  return body;
}

export function anthropicText(data: Record<string, unknown>): string {
  if (data.stop_reason === "refusal") {
    const category = (data.stop_details as { category?: string } | null | undefined)?.category ?? null;
    throw new ProviderError("anthropic", "bad_response", `refused (${String(category)})`);
  }
  const blocks = (data.content as { type?: string; text?: string }[] | undefined) ?? [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
  if (!text) throw new ProviderError("anthropic", "bad_response", `empty answer (${String(data.stop_reason)})`);
  return text;
}

export function anthropic(fetchFn: FetchFn): LlmProvider {
  const providerInfo = info({
    id: "anthropic",
    name: "Claude (Anthropic API, paid)",
    mode: "user_key",
    key_url: "https://platform.claude.com/settings/keys",
    default_model: ANTHROPIC_MODELS[0]!,
  });
  // The browser needs the explicit opt-in header for a direct call (the key is the user's own).
  const headers = (key: string): Record<string, string> => ({
    "x-api-key": key,
    "anthropic-version": ANTHROPIC_VERSION,
    "anthropic-dangerous-direct-browser-access": "true",
  });
  const listModels = async (apiKey: string) => {
    const data = await call(fetchFn, "anthropic", `${ANTHROPIC}/models?limit=100`, { headers: headers(apiKey) });
    return ((data.data as { id?: string }[] | undefined) ?? []).map((m) => String(m.id));
  };
  const auto = new AutoModel(providerInfo, ANTHROPIC_MODELS, listModels, /claude/);
  const self: LlmProvider = {
    info: providerInfo,
    async generate(messages, key, options, gen) {
      const apiKey = requireKey(providerInfo, key);
      return auto.run(options, apiKey, async (model) => {
        const data = await postJson(
          fetchFn,
          "anthropic",
          `${ANTHROPIC}/messages`,
          anthropicBody(model, messages, gen.maxTokens ?? 8192, gen.jsonMode ?? false),
          { ...headers(apiKey), "anthropic-beta": "server-side-fallback-2026-07-01" },
          gen.signal,
        );
        return anthropicText(data);
      });
    },
    async health(key, options) {
      const apiKey = requireKey(providerInfo, key);
      return auto.health(options, apiKey, await listModels(apiKey));
    },
  };
  return self;
}

// -- text services the user added (ADR 0082) -------------------------------------------------
export const CUSTOM_ID = /^custom_[a-z0-9_]{1,40}$/;

/** A valid service the user added, or null (same rules as the Python engine). */
export function validCustomLlm(value: Partial<CustomLlm>): CustomLlm | null {
  const name = (value.name ?? "").trim();
  const baseUrl = (value.base_url ?? "").trim();
  if (!CUSTOM_ID.test(value.id ?? "") || !name || name.length > 60 || !/^https?:\/\/\S+$/.test(baseUrl)) return null;
  return { id: value.id!, name, base_url: baseUrl, model: (value.model ?? "").trim(), needs_key: value.needs_key ?? true };
}

/** The service as a provider: JSON mode is not asked for, the prompt asks for JSON anyway. */
export function customLlm(fetchFn: FetchFn, service: CustomLlm): LlmProvider {
  const model = service.model.trim();
  return openAiCompatible(
    fetchFn,
    info({
      id: service.id,
      name: service.name,
      mode: service.needs_key ? "user_key" : "local",
      license: "custom",
      needs_key: service.needs_key,
      default_model: model || null,
    }),
    service.base_url.replace(/\/+$/, ""),
    false,
    model ? [model] : [],
  );
}

export function buildLlmProviders(fetchFn: FetchFn): Map<string, LlmProvider> {
  return new Map([gemini(fetchFn), groq(fetchFn), mistral(fetchFn), cerebras(fetchFn), workersAi(fetchFn), openrouter(fetchFn), ollama(fetchFn), anthropic(fetchFn)].map((p) => [p.info.id, p]));
}

// -- settings and chain ---------------------------------------------------------------------
// NVIDIA NIM is desktop only: its API answers no CORS, so the browser cannot call it.
export const DEFAULT_LLM_CHAIN = ["gemini", "groq", "mistral", "cerebras", "workers_ai", "openrouter", "ollama", "anthropic"];
/** Off until the user turns them on: a separate install (Ollama) or a paid key (Claude). */
const OFF_BY_DEFAULT_LLM = ["ollama", "anthropic"];
/** Search order of media sources: archives first (docs/pipeline.md, step 7). */
export const DEFAULT_MEDIA_CHAIN = ["wikimedia", "met", "smithsonian", "europeana", "pexels", "pixabay", "nasa", "internet_archive", "freesound"];

/** Rankers of found pictures (CLIP in WebAssembly, ADR 0050): on by default. */
export const DEFAULT_RANKING_CHAIN = ["clip"];

export function defaultProviderSettings(): ProviderSettings {
  return {
    llm: DEFAULT_LLM_CHAIN.map((id) => ({ id, enabled: !OFF_BY_DEFAULT_LLM.includes(id), model: "", base_url: "" })),
    media: DEFAULT_MEDIA_CHAIN.map((id) => ({ id, enabled: true, model: "", base_url: "" })),
    ranking: DEFAULT_RANKING_CHAIN.map((id) => ({ id, enabled: true, model: "", base_url: "" })),
  };
}

function normalizeChain(chain: ChainEntry[] | undefined, known: string[], newEnabled: boolean): ChainEntry[] {
  const entries: ChainEntry[] = (chain ?? [])
    .filter((e) => known.includes(e.id))
    .map((e) => ({ id: e.id, enabled: e.enabled ?? true, model: e.model ?? "", base_url: e.base_url ?? "" }));
  for (const id of known) {
    if (!entries.some((e) => e.id === id)) entries.push({ id, enabled: newEnabled, model: "", base_url: "" });
  }
  return entries;
}

/**
 * Drops unknown providers and appends newly added ones, like the Python engine: a new text
 * provider starts disabled, a new media source enabled (sources without a key are skipped).
 */
export function normalizeSettings(
  settings: ProviderSettings,
  knownLlm: string[],
  knownMedia: string[] = DEFAULT_MEDIA_CHAIN,
  knownImage: string[] = [],
  knownRanking: string[] = [],
  knownTts: string[] = [],
): ProviderSettings {
  const media = settings.media ?? DEFAULT_MEDIA_CHAIN.map((id) => ({ id, enabled: true, model: "", base_url: "" }));
  const normalized: ProviderSettings = {
    llm: normalizeChain(settings.llm, knownLlm, false),
    media: normalizeChain(media, knownMedia, true),
  };
  const custom = (settings.custom_llm ?? []).map(validCustomLlm).filter((c): c is CustomLlm => c !== null);
  if (custom.length) normalized.custom_llm = [...new Map(custom.map((c) => [c.id, c])).values()];
  // Image generators send prompts to a service: they start disabled (ADR 0044).
  if (knownImage.length) normalized.image = normalizeChain(settings.image, knownImage, false);
  // Rankers run in the browser and send nothing anywhere: they start enabled.
  if (knownRanking.length) normalized.ranking = normalizeChain(settings.ranking, knownRanking, true);
  // Local voice servers need a program the user starts: they start disabled, like the desktop.
  if (knownTts.length) normalized.tts = normalizeChain(settings.tts, knownTts, false);
  return normalized;
}

export class NoProviderError extends Error {
  constructor(readonly errors: ProviderError[]) {
    super(
      `no text provider could answer: ${
        errors.length
          ? errors.map((e) => `${e.provider}: ${e.kind} (${e.detail})`).join("; ")
          : "no text provider is enabled — open Settings → AI providers"
      }`,
    );
    this.name = "NoProviderError";
  }
}

export class LlmChain {
  constructor(
    readonly providers: Map<string, LlmProvider>,
    private readonly settings: () => ProviderSettings,
    private readonly keyFor: (providerId: string) => string | null,
  ) {}

  async generate(messages: Message[], gen: GenerateOptions = {}): Promise<[string, string]> {
    const errors: ProviderError[] = [];
    for (const entry of this.settings().llm) {
      const provider = this.providers.get(entry.id);
      if (!provider || !entry.enabled) continue;
      const key = this.keyFor(keyIdOf(provider, entry.id));
      if (provider.info.needs_key && !key) {
        errors.push(new ProviderError(entry.id, "no_key", "API key is not set"));
        continue;
      }
      const remembered = LIMITS.blocked(entry.id);
      if (remembered) {
        errors.push(new ProviderError(entry.id, "quota", remembered));
        continue;
      }
      const options = llmOptions(entry, this.settings());
      try {
        const text = await provider.generate(messages, key, options, gen);
        const passed = errors.filter((e) => e.kind !== "no_key");
        reportWorker(gen.signal, workerLabel(provider.info.name, modelOf(provider.info, options)), passed);
        return [text, entry.id];
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        console.warn(`LLM provider ${entry.id} failed, trying the next:`, error.message);
        LIMITS.note(error);
        errors.push(error);
      }
    }
    throw new NoProviderError(errors);
  }
}

// -- structured answers ---------------------------------------------------------------------
export const MAX_RETRIES = 2;

/** Parses the JSON object in an LLM answer, tolerating code fences and reasoning blocks. */
export function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .trim()
    .replace(/^```(?:json)?\s*|\s*```$/g, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (error) {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end <= start) throw error;
    return JSON.parse(cleaned.slice(start, end + 1));
  }
}

/** Throws a message describing what is wrong; returns the cleaned value. */
export type Validator<T> = (value: unknown) => T;

export async function generateStructured<T>(
  chain: LlmChain,
  messages: Message[],
  validate: Validator<T>,
  gen: GenerateOptions = {},
): Promise<[T, string]> {
  let history = messages;
  let lastError = "";
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const [text, provider] = await chain.generate(history, { ...gen, jsonMode: true });
    try {
      return [validate(extractJson(text)), provider];
    } catch (error) {
      lastError = (error instanceof Error ? error.message : String(error)).slice(0, 1500);
      history = [
        ...messages,
        { role: "assistant", content: text.slice(0, 6000) },
        {
          role: "user",
          content:
            "Your answer is not valid for the required JSON format. " +
            `Error:\n${lastError}\n\nAnswer again with only the corrected JSON object.`,
        },
      ];
    }
  }
  throw new ProviderError("llm", "bad_response", `invalid JSON after retries: ${lastError}`);
}

// -- manual mode: the user asks a web chat (claude.ai, ChatGPT...) and pastes the answer ------
export const MANUAL_TAIL = "Reply with only the JSON object described above: no introduction, no comments, no Markdown around it.";

/** One text to paste into a web chat: the system rules, the task and the answer format. */
export function manualPromptText(messages: Message[]): string {
  return [...messages.map((m) => m.content.trim()).filter(Boolean), MANUAL_TAIL].join("\n\n");
}

/** Validates a pasted answer; plain text is accepted where the task allows it. */
export function parseManual<T>(text: string, validate: Validator<T>, plain?: (text: string) => unknown): T {
  if (!text.trim()) throw new ProviderError("manual", "bad_response", "the pasted answer is empty");
  try {
    return validate(extractJson(text));
  } catch (error) {
    if (plain) {
      try {
        return validate(plain(text));
      } catch {
        // fall through to the JSON error
      }
    }
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    throw new ProviderError("manual", "bad_response", `the pasted answer is not the expected JSON: ${detail}`);
  }
}

// -- a real request for the Settings check -------------------------------------------------
const PROBE: Message[] = [{ role: "user", content: "Reply with the single word: OK" }];

/**
 * Checks that the service really generates text, not only lists its models (twin of
 * `probe` in engine/storycut_engine/providers/llm/base.py). An empty or odd answer still
 * proves the service generates, so only refusals fail the check.
 */
export async function probe(provider: LlmProvider, key: string | null, options: LlmOptions, status: HealthStatus): Promise<HealthStatus> {
  if (!status.ok) return status;
  try {
    await provider.generate(PROBE, key, options, { temperature: 0, maxTokens: 256 });
  } catch (error) {
    if (!(error instanceof ProviderError) || error.kind === "bad_response") return status;
    return {
      ok: false,
      message: `${error.kind}: the model list answers, but generation fails: ${error.detail}`,
      models: status.models,
    };
  }
  return status;
}
