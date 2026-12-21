import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { insideRings } from "./data";
import { latOf, mercY } from "./geo";
import {
  borderArcs,
  bordersRequest,
  bordersStatus,
  decimalDate,
  decodeBorders,
  eventDate,
  findState,
  requestBorders,
  setBordersSource,
  settleBorders,
  stateName,
  unknownStates,
  type BordersSnapshot,
} from "./history";

const FIXTURE = new URL("../../../../engine/tests/fixtures/borders_parity.json", import.meta.url);
const SNAPSHOT = (JSON.parse(readFileSync(FIXTURE, "utf8")) as { snapshot: { expected: BordersSnapshot } }).snapshot.expected;
const WORLD = { x0: -180, y0: -200, x1: 180, y1: 200 };

describe("dates of events", () => {
  it("read what people write", () => {
    expect(eventDate("1812")).toBe("1812-07-01");
    expect(eventDate("24.06.1812")).toBe("1812-06-24");
    expect(eventDate("06.1812")).toBe("1812-06-15");
    expect(eventDate("1812-06-24")).toBe("1812-06-24");
    expect(eventDate("1812-06")).toBe("1812-06-15");
    expect(eventDate("1812 г.")).toBe("1812-07-01");
    expect(eventDate("44 до н. э.")).toBe("-0044-07-01");
    expect(eventDate("44 BC")).toBe("-0044-07-01");
    expect(eventDate("44 a. C.")).toBe("-0044-07-01");
    expect(eventDate("44 v. Chr.")).toBe("-0044-07-01");
    expect(eventDate("-44")).toBe("-0044-07-01");
    expect(eventDate("476 н. э.")).toBe("0476-07-01");
    for (const bad of ["", "soon", "32.01.1812", "1812-13-01", "0 BC"]) expect(eventDate(bad), bad).toBeNull();
    expect(decimalDate(eventDate("1812"))).toBeCloseTo(1812.5, 6);
  });
});

describe("historical borders", () => {
  afterEach(() => setBordersSource(null));

  it("ask for a snapped area, shared by nearby maps", () => {
    const region = { x0: 2, y0: mercY(55), x1: 24, y1: mercY(45) };
    const req = bordersRequest(region, ["1812-07-01", "1801-07-01", "1812-07-01"]);
    expect(req.dates).toEqual(["1801-07-01", "1812-07-01"]);
    expect(req.area.every((v) => v % 5 === 0)).toBe(true);
    const [w, s, e, n] = req.area;
    expect(w).toBeLessThanOrEqual(2 - 3);
    expect(e).toBeGreaterThanOrEqual(24 + 3);
    expect(s).toBeLessThanOrEqual(45 - 3);
    expect(n).toBeGreaterThanOrEqual(55 + 3);
    expect(req.path).toBe(`maps/borders_${w}_${s}_${e}_${n}_1801-07-01_1812-07-01.json`);
    expect(req.path).toMatch(/^maps\/borders_[A-Za-z0-9_.~-]+\.json$/);
    expect(bordersRequest({ ...region, x0: 2.5 }, ["1812-07-01", "1801-07-01"]).path).toBe(req.path);
    expect(latOf(mercY(n))).toBeCloseTo(n, 6);
  });

  it("decode a snapshot: states, names, labels inside", () => {
    const b = decodeBorders("maps/x.json", SNAPSHOT);
    expect(b.states.map((s) => s.id)).toEqual([1, 2, 5]);
    const [alpha, beta] = b.states;
    expect(stateName(alpha!, "ru")).toBe("Альфа");
    expect(stateName(beta!, "ru")).toBe("Beta");
    expect(stateName(alpha!, "en")).toBe("Alpha Empire");
    for (const s of b.states) expect(insideRings(s.rings, s.label[0], s.label[1]), String(s.id)).toBe(true);
    // Alpha's hole is not where its name goes.
    expect(insideRings([alpha!.rings[1]!], alpha!.label[0], alpha!.label[1])).toBe(false);
  });

  it("draw borders between states, never at sea or along a coast", () => {
    const b = decodeBorders("maps/x.json", SNAPSHOT);
    // 1812: Alpha and Beta share arc 0; their other edges are coasts (no land data here).
    expect(borderArcs(b, 1812.5, WORLD, null)).toEqual([0]);
    // 1805: Beta did not exist; Alpha's edge with it is not a border.
    expect(borderArcs(b, 1805.5, WORLD, null)).toEqual([]);
  });

  it("find states by name at a date, or by a place they hold", () => {
    const b = decodeBorders("maps/x.json", SNAPSHOT);
    expect(findState(b, "альфа", 1812.5, null)?.id).toBe(1);
    expect(findState(b, "Beta-Reich", 1812.5, null)?.id).toBe(2);
    expect(findState(b, "Beta", 1805.5, null)).toBeNull();
    // A word of a longer name: Alpha is the Alpha Empire; a part of a word is not enough.
    expect(findState(b, "Alpha", 1812.5, null)?.id).toBe(1);
    expect(findState(b, "Alph", 1812.5, null)).toBeNull();
    const data = { coarse: null, fine: null, countries: new Map(), places: new Map([["here", [11, mercY(51)] as [number, number]]]) };
    expect(findState(b, "Here", 1812.5, data as never)?.id).toBe(2);
    expect(findState(b, "51, 9.2", 1812.5, data as never)?.id).toBe(1);
    // Inside Alpha's hole: nobody.
    expect(findState(b, "51.1, 9.3", 1812.5, data as never)).toBeNull();
  });

  it("load each snapshot once from the project's engine", async () => {
    const asked: string[] = [];
    setBordersSource(async (req) => {
      asked.push(req.path);
      if (req.path.includes("1900")) throw new Error("offline");
      return SNAPSHOT;
    });
    const req = bordersRequest({ x0: 0, y0: mercY(55), x1: 20, y1: mercY(45) }, ["1812-07-01"]);
    expect(requestBorders(req)).toBeNull();
    expect(requestBorders(req)).toBeNull();
    expect(bordersStatus(req.path)).toEqual({ status: "loading" });
    expect(await settleBorders([req.path])).toEqual([]);
    expect(requestBorders(req)?.states).toHaveLength(3);
    expect(unknownStates(req.path, "Alpha\nGamma\nX — Beta", [1812.5], null)).toEqual(["Gamma"]);
    expect(unknownStates(req.path, "Beta", [1805.5, 1812.5], null)).toEqual([]);
    expect(bordersStatus(req.path)).toEqual({ status: "ready", states: 3 });
    const bad = bordersRequest({ x0: 0, y0: mercY(55), x1: 20, y1: mercY(45) }, ["1900-07-01"]);
    requestBorders(bad);
    expect(await settleBorders([bad.path])).toEqual(["offline"]);
    expect(asked).toEqual([req.path, bad.path]);
    // Without a project nothing can be fetched.
    setBordersSource(null);
    expect(requestBorders(req)).toBeNull();
    expect(await settleBorders([req.path])).toEqual(["no engine to fetch historical borders"]);
  });
});
