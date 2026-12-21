import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import ru from "../../i18n/ru.json";
import { THEME_IDS, THEMES } from "../graphics";
import { ROUTE_UNIT } from "../templates/maps";
import { armOf, kmPerUnit, kmToMap, parseBattle, phaseCount, phaseWindows, readKm, readUnitLine, sidesOf, unitLegs, unreadableUnits } from "./battle";
import { DEFAULT_ERA, ERA_CHOICE, eraOfYear, resolveEra, yearIn } from "./era";
import { ARMS, ERAS, fitSilhouette, hasSilhouette, silhouette } from "./silhouettes";

describe("eras", () => {
  it("follow the year of an event", () => {
    expect(eraOfYear(-44)).toBe("ancient");
    expect(eraOfYear(1204)).toBe("medieval");
    expect(eraOfYear(1588)).toBe("earlyModern");
    expect(eraOfYear(1812)).toBe("linear");
    expect(eraOfYear(1863)).toBe("midCentury");
    expect(eraOfYear(1916)).toBe("ww1");
    expect(eraOfYear(1944)).toBe("ww2");
    expect(eraOfYear(2003)).toBe("modern");
  });

  it("read the year a text names", () => {
    expect(yearIn("24.06.1812")).toBe(1812);
    expect(yearIn("44 до н. э.")).toBe(-44);
    expect(yearIn("1202–1204")).toBe(1202);
    expect(yearIn("Battle of Cannae, 216 BC")).toBe(-216);
    expect(yearIn("Битва при Ватерлоо")).toBeNull();
    expect(yearIn("")).toBeNull();
  });

  it("are taken from the first dated text unless chosen by hand", () => {
    expect(resolveEra("auto", ["", "Somme, 1916", "1944"])).toBe("ww1");
    expect(resolveEra("auto", ["", "no date"])).toBe(DEFAULT_ERA);
    expect(resolveEra("ww2", ["1812"])).toBe("ww2");
    expect(resolveEra("nonsense", ["1453"])).toBe("medieval");
  });
});

describe("silhouettes", () => {
  it("cover every arm of every era, aircraft from balloons on", () => {
    for (const arm of ARMS)
      for (const era of ERAS) {
        const s = silhouette(arm, era);
        const [l, t, r, b] = s.box;
        expect(r - l, `${arm}/${era}`).toBeGreaterThan(20);
        expect(b - t, `${arm}/${era}`).toBeGreaterThan(20);
        // Standing on the ground.
        expect(b, `${arm}/${era}`).toBeGreaterThan(-25);
        expect(b, `${arm}/${era}`).toBeLessThanOrEqual(12);
      }
    expect(hasSilhouette("air", "medieval")).toBe(false);
    expect(silhouette("air", "ancient")).toBe(silhouette("air", "linear"));
  });

  it("fit into a box, facing either way", () => {
    const s = silhouette("cavalry", "linear");
    for (const flip of [false, true]) {
      const f = fitSilhouette(s, 500, 300, 100, 80, flip);
      const [l, t, r, b] = s.box;
      const xs = [l, r].map((x) => f.x + (flip ? -x : x) * f.scale);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(450 - 1e-6);
      expect(Math.max(...xs)).toBeLessThanOrEqual(550 + 1e-6);
      expect(f.y + t * f.scale).toBeGreaterThanOrEqual(260 - 1e-6);
      expect(f.y + b * f.scale).toBeLessThanOrEqual(340 + 1e-6);
    }
  });
});

describe("unit signs of the themes", () => {
  it("have two side colours and a gait that only goes forward", () => {
    for (const id of THEME_IDS) {
      const a = THEMES[id].army;
      expect(a.sides).toHaveLength(2);
      for (const c of a.sides) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
      expect(a.travel(0), id).toBeCloseTo(0, 6);
      expect(a.travel(1), id).toBeCloseTo(1, 6);
      let last = 0;
      for (let k = 0; k <= 200; k++) {
        const v = a.travel(k / 200);
        expect(v, `${id} at ${k}`).toBeGreaterThanOrEqual(last - 1e-9);
        last = v;
      }
      expect(a.lift(0)).toBe(0);
      expect(a.lift(1)).toBe(0);
    }
    // The staff counter is picked up between hops; the noir figure jumps in cuts.
    expect(THEMES.staff.army.lift(0.06)).toBeGreaterThan(0.3);
    expect(THEMES.noir.army.travel(0.1)).toBe(0);
    expect(THEMES.noir.army.travel(0.2)).toBeCloseTo(0.2, 6);
  });

  it("are named in the interface", () => {
    for (const dict of [en, ru]) {
      const choices = dict.motion.choices as Record<string, Record<string, string>>;
      for (const o of ROUTE_UNIT) expect(choices.unit?.[o], o).toBeTruthy();
      for (const o of ERA_CHOICE) expect(choices.era?.[o], o).toBeTruthy();
    }
  });
});

describe("battle schemes", () => {
  it("read arms in the four content languages", () => {
    expect(armOf("пехота")).toBe("infantry");
    expect(armOf("Конница")).toBe("cavalry");
    expect(armOf("Panzer")).toBe("cavalry");
    expect(armOf("caballería")).toBe("cavalry");
    expect(armOf("Artillerie")).toBe("artillery");
    expect(armOf("флот")).toBe("fleet");
    expect(armOf("aviation")).toBe("air");
    expect(armOf("Hannibal")).toBeNull();
  });

  it("read points in km, with decimal commas", () => {
    expect(readKm("2 -1.5")).toEqual([2, -1.5]);
    expect(readKm("2; -1,5")).toEqual([2, -1.5]);
    expect(readKm("2, -1.5")).toEqual([2, -1.5]);
    expect(readKm("2,-1")).toEqual([2, -1]);
    expect(readKm("0,5 1,4")).toEqual([0.5, 1.4]);
    expect(readKm("north")).toBeNull();
    expect(readKm("1 2 3")).toBeNull();
  });

  it("read unit lines: side, arm, name, moves, holds and a rout", () => {
    expect(readUnitLine("Рим | пехота | Легионы | 0 1 > 0 0.5 > . > 0 0 ×")).toEqual({
      side: "Рим",
      arm: "infantry",
      label: "Легионы",
      start: [0, 1],
      moves: [[0, 0.5], null, [0, 0]],
      routed: true,
    });
    expect(readUnitLine("Carthage | cavalry | -3 0")).toMatchObject({ arm: "cavalry", label: "", moves: [], routed: false });
    expect(readUnitLine("Carthage | Hasdrubal | -3 0 → -3 2")).toMatchObject({ arm: "infantry", label: "Hasdrubal", moves: [[-3, 2]] });
    expect(readUnitLine("Carthage | -3 0 > nowhere")).toBeNull();
    expect(readUnitLine("just words")).toBeNull();
    expect(unreadableUnits("A | 0 0\nB | here\n\nC | 1 1")).toEqual(["B | here"]);
  });

  it("name sides in order, and count phases", () => {
    const units = parseBattle("Rome | 0 1 > 0 0\nCarthage | 0 -1 > . > 1 1\nrome | 2 1");
    expect(sidesOf(units)).toEqual(["Rome", "Carthage"]);
    expect(phaseCount(units)).toBe(2);
    const w = phaseWindows(3, 2, 11);
    expect(w).toHaveLength(3);
    expect(w[0]!.start).toBe(2);
    expect(w[2]!.start + w[2]!.dur).toBeCloseTo(11, 6);
    expect(w[1]!.start).toBeGreaterThan(w[0]!.start + w[0]!.dur);
  });

  it("go through their moves, holds left out", () => {
    const u = readUnitLine("A | 0 0 > . > 1 0 > 1 0 > 2 2")!;
    expect(unitLegs(u)).toEqual({
      stops: [
        [0, 0],
        [1, 0],
        [2, 2],
      ],
      legs: [null, 0, null, 1],
    });
  });

  it("lay kilometres on the map", () => {
    // A degree of longitude is 111 km at the equator, half that at 60°.
    expect(kmPerUnit(0)).toBeCloseTo(111.32, 2);
    expect(kmPerUnit(60)).toBeCloseTo(55.66, 2);
    const [x, y] = kmToMap([10, -40], 0, [111.32, 111.32]);
    expect(x).toBeCloseTo(11, 6);
    // North is up: map y grows southwards.
    expect(y).toBeCloseTo(-41, 6);
  });
});
