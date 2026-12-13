import { describe, expect, it } from "vitest";
import type { Project } from "../engine/types";
import { checkLimit, GEMINI_TTS_DAILY_CHARS, scriptChars, voiceLimit } from "./voiceLimits";

describe("voice limits", () => {
  it("local and Edge voices are unlimited, Gemini TTS has a daily limit", () => {
    for (const id of ["edge", "piper", "chatterbox", "kokoro"]) expect(voiceLimit(id)).toEqual({ kind: "unlimited" });
    expect(voiceLimit("gemini_tts")).toEqual({ kind: "daily", chars: GEMINI_TTS_DAILY_CHARS });
  });

  it("checks a script against the limit", () => {
    expect(checkLimit({ kind: "unlimited" }, 1e9)).toEqual({ fits: true, days: 1 });
    expect(checkLimit({ kind: "daily", chars: 7000 }, 7000)).toEqual({ fits: true, days: 1 });
    expect(checkLimit({ kind: "daily", chars: 7000 }, 10000)).toEqual({ fits: false, days: 2 });
  });

  it("counts the script's characters", () => {
    const p = (text: string) => ({ id: text, text, stale: false });
    const project = { script: { chapters: [{ paragraphs: [p(" abc "), p("de")] }, { paragraphs: [p("f")] }] } } as unknown as Project;
    expect(scriptChars(project)).toBe(6);
    expect(scriptChars({ script: {} } as unknown as Project)).toBe(0);
  });
});
