import { describe, expect, it } from "vitest";
import type { JobContext } from "../jobQueue";
import { MemoryStore } from "../storage";
import { mediaKey } from "./media";
import type { RecognizedWord } from "./voice";
import { IMPORT_RATE, paragraphsFromWords, pieceBoundaries, planParts, voiceImportHandler } from "./voiceImport";

const heard = (...words: [string, number, number][]): RecognizedWord[] =>
  words.map(([text, s, e]) => ({ text, start_us: Math.round(s * 1e6), end_us: Math.round(e * 1e6) }));

function ctx(params: Record<string, unknown>): JobContext {
  return {
    jobId: "job1",
    params,
    checkpoint: null,
    signal: new AbortController().signal,
    progress: () => undefined,
    saveCheckpoint: async () => undefined,
  };
}

describe("voice-over import (web)", () => {
  it("follows the script and cuts in the silence, like the desktop engine", () => {
    const words = heard(["The", 0.2, 0.4], ["fleet", 0.4, 0.8], ["sailed.", 0.8, 1.2], ["At", 2.0, 2.2], ["dawn", 2.2, 2.6], ["it", 2.6, 2.7], ["rained.", 2.7, 3.0]);
    const parts = planParts(words, [{ id: "p1", text: "The fleet sailed." }, { id: "p2", text: "At dawn it rained." }], 3_500_000);
    expect(parts.map((p) => [p.id, p.start_us, p.end_us])).toEqual([
      ["p1", 0, 1_600_000],
      ["p2", 1_600_000, 3_500_000],
    ]);
    expect(parts[1]!.words[0]).toEqual({ text: "At", start_us: 400_000, end_us: 600_000 });
    expect(() => planParts([], [], 0)).toThrow();
  });

  it("makes paragraphs of whole sentences from recognized text", () => {
    const words: RecognizedWord[] = [];
    let at = 0;
    for (let s = 0; s < 12; s++) {
      for (let i = 0; i < 10; i++) words.push({ text: `w${i}${i === 9 ? "." : ""}`, start_us: Math.round((at + i * 0.3) * 1e6), end_us: Math.round((at + i * 0.3 + 0.25) * 1e6) });
      at += 4;
    }
    const groups = paragraphsFromWords(words);
    expect(groups.flat()).toHaveLength(120);
    expect(groups.every((g) => g.length >= 40 && g.length <= 90)).toBe(true);
  });

  it("cuts recognition pieces at the quietest moment", () => {
    const rate = 100;
    const samples = new Float32Array(rate * 700).fill(0.5);
    samples.fill(0, rate * 305, rate * 306);
    const [first, ...rest] = pieceBoundaries(samples, rate);
    expect(rest).toHaveLength(1);
    expect(first! / rate).toBeGreaterThanOrEqual(305);
    expect(first! / rate).toBeLessThan(306);
  });

  it("recognizes the audio in pieces and stores a WAV per paragraph", async () => {
    const store = new MemoryStore();
    await store.put("media", mediaKey("p1", "media/voice.mp3"), new Blob(["x"]));
    const seconds = 400;
    const samples = new Float32Array(IMPORT_RATE * seconds);
    const pieces: number[] = [];
    const groq = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const file = (init!.body as FormData).get("file") as Blob;
      pieces.push(file.size);
      const words = pieces.length === 1 ? [{ word: "One", start: 1, end: 1.5 }, { word: "two.", start: 1.5, end: 2 }] : [{ word: "Three.", start: 3, end: 3.5 }];
      return new Response(JSON.stringify({ words }), { status: 200 });
    }) as typeof fetch;
    const handler = voiceImportHandler(store, groq, () => "key", () => "p1", async () => samples);
    const params = { directory: "browser://p1", path: "media/voice.mp3", language: "en", paragraphs: [{ id: "a", text: "One two." }, { id: "b", text: "Three." }] };
    const result = (await handler(ctx(params))) as { duration_us: number; parts: { id: string; path: string; start_us: number; duration_us: number; words: { start_us: number }[] }[] };
    expect(pieces).toHaveLength(2);
    expect(result.duration_us).toBe(seconds * 1e6);
    expect(result.parts.map((p) => p.id)).toEqual(["a", "b"]);
    const second = result.parts[1]!;
    // "Three." is in the second piece (it starts near 300 s): its time is moved by the piece start.
    expect(second.start_us + second.words[0]!.start_us).toBeGreaterThan(290e6);
    const wav = await store.get<Blob>("media", mediaKey("p1", second.path));
    expect(wav!.size).toBe(44 + Math.round((second.duration_us / 1e6) * IMPORT_RATE) * 2);
    await expect(voiceImportHandler(store, groq, () => null, () => "p1", async () => samples)(ctx(params))).rejects.toThrow(/Groq/);
    await expect(handler(ctx({ ...params, path: "../x" }))).rejects.toThrow(/outside/);
  });
});
