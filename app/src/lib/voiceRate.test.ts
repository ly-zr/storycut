import { beforeEach, describe, expect, it } from "vitest";
import type { Project } from "../engine/types";
import { favoritesFirst } from "./voicePreview";
import { learnPreviewRate, LANGUAGE_RATE, voiceRate, withVoiceRate } from "./voiceRate";
import { narrationOf, narrationWords } from "./wizard";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
});

const project = (voice: Record<string, unknown>, segments: { text: string; duration_us: number }[] = []): Project =>
  ({
    language: "ru",
    voices: { narrator: { provider: "edge", voice: "ru-RU-DmitryNeural", split: "paragraph", ...voice } },
    pronunciation: {},
    assets: {},
    brief: { narration: { duration_min: 10, pace: "medium" } },
    script: {
      chapters: [
        {
          id: "c",
          title: "C",
          beats: [],
          paragraphs: [
            {
              id: "p",
              text: "x",
              stale: false,
              audio: {
                source_text: "x",
                voice_key: `edge|ru-RU-DmitryNeural|${voice.speed ?? 1}|paragraph`,
                segments: segments.map((s, i) => ({ id: `s${i}`, asset_id: "a", pause_after_us: 0, ...s })),
              },
            },
          ],
        },
      ],
    },
  }) as unknown as Project;

describe("voice rate", () => {
  it("uses the language's rate times the speed without any measurement", () => {
    expect(voiceRate(project({ speed: 1 }))).toEqual({ wpm: LANGUAGE_RATE.ru, source: "language" });
    expect(voiceRate(project({ speed: 1.2 })).wpm).toBe(Math.round(LANGUAGE_RATE.ru * 1.2));
  });

  it("measures the rate from the project's voice-over", () => {
    const text = Array.from({ length: 60 }, (_, i) => `слово${i}`).join(" ");
    const p = project({ speed: 1 }, [{ text, duration_us: 30_000_000 }]);
    expect(voiceRate(p)).toEqual({ wpm: 120, source: "voiceover" });
    // The script's target follows: 10 minutes at 120 words a minute.
    expect(narrationWords(narrationOf(withVoiceRate(p)))).toBe(1200);
  });

  it("learns a voice's rate from a preview and scales it by speed", () => {
    learnPreviewRate({ provider: "edge", voice: "ru-RU-DmitryNeural", speed: 1 }, "раз два три четыре пять шесть", 3.3);
    expect(voiceRate(project({ speed: 1 }))).toEqual({ wpm: 120, source: "voice" });
    expect(voiceRate(project({ speed: 1.1 })).wpm).toBe(132);
  });

  it("puts favourite voices first", () => {
    const voices = [{ provider: "edge", id: "a" }, { provider: "edge", id: "b" }, { provider: "edge", id: "c" }];
    const favorites = [{ provider: "edge" as const, voice: "c", name: "C", language: "ru" as const }];
    expect(favoritesFirst(voices, favorites).map((v) => v.id)).toEqual(["c", "a", "b"]);
  });
});
