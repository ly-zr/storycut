// The web engine's maps.borders must build the same file as the Python engine: both check
// engine/tests/fixtures/borders_parity.json (written by the Python side).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { JobContext } from "../jobQueue";
import { MemoryStore } from "../storage";
import { bordersHandlers, buildSnapshot, chainRings, checkRequest, decimalDate, selectStates, simplify, type OverpassAnswer } from "./borders";
import { mediaKey } from "./media";

const FIXTURE = new URL("../../../../engine/tests/fixtures/borders_parity.json", import.meta.url);
const PARITY = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  dates: { input: string; decimal: number | null }[];
  simplify: { points: [number, number][]; tolerance: number; expected: [number, number][] }[];
  snapshot: { tags: OverpassAnswer; geometry: OverpassAnswer; area: number[]; dates: string[]; selected: number[]; expected: unknown };
};

const ctx = (params: Record<string, unknown>): JobContext => ({
  jobId: "j",
  params,
  checkpoint: null,
  signal: new AbortController().signal,
  progress: () => undefined,
  saveCheckpoint: async () => undefined,
});

describe("historical borders (parity with the Python engine)", () => {
  it("reads dates the same way", () => {
    for (const c of PARITY.dates) expect(decimalDate(c.input)).toBe(c.decimal);
  });

  it("simplifies the same way", () => {
    for (const c of PARITY.simplify) expect(simplify(c.points, c.tolerance)).toEqual(c.expected);
  });

  it("builds the same snapshot", () => {
    const c = PARITY.snapshot;
    expect(selectStates(c.tags, c.dates)).toEqual(c.selected);
    expect(buildSnapshot(c.tags, c.geometry, c.area, c.dates)).toEqual(c.expected);
  });

  it("chains rings by end nodes", () => {
    expect(
      chainRings([
        [1, [1, 2]],
        [2, [3, 2]],
        [3, [3, 1]],
        [4, [7, 8]],
      ]),
    ).toEqual([
      [
        [1, false],
        [2, true],
        [3, false],
      ],
    ]);
  });

  it("checks requests", () => {
    const good = { path: "maps/borders_a.json", area: [0, 0, 10, 10], dates: ["1812"] };
    expect(checkRequest(good).path).toBe("maps/borders_a.json");
    for (const bad of [{ path: "maps/../x.json" }, { area: [10, 0, 0, 10] }, { dates: ["soon"] }, { dates: [] }]) {
      expect(() => checkRequest({ ...good, ...bad })).toThrow();
    }
  });
});

describe("maps.borders job", () => {
  it("keeps the snapshot with the project and does not ask twice", async () => {
    const c = PARITY.snapshot;
    const queries: string[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const query = new URLSearchParams(String(init?.body)).get("data") ?? "";
      queries.push(query);
      const body = query.includes("convert rel") ? c.tags : c.geometry;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const store = new MemoryStore();
    const handler = bordersHandlers(store, fetchFn, () => "p1")["maps.borders"]!;
    const params = { directory: "p1", path: "maps/borders_test.json", area: c.area, dates: c.dates };
    expect(await handler(ctx(params))).toEqual({ path: "maps/borders_test.json", cached: false, states: 3 });
    expect(queries[1]).toContain("relation(id:1,2,5)");
    const saved = await store.get<Blob>("media", mediaKey("p1", "maps/borders_test.json"));
    expect(JSON.parse(await saved!.text())).toEqual(c.expected);
    expect(await handler(ctx(params))).toEqual({ path: "maps/borders_test.json", cached: true });
    expect(queries).toHaveLength(2);

    const failing = (async () => new Response("", { status: 500 })) as typeof fetch;
    const broken = bordersHandlers(store, failing, () => "p1")["maps.borders"]!;
    await expect(broken(ctx({ ...params, path: "maps/borders_other.json" }))).rejects.toThrow("HTTP 500");
  });
});
