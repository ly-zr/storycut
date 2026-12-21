import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS } from "./limits";

// Remembered limits are engine-wide: no test sees another's. Busy services are asked again
// after a pause; tests do not wait for it.
beforeEach(() => {
  LIMITS.clear();
  RETRY_DELAYS_S.splice(0, RETRY_DELAYS_S.length, 0, 0);
});
import {
  anthropicBody,
  anthropicText,
  buildLlmProviders,
  customLlm,
  normalizeSettings,
  validCustomLlm,
  defaultProviderSettings,
  extractJson,
  generateStructured,
  LlmChain,
  gemini,
  groq,
  NoProviderError,
  ProviderError,
  pickModel,
  probe,
  RETRY_DELAYS_S,
} from "./llm";
import { setReporter, type Fallback } from "./limits";
import type { ProviderSettings } from "../../engine/types";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const geminiAnswer = (text: string) => json(200, { candidates: [{ content: { parts: [{ text }] } }] });
const openAiAnswer = (text: string) => json(200, { choices: [{ message: { content: text } }] });

function chain(handler: Handler, keys: Record<string, string> = { gemini: "g", groq: "q" }, settings?: ProviderSettings) {
  const fetchFn = (async (url: string, init: RequestInit) => handler(String(url), init)) as typeof fetch;
  const current = settings ?? defaultProviderSettings();
  return new LlmChain(buildLlmProviders(fetchFn), () => current, (id) => keys[id] ?? null);
}

describe("LLM chain", () => {
  it("calls Gemini with system instruction and JSON mode", async () => {
    const calls: [string, RequestInit][] = [];
    const c = chain((url, init) => {
      calls.push([url, init]);
      return geminiAnswer('{"ok":true}');
    });
    const result = await c.generate(
      [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ],
      { jsonMode: true },
    );
    expect(result).toEqual(['{"ok":true}', "gemini"]);
    const [url, init] = calls[0]!;
    expect(url).toContain("/models/gemini-flash-latest:generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("g");
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction.parts[0].text).toBe("sys");
    expect(body.generationConfig.responseMimeType).toBe("application/json");
  });

  it("sends Workers AI text through the Cloudflare picture Worker with the shared key", async () => {
    const calls: [string, RequestInit][] = [];
    const settings: ProviderSettings = {
      llm: [{ id: "workers_ai", enabled: true, model: "", base_url: "" }],
      media: [],
      image: [{ id: "cloudflare", enabled: true, model: "", base_url: "https://w.example.dev/" }],
    };
    const c = chain(
      (url, init) => {
        calls.push([url, init]);
        return openAiAnswer("hi");
      },
      { cloudflare: "worker-secret" },
      settings,
    );
    expect(await c.generate([{ role: "user", content: "x" }])).toEqual(["hi", "workers_ai"]);
    expect(calls[0]![0]).toBe("https://w.example.dev/v1/chat/completions");
    expect((calls[0]![1].headers as Record<string, string>).Authorization).toBe("Bearer worker-secret");
    expect(JSON.parse(String(calls[0]![1].body)).model).toBe("@cf/openai/gpt-oss-120b");
  });

  it("falls back to the next provider on quota errors", async () => {
    const c = chain((url) => (url.includes("googleapis") ? json(429, {}) : openAiAnswer("hello")));
    expect(await c.generate([{ role: "user", content: "x" }])).toEqual(["hello", "groq"]);
  });

  it("explains every failure", async () => {
    const c = chain(() => json(401, {}), { gemini: "g" });
    const error = await c.generate([{ role: "user", content: "x" }]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NoProviderError);
    const kinds = (error as NoProviderError).errors.map((e) => `${e.provider}:${e.kind}`);
    expect(kinds).toEqual(["gemini:auth", "groq:no_key", "mistral:no_key", "cerebras:no_key", "workers_ai:no_key", "openrouter:no_key"]);
  });

  it("treats a network (CORS) failure as unavailable", async () => {
    const c = chain(() => {
      throw new TypeError("Failed to fetch");
    }, { groq: "q" });
    const error = (await c.generate([{ role: "user", content: "x" }]).catch((e: unknown) => e)) as NoProviderError;
    expect(error.errors.find((e) => e.provider === "groq")?.kind).toBe("unavailable");
  });

  it("retries a structured answer with the validation error", async () => {
    const answers = ['{"items": []}', '```json\n{"items": [1]}\n```'];
    const prompts: string[] = [];
    const c = chain((_url, init) => {
      const body = JSON.parse(String(init.body));
      prompts.push(body.contents.at(-1).parts[0].text);
      return geminiAnswer(answers.shift()!);
    });
    const [value] = await generateStructured(c, [{ role: "user", content: "go" }], (v) => {
      const items = (v as { items: number[] }).items;
      if (!items.length) throw new Error("items: empty");
      return items;
    });
    expect(value).toEqual([1]);
    expect(prompts[1]).toContain("items: empty");
  });

  it("extracts JSON from wrapped answers", () => {
    expect(extractJson('<think>{"x"}</think> Sure: {"a": 1} ok')).toEqual({ a: 1 });
  });
});

describe("retired default models", () => {
  const groqModels = () => json(200, { data: [{ id: "whisper-large-v3" }, { id: "qwen/qwen3-32b" }, { id: "llama-3.1-8b-instant" }] });

  it("picks the best available chat model", () => {
    expect(pickModel(["whisper-large-v3", "llama-3.1-8b-instant", "qwen/qwen3-32b"], ["gone", "qwen/qwen3-32b"])).toBe("qwen/qwen3-32b");
    expect(pickModel(["whisper-large-v3", "gemma-3", "gemini-9-flash"], [], /flash/)).toBe("gemini-9-flash");
    expect(pickModel(["whisper-large-v3"], [])).toBeNull();
  });

  it("reports a replacement in the health check instead of failing", async () => {
    const provider = groq((async () => groqModels()) as unknown as typeof fetch);
    const status = await provider.health("k", {});
    expect(status).toMatchObject({ ok: true, message: "qwen/qwen3-32b" });
    // A model the user chose is checked as it is.
    expect(await provider.health("k", { model: "llama-3.3-70b-versatile" })).toMatchObject({ ok: false });
  });

  it("retries a request with an available model when the default one is gone", async () => {
    const models: string[] = [];
    const provider = groq((async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/models")) return groqModels();
      const model = JSON.parse(String(init.body)).model as string;
      models.push(model);
      return model === "qwen/qwen3-32b"
        ? openAiAnswer("ok")
        : json(400, { error: { message: `The model ${model} has been decommissioned`, code: "model_decommissioned" } });
    }) as unknown as typeof fetch);
    expect(await provider.generate([{ role: "user", content: "x" }], "k", {}, {})).toBe("ok");
    expect(await provider.generate([{ role: "user", content: "x" }], "k", {}, {})).toBe("ok");
    // The replacement is remembered: the second request goes straight to it.
    expect(models).toEqual(["openai/gpt-oss-120b", "qwen/qwen3-32b", "qwen/qwen3-32b"]);
    // A model the user chose is not replaced.
    await expect(provider.generate([{ role: "user", content: "x" }], "k", { model: "gone" }, {})).rejects.toThrow(/decommissioned/);
  });

  it("follows the model a service suggests and tries several", async () => {
    const urls: string[] = [];
    const provider = gemini((async (url: string) => {
      if (String(url).includes("/models?")) {
        const names = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-3.5-flash-lite"];
        return json(200, { models: names.map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ["generateContent"] })) });
      }
      urls.push(String(url));
      if (String(url).includes("gemini-3.5-flash-lite")) return geminiAnswer("ok");
      return json(404, {
        error: { code: 404, message: "This model is no longer available to new users. Please use models/gemini-3.5-flash-lite instead." },
      });
    }) as unknown as typeof fetch);
    expect(await provider.generate([{ role: "user", content: "x" }], "k", {}, {})).toBe("ok");
    expect(urls.map((u) => u.split("/models/")[1]!.split(":")[0])).toEqual(["gemini-flash-latest", "gemini-3.5-flash-lite"]);
  });

  it("asks Groq again without strict JSON when it refuses the answer", async () => {
    const bodies: Record<string, unknown>[] = [];
    const provider = groq((async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      return body.response_format
        ? json(400, { error: { message: "Failed to validate JSON", code: "json_validate_failed", failed_generation: "" } })
        : openAiAnswer('{"ok":true}');
    }) as unknown as typeof fetch);
    expect(await provider.generate([{ role: "user", content: "x" }], "k", {}, { jsonMode: true })).toBe('{"ok":true}');
    expect(bodies.map((b) => Boolean(b.response_format))).toEqual([true, false]);
    expect(bodies[0]!.reasoning_effort).toBe("low");
  });
});

describe("anthropic", () => {
  it("sends system rules apart and no sampling settings", () => {
    const body = anthropicBody("claude-opus-5-5", [{ role: "system", content: "sys" }, { role: "user", content: "hi" }], 8192, true);
    expect(body.system).toMatch(/^sys[\s\S]*JSON/);
    expect(body.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(body).not.toHaveProperty("temperature");
    expect(body.max_tokens).toBe(16000);
  });

  it("reads text blocks and turns a refusal into a provider error", () => {
    expect(anthropicText({ stop_reason: "end_turn", content: [{ type: "thinking" }, { type: "text", text: "ok" }] })).toBe("ok");
    expect(() => anthropicText({ stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] })).toThrow(ProviderError);
  });
});

describe("custom text services", () => {
  it("validates like the Python engine and keeps valid ones in the settings", () => {
    expect(validCustomLlm({ id: "custom_x", name: " X ", base_url: "http://127.0.0.1:1234/v1" })).toEqual({
      id: "custom_x",
      name: "X",
      base_url: "http://127.0.0.1:1234/v1",
      model: "",
      needs_key: true,
    });
    expect(validCustomLlm({ id: "x", name: "X", base_url: "http://a" })).toBeNull();
    expect(validCustomLlm({ id: "custom_x", name: "X", base_url: "ftp://a" })).toBeNull();
    const settings = normalizeSettings(
      { llm: [], custom_llm: [{ id: "custom_x", name: "X", base_url: "http://a/v1", model: "", needs_key: false }] },
      ["custom_x"],
    );
    expect(settings.custom_llm).toHaveLength(1);
    expect(settings.llm[0]).toMatchObject({ id: "custom_x", enabled: false });
  });

  it("calls the service's chat endpoint with its model", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      expect(JSON.parse(String(init?.body)).model).toBe("m1");
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), { status: 200 });
    }) as typeof fetch;
    const provider = customLlm(fetchFn, { id: "custom_x", name: "X", base_url: "http://a/v1/", model: "m1", needs_key: false });
    expect(await provider.generate([{ role: "user", content: "x" }], null, {}, {})).toBe("hi");
    expect(calls).toEqual(["http://a/v1/chat/completions"]);
  });
});

describe("busy services and real errors", () => {
  it("asks a busy service again", async () => {
    let calls = 0;
    const c = chain(() => (++calls < 3 ? json(503, { error: { message: "The model is overloaded." } }) : geminiAnswer("ok")));
    expect(await c.generate([{ role: "user", content: "x" }])).toEqual(["ok", "gemini"]);
    expect(calls).toBe(3);
  });

  it("swaps an overloaded default model for this request only", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      if (!String(url).includes(":generateContent")) {
        return json(200, {
          models: ["gemini-flash-latest", "gemini-2.5-flash"].map((m) => ({ name: `models/${m}`, supportedGenerationMethods: ["generateContent"] })),
        });
      }
      const model = /models\/([^:]+):/.exec(String(url))![1]!;
      seen.push(model);
      return model === "gemini-flash-latest" ? json(503, { error: { status: "UNAVAILABLE" } }) : geminiAnswer("ok");
    }) as unknown as typeof fetch;
    const provider = gemini(fetchFn);
    expect(await provider.generate([{ role: "user", content: "x" }], "k", {}, {})).toBe("ok");
    expect(seen).toEqual(["gemini-flash-latest", "gemini-flash-latest", "gemini-flash-latest", "gemini-2.5-flash"]);
    await provider.generate([{ role: "user", content: "x" }], "k", {}, {});
    expect(seen[4]).toBe("gemini-flash-latest");
  });

  it("names a missing plan (402) and passes its text to the job", async () => {
    const settings = defaultProviderSettings();
    settings.llm = [
      { id: "mistral", enabled: true, model: "", base_url: "" },
      { id: "groq", enabled: true, model: "", base_url: "" },
    ] as ProviderSettings["llm"];
    const c = chain((url) => (url.includes("mistral") ? json(402, { message: "You need a subscription" }) : openAiAnswer("ok")), { mistral: "m", groq: "g" }, settings);
    const controller = new AbortController();
    const reported: Fallback[][] = [];
    setReporter(controller.signal, (_worker, fallbacks) => reported.push(fallbacks));
    expect(await c.generate([{ role: "user", content: "x" }], { signal: controller.signal })).toEqual(["ok", "groq"]);
    expect(reported[0]![0]).toMatchObject({ provider: "mistral", kind: "billing" });
    expect(reported[0]![0]!.message).toContain("You need a subscription");
  });

  it("checks a service with a real request", async () => {
    const provider = buildLlmProviders((async (url: string) =>
      String(url).endsWith("/models") ? json(200, { data: [{ id: "mistral-medium-latest" }] }) : json(402, { message: "You need a subscription" })) as unknown as typeof fetch).get("mistral")!;
    const status = await provider.health("m", {});
    expect(status.ok).toBe(true);
    const checked = await probe(provider, "m", {}, status);
    expect(checked.ok).toBe(false);
    expect(checked.message).toMatch(/^billing:.*You need a subscription/);
  });
});
