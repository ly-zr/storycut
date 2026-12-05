import { describe, expect, it } from "vitest";
import {
  buildLlmProviders,
  defaultProviderSettings,
  extractJson,
  generateStructured,
  LlmChain,
  NoProviderError,
} from "./llm";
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
    expect(url).toContain("/models/gemini-2.5-flash:generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("g");
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction.parts[0].text).toBe("sys");
    expect(body.generationConfig.responseMimeType).toBe("application/json");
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
    expect(kinds).toEqual(["gemini:auth", "groq:no_key", "openrouter:no_key"]);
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
