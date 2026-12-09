// LLM providers of the web version: the TypeScript twin of
// engine/storycut_engine/providers/llm. Same ids, defaults, chain and error kinds.
// All calls go straight from the browser to the service (they allow CORS); Ollama needs
// OLLAMA_ORIGINS to include this site.

import type { ChainEntry, HealthStatus, ProviderInfo, ProviderSettings } from "../../engine/types";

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

export type ErrorKind = "no_key" | "auth" | "quota" | "unavailable" | "bad_request" | "bad_response";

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
  if (status === 429) return "quota";
  if (status >= 500 || status === 404 || status === 408) return "unavailable";
  return "bad_request";
}

async function call(
  fetchFn: FetchFn,
  provider: string,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    // In a browser a CORS refusal looks the same as a network failure.
    throw new ProviderError(provider, "unavailable", `network error: ${String(error)}`);
  }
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

export function gemini(fetchFn: FetchFn): LlmProvider {
  const self: LlmProvider = {
    info: info({
      id: "gemini",
      name: "Google Gemini",
      mode: "free_api",
      key_url: "https://aistudio.google.com/apikey",
      default_model: "gemini-2.5-flash",
    }),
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
      const data = await postJson(
        fetchFn,
        "gemini",
        `${GEMINI}/models/${modelOf(self.info, options)}:generateContent`,
        body,
        { "x-goog-api-key": apiKey },
        gen.signal,
      );
      return geminiText(data);
    },
    async health(key, options) {
      const apiKey = requireKey(self.info, key);
      const data = await call(fetchFn, "gemini", `${GEMINI}/models?pageSize=200`, {
        headers: { "x-goog-api-key": apiKey },
      });
      const models = ((data.models as Record<string, unknown>[] | undefined) ?? [])
        .filter((m) => ((m.supportedGenerationMethods as string[] | undefined) ?? []).includes("generateContent"))
        .map((m) => String(m.name ?? "").replace(/^models\//, ""));
      return checkModel(self.info, options, models);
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

// -- OpenAI-compatible: Groq, OpenRouter ----------------------------------------------------
function openAiCompatible(
  fetchFn: FetchFn,
  providerInfo: ProviderInfo,
  baseUrl: string,
  supportsJsonMode: boolean,
  modelFilter?: string,
): LlmProvider {
  const headers = (key: string): Record<string, string> => ({
    Authorization: `Bearer ${key}`,
    ...(providerInfo.id === "openrouter" ? { "X-Title": "StoryCut" } : {}),
  });
  const self: LlmProvider = {
    info: providerInfo,
    async generate(messages, key, options, gen) {
      const apiKey = requireKey(providerInfo, key);
      const body: Record<string, unknown> = {
        model: modelOf(providerInfo, options),
        messages,
        temperature: gen.temperature ?? 0.8,
        max_tokens: gen.maxTokens ?? 8192,
      };
      if (gen.jsonMode && supportsJsonMode) body.response_format = { type: "json_object" };
      const data = await postJson(fetchFn, providerInfo.id, `${baseUrl}/chat/completions`, body, headers(apiKey), gen.signal);
      if ("error" in data) throw new ProviderError(providerInfo.id, "unavailable", JSON.stringify(data.error).slice(0, 300));
      const choice = ((data.choices as Record<string, unknown>[] | undefined) ?? [])[0];
      if (!choice) throw new ProviderError(providerInfo.id, "bad_response", "no choices in the answer");
      const text = (choice.message as { content?: string } | undefined)?.content ?? "";
      if (!text) throw new ProviderError(providerInfo.id, "bad_response", `empty answer (${String(choice.finish_reason)})`);
      return text;
    },
    async health(key, options) {
      const apiKey = requireKey(providerInfo, key);
      const data = await call(fetchFn, providerInfo.id, `${baseUrl}/models`, { headers: headers(apiKey) });
      let models = ((data.data as { id?: string }[] | undefined) ?? []).map((m) => String(m.id));
      if (modelFilter) models = models.filter((m) => m.includes(modelFilter));
      return checkModel(providerInfo, options, models);
    },
  };
  return self;
}

export const groq = (fetchFn: FetchFn) =>
  openAiCompatible(
    fetchFn,
    info({
      id: "groq",
      name: "Groq",
      mode: "free_api",
      key_url: "https://console.groq.com/keys",
      default_model: "llama-3.3-70b-versatile",
    }),
    "https://api.groq.com/openai/v1",
    true,
  );

export const openrouter = (fetchFn: FetchFn) =>
  openAiCompatible(
    fetchFn,
    info({
      id: "openrouter",
      name: "OpenRouter (free models)",
      mode: "free_api",
      key_url: "https://openrouter.ai/keys",
      default_model: "meta-llama/llama-3.3-70b-instruct:free",
    }),
    "https://openrouter.ai/api/v1",
    false, // free models differ in JSON-mode support; the prompt asks for JSON instead
    ":free",
  );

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

export function buildLlmProviders(fetchFn: FetchFn): Map<string, LlmProvider> {
  return new Map([gemini(fetchFn), groq(fetchFn), openrouter(fetchFn), ollama(fetchFn)].map((p) => [p.info.id, p]));
}

// -- settings and chain ---------------------------------------------------------------------
export const DEFAULT_LLM_CHAIN = ["gemini", "groq", "openrouter", "ollama"];
/** Search order of media sources: archives first (docs/pipeline.md, step 7). */
export const DEFAULT_MEDIA_CHAIN = ["wikimedia", "met", "smithsonian", "europeana", "pexels", "pixabay", "nasa", "internet_archive", "freesound"];

/** Rankers of found pictures (CLIP in WebAssembly, ADR 0050): on by default. */
export const DEFAULT_RANKING_CHAIN = ["clip"];

export function defaultProviderSettings(): ProviderSettings {
  return {
    llm: DEFAULT_LLM_CHAIN.map((id) => ({ id, enabled: id !== "ollama", model: "", base_url: "" })),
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
): ProviderSettings {
  const media = settings.media ?? DEFAULT_MEDIA_CHAIN.map((id) => ({ id, enabled: true, model: "", base_url: "" }));
  const normalized: ProviderSettings = {
    llm: normalizeChain(settings.llm, knownLlm, false),
    media: normalizeChain(media, knownMedia, true),
  };
  // Image generators send prompts to a service: they start disabled (ADR 0044).
  if (knownImage.length) normalized.image = normalizeChain(settings.image, knownImage, false);
  // Rankers run in the browser and send nothing anywhere: they start enabled.
  if (knownRanking.length) normalized.ranking = normalizeChain(settings.ranking, knownRanking, true);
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
      const key = this.keyFor(entry.id);
      if (provider.info.needs_key && !key) {
        errors.push(new ProviderError(entry.id, "no_key", "API key is not set"));
        continue;
      }
      try {
        const text = await provider.generate(messages, key, { model: entry.model, base_url: entry.base_url }, gen);
        return [text, entry.id];
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        console.warn(`LLM provider ${entry.id} failed, trying the next:`, error.message);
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
