// CLIP ranking in the web engine (ADR 0050); the tokenizer fixture is the Python engine's.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HealthStatus, MediaCandidate, ProviderInfo } from "../../engine/types";
import { clipValue, CLIP_WEIGHT, latinText, matchTexts, SceneSearch, SearchCache, type SceneQuery } from "../pipeline/media";
import { MemoryStore } from "../storage";
import { ClipTokenizer, CONTEXT, END, START } from "./clipTokenizer";
import { normalizeSettings } from "./llm";
import { ClipRanker, unit, type Ranker } from "./ranking";

const FIXTURE = new URL("../../../../engine/tests/fixtures/clip_tokens.json", import.meta.url);
const TOKENS = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  vocab: Record<string, number>;
  merges: string[];
  cases: { text: string; ids: number[] }[];
};

describe("CLIP tokenizer", () => {
  it("matches the reference tokenizer like the Python engine", () => {
    const tokenizer = new ClipTokenizer(TOKENS.vocab, TOKENS.merges);
    expect(TOKENS.cases.length).toBeGreaterThanOrEqual(10);
    for (const { text, ids } of TOKENS.cases) expect(tokenizer.encode(text), text).toEqual(ids);
  });

  it("truncates to the context", () => {
    const ids = new ClipTokenizer(TOKENS.vocab, TOKENS.merges).encode("battle of borodino ".repeat(60));
    expect(ids).toHaveLength(CONTEXT);
    expect([ids[0], ids[ids.length - 1]]).toEqual([START, END]);
  });
});

const scene = (patch: Partial<SceneQuery>): SceneQuery => ({
  id: "s1",
  queries: ["x"],
  shot_type: "archive_photo",
  avoid: [],
  describe: [],
  ...patch,
});

const candidate = (id: string, rank: number): MediaCandidate => ({
  id,
  provider: "wikimedia",
  kind: "image",
  title: "",
  page_url: `https://example.org/${id}`,
  thumb_url: `https://thumbs.example.org/${id}.png`,
  download_url: `https://example.org/${id}.jpg`,
  width: 1920,
  height: 1080,
  duration_us: null,
  author: "",
  license: "PD",
  license_url: null,
  attribution: "",
  rank,
});

describe("ranking by meaning", () => {
  it("reads only Latin texts, the shot first", () => {
    expect(latinText("Battle of Borodino, 1812")).toBe(true);
    expect(latinText("Schlacht bei Borodino, Ölgemälde")).toBe(true);
    expect(latinText("Бородинское сражение")).toBe(false);
    expect(latinText("1812")).toBe(false);
    const shot = scene({
      queries: ["Бородино", "Borodino battle painting"],
      describe: ["Russian cavalry charge at Borodino, 1812, oil painting", "Кавалерия"],
    });
    expect(matchTexts(shot)).toEqual(["Russian cavalry charge at Borodino, 1812, oil painting"]);
    expect(matchTexts(scene({ queries: ["Бородино", "Borodino battle painting"] }))).toEqual(["Borodino battle painting"]);
    expect(matchTexts(scene({ queries: ["Бородино"] }))).toEqual([]);
  });

  it("lets what CLIP sees replace most of the source order", () => {
    expect(clipValue(-9, candidate("b", 9), 0.3, 0.25)).toBeGreaterThan(clipValue(0, candidate("a", 0), 0.24, 0.25));
    expect(clipValue(0, candidate("a", 0), 0.26, 0.25)).toBeCloseTo(CLIP_WEIGHT * 0.01, 9);
  });

  it("moves the matching picture up and keeps preview vectors", async () => {
    // Previews are tiny blobs whose first byte is the "redness": red pictures match the text.
    const redness: Record<string, number> = { a: 10, b: 240 };
    const fetched: string[] = [];
    const fetchFn = (async (url: string) => {
      const id = new URL(url).pathname.slice(1).replace(".png", "");
      fetched.push(id);
      if (!(id in redness)) return new Response("no", { status: 404 });
      return new Response(new Uint8Array([redness[id]!]), { headers: { "content-type": "image/png" } });
    }) as typeof fetch;
    const ranker: Ranker = {
      info: { id: "fake" } as ProviderInfo,
      ensure: async () => undefined,
      embedTexts: async (texts) => texts.map(() => unit(new Float32Array([1, 0]))),
      embedImages: async (blobs) =>
        Promise.all(
          blobs.map(async (b) => {
            const r = new Uint8Array(await b.arrayBuffer())[0]!;
            return unit(new Float32Array([r, 255 - r]));
          }),
        ),
      health: async () => ({ ok: true, message: "", models: [] }) as HealthStatus,
    };
    const list = { usable: () => ({ sources: [], skipped: {} }) };
    const search = new SceneSearch(list, new SearchCache(new MemoryStore()), undefined, ranker, fetchFn);
    const scored = new Map<string, [number, MediaCandidate]>([
      ["a", [0, candidate("a", 0)]],
      ["b", [-5, candidate("b", 5)]],
      ["c", [-1, candidate("c", 1)]],
    ]);
    const shot = scene({ queries: ["red thing"], describe: ["a red thing"] });
    await search.rerank(shot, scored);
    // Only the matching picture stays: "a" does not show the scene, "c" had no preview to judge.
    expect([...scored.keys()]).toEqual(["b"]);
    expect(scored.get("b")![0]).toBeGreaterThan(-5);
    scored.set("c", [-1, candidate("c", 1)]);
    fetched.length = 0;
    await search.rerank(shot, scored);
    expect(fetched).toEqual(["c"]);
    const before = structuredClone([...scored.entries()]);
    await search.rerank(scene({ queries: ["Бородино"] }), scored);
    expect([...scored.entries()]).toEqual(before);
  });

  it("turns ranking off when the model cannot be fetched", async () => {
    const fetchFn = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const store = new MemoryStore();
    const list = { usable: () => ({ sources: [], skipped: {} }) };
    const search = new SceneSearch(list, new SearchCache(store), undefined, new ClipRanker(store, fetchFn), fetchFn);
    await search.prepare();
    expect(search.ranking).toBeNull();
    expect(search.rankingError).toMatch(/HTTP 503/);
  });

  it("adds the ranker to old settings, enabled", () => {
    const old = normalizeSettings({ llm: [] }, [], ["wikimedia"], [], ["clip"]);
    expect(old.ranking).toEqual([{ id: "clip", enabled: true, model: "", base_url: "" }]);
    const off = normalizeSettings({ llm: [], ranking: [{ id: "clip", enabled: false, model: "", base_url: "" }] }, [], ["wikimedia"], [], ["clip"]);
    expect(off.ranking?.[0]?.enabled).toBe(false);
  });
});
