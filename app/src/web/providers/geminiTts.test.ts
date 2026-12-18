import { describe, expect, it } from "vitest";
import { geminiTts, pacePrompt, splitText } from "./geminiTts";

const answer = (bytes: number) => {
  let raw = "";
  for (let i = 0; i < bytes; i++) raw += "\0";
  return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: btoa(raw) } }] } }] };
};

describe("geminiTts", () => {
  it("splits long text between sentences", () => {
    const text = "One two three. ".repeat(50);
    const pieces = splitText(text, 100);
    expect(pieces.every((p) => p.length <= 100)).toBe(true);
    expect(pieces.join(" ").split(/\s+/)).toEqual(text.trim().split(/\s+/));
  });

  it("asks for the pace in words", () => {
    expect(pacePrompt("x", 1.1)).toContain("faster");
    expect(pacePrompt("x", 0.8)).toContain("slowly");
  });

  it("wraps PCM into WAV with the right duration", async () => {
    const calls: RequestInit[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response(JSON.stringify(answer(48_000)), { status: 200 });
    }) as unknown as typeof fetch;
    const audio = await geminiTts(fetchFn, () => "k").synthesize("Привет.", "Kore", 1);
    expect(audio.ext).toBe("wav");
    expect(audio.duration_us).toBe(1_000_000);
    expect(audio.blob.size).toBe(48_044);
    expect((calls[0]!.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
  });

  it("needs the key", async () => {
    await expect(geminiTts(fetch, () => null).synthesize("x", "Kore", 1)).rejects.toThrow(/Gemini key/);
  });
});
