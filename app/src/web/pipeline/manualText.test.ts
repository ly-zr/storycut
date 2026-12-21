import { describe, expect, it } from "vitest";
import { MANUAL_TAIL, ProviderError, type LlmChain } from "../providers/llm";
import type { JobContext } from "../jobQueue";
import { plainParagraphs, writingHandlers } from "./writing";

const PARAMS = {
  language: "ru",
  topic: { title: "Падение Константинополя" },
  narration: { duration_min: 10 },
  concept: { title: "1453", chapters: [{ title: "Осада" }, { title: "Штурм" }] },
  chapter_index: 0,
};
const noChain = {
  generate: () => {
    throw new Error("manual mode must not call the text models");
  },
} as unknown as LlmChain;
const run = (params: Record<string, unknown>) =>
  writingHandlers(noChain)["script.chapter"]!({ params, progress: () => {}, signal: undefined } as unknown as JobContext) as Promise<
    Record<string, unknown>
  >;

describe("manual text mode (ADR 0070)", () => {
  it("returns the prompt for a web chat", async () => {
    const result = await run({ ...PARAMS, manual: "prompt" });
    const prompt = String(result.manual_prompt);
    expect(prompt).toContain("Осада");
    expect(prompt.endsWith(MANUAL_TAIL)).toBe(true);
  });

  it("takes pasted JSON or plain text", async () => {
    expect((await run({ ...PARAMS, manual_answer: '{"paragraphs": ["Один.", "Два."]}' })).paragraphs).toEqual(["Один.", "Два."]);
    expect(plainParagraphs("## Глава 1\n\nПервый абзац\nпродолжается.\n\n**Осада**\n\nВторой абзац.").paragraphs).toEqual([
      "Первый абзац продолжается.",
      "Второй абзац.",
    ]);
  });

  it("explains an empty answer", async () => {
    await expect(run({ ...PARAMS, manual_answer: " " })).rejects.toBeInstanceOf(ProviderError);
  });
});
