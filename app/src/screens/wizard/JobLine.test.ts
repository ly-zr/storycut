import { describe, expect, it } from "vitest";
import { llmFailures } from "./JobLine";

describe("llmFailures", () => {
  it("names the providers that had a key but failed", () => {
    const error =
      "no text provider could answer: gemini: quota (HTTP 429: {  \"error\": { \"code\": 429 } }); groq: no_key (API key is not set); openrouter: no_key (API key is not set)";
    expect(llmFailures(error)).toEqual([{ provider: "gemini", kind: "quota" }]);
  });

  it("is empty when only keys are missing or nothing is enabled", () => {
    expect(llmFailures("no text provider could answer: gemini: no_key (API key is not set); groq: no_key (API key is not set)")).toEqual([]);
    expect(llmFailures("no text provider could answer: no text provider is enabled — open Settings → AI providers")).toEqual([]);
    expect(llmFailures("FFmpeg was not found")).toEqual([]);
  });

  it("keeps several failures in chain order", () => {
    const error = "no text provider could answer: gemini: unavailable (HTTP 503: overloaded); groq: auth (HTTP 401: invalid key)";
    expect(llmFailures(error)).toEqual([
      { provider: "gemini", kind: "unavailable" },
      { provider: "groq", kind: "auth" },
    ]);
  });
});
