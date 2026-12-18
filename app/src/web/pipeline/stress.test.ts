// The web engine's pronunciation.stress must answer like the Python engine: both check
// engine/tests/fixtures/stress_parity.json.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { JobContext } from "../jobQueue";
import { MemoryStore } from "../storage";
import {
  ACCENTS,
  BASE_URL,
  cleanWords,
  FILES,
  neededKeys,
  plusToAcute,
  resolve,
  scanAccents,
  stressHandlers,
  type SmallDictionaries,
  type StressAnswer,
} from "./stress";

const FIXTURE = new URL("../../../../engine/tests/fixtures/stress_parity.json", import.meta.url);
const PARITY = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  small: SmallDictionaries;
  accents: Record<string, string>;
  words: string[];
  clean: string[];
  expected: StressAnswer;
};

const ctx = (params: Record<string, unknown>): JobContext => ({
  jobId: "j",
  params,
  checkpoint: null,
  signal: new AbortController().signal,
  progress: () => undefined,
  saveCheckpoint: async () => undefined,
});

// The same layout as RUAccent's files: one entry per line.
const gz = (data: unknown) => new Blob([gzipSync(JSON.stringify(data, null, 1))]);

const filesOf = (): Record<string, Blob> => ({
  "accents_nn.json.gz": gz(PARITY.small.accents_nn),
  "omographs.json.gz": gz(PARITY.small.omographs),
  "yo_words.json.gz": gz(PARITY.small.yo_words),
  "yo_homographs.json.gz": gz(PARITY.small.yo_homographs),
  [ACCENTS]: gz(PARITY.accents),
});

describe("automatic stress (parity with the Python engine)", () => {
  it("cleans words the same way", () => {
    expect(cleanWords(PARITY.words)).toEqual(PARITY.clean);
  });

  it("resolves words the same way", () => {
    expect(resolve(PARITY.clean, PARITY.small, PARITY.accents)).toEqual(PARITY.expected);
  });

  it("asks the big file for ё forms and parts", () => {
    const keys = neededKeys(["черный", "все", "русско-турецкий"], PARITY.small);
    for (const k of ["черный", "чёрный", "все", "всё", "русско", "турецкий"]) expect(keys.has(k)).toBe(true);
  });

  it("writes stress as an acute accent, none where it says nothing", () => {
    expect(plusToAcute("з+амок")).toBe("за́мок");
    expect(plusToAcute("ч+ёрный")).toBe("чёрный");
    expect(plusToAcute("н+а")).toBe("на");
    expect(plusToAcute("п+о-м+оему")).toBe("по-мо́ему");
  });

  it("keeps only the needed lines of a gzipped file", async () => {
    const found = await scanAccents(gz(PARITY.accents), new Set(["москва", "чёрный", "нет"]));
    expect(found).toEqual({ москва: "москв+а", чёрный: "ч+ёрный" });
  });
});

describe("pronunciation.stress job", () => {
  it("downloads the dictionaries once and answers", async () => {
    const store = new MemoryStore();
    const asked: string[] = [];
    const files = filesOf();
    const fetchFn = (async (url: string) => {
      asked.push(url);
      return new Response(files[url.slice(BASE_URL.length)]);
    }) as unknown as typeof fetch;
    const handler = stressHandlers(store, fetchFn)["pronunciation.stress"]!;
    expect(await handler(ctx({ language: "ru", words: PARITY.words }))).toEqual(PARITY.expected);
    expect(asked.sort()).toEqual(FILES.map((f) => BASE_URL + f).sort());
    await handler(ctx({ language: "ru", words: ["москва"] }));
    expect(asked).toHaveLength(FILES.length);
  });

  it("is for Russian only", async () => {
    const handler = stressHandlers(new MemoryStore(), fetch)["pronunciation.stress"]!;
    await expect(handler(ctx({ language: "en", words: ["castle"] }))).rejects.toThrow();
  });
});
