import { describe, expect, it } from "vitest";
import { healthHint } from "./healthHint";

describe("healthHint", () => {
  it("names the cause of a failed check", () => {
    expect(healthHint("quota: generation fails: HTTP 429", "gemini", "free_api")).toBe("quota");
    expect(healthHint("billing: HTTP 402", "mistral", "free_api")).toBe("billingMistral");
    expect(healthHint("billing: HTTP 402", "other", "free_api")).toBe("billing");
    expect(healthHint("unavailable: ConnectError", "ollama", "local")).toBe("notRunning");
    expect(healthHint("unavailable: HTTP 503", "groq", "free_api")).toBe("unavailable");
    expect(healthHint("auth: HTTP 401", "groq", "free_api")).toBe("auth");
    expect(healthHint("something odd", "groq", "free_api")).toBeNull();
  });
});
