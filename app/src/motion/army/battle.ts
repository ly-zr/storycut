// Battle schemes (ADR 0029): what a line of the unit list says, and when each phase of the
// battle runs. A line is "Side | arm | name | x y > x y > . > x y ×": where the unit stands, in
// kilometres east and north of the battle's place, then where it goes in each phase of the
// battle ("." holds it there for a phase); a cross at the end routs it after its last move.
// Pure parsing and arithmetic, so the preview and the baked frames match.

import { ARMS, type Arm } from "./silhouettes";

/** At most this many units on one scheme, and this many phases. */
export const MAX_UNITS = 12;
export const MAX_PHASES = 6;

export type Km = [number, number];

export interface UnitLine {
  /** The side as written; the first side named is ours, the second the enemy. */
  side: string;
  arm: Arm;
  /** Written under the sign ("" for none). */
  label: string;
  /** Where it stands before the first phase: km east, north of the place. */
  start: Km;
  /** Where it is after each phase; null holds it where it was. */
  moves: (Km | null)[];
  /** Routed after its last move: the sign fades. */
  routed: boolean;
}

/** Words for each arm in the four content languages (the start of a word is enough). */
const ARM_WORDS: Record<Arm, readonly string[]> = {
  infantry: ["infantry", "foot", "пехот", "стрелк", "легион", "infanter", "fußvolk", "fussvolk", "legion"],
  cavalry: ["caval", "horse", "armo", "tank", "конни", "кавалер", "бронетех", "танк", "caballer", "blindad", "tanque", "kavaller", "reiter", "panzer"],
  artillery: ["artiller", "gun", "cannon", "артиллер", "пушк", "орудия", "artiller", "cañon", "canon", "geschütz", "kanone"],
  fleet: ["fleet", "ship", "navy", "флот", "корабл", "flota", "barco", "armada", "flotte", "schiff"],
  air: ["air", "aviat", "plane", "aircraft", "авиац", "самол", "aviac", "avion", "luftwaffe", "flugzeug", "flieger"],
};

/** The arm a word names ("пехота", "Cavalry", "panzer"), or null. */
export function armOf(word: string): Arm | null {
  const w = word.trim().toLocaleLowerCase();
  if (!w) return null;
  if ((ARMS as readonly string[]).includes(w)) return w as Arm;
  for (const arm of ARMS) if (ARM_WORDS[arm].some((k) => w.startsWith(k))) return arm;
  return null;
}

const NUMBER = /^[-−+]?\d+(?:[.,]\d+)?$/u;
const num = (s: string): number => Number(s.replace("−", "-").replace(",", "."));

/**
 * A point "x y" in km ("2 -1.5", "2; -1,5", "2, -1.5", "2,-1"); null when it is not one. A
 * comma between digits with no space is a decimal comma only when spaces part the numbers.
 */
export function readKm(s: string): Km | null {
  const t = s.trim();
  if (!t) return null;
  let parts = t.split(/[\s;]+/u).map((p) => p.replace(/,$/u, "")).filter(Boolean);
  if (parts.length === 1) parts = t.split(",").map((p) => p.trim());
  if (parts.length !== 2 || !parts.every((p) => NUMBER.test(p))) return null;
  const [x, y] = parts.map(num) as [number, number];
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}

const HOLD = /^[.=·…-]?$/u;
const ROUTED = /\s*(?:[×✕✗†]|(?<=\s|^)[xхX])\s*$/u;
const STEP = /\s*(?:->|→|>)\s*/u;

/** One line of the list, or null when it cannot be read. */
export function readUnitLine(line: string): UnitLine | null {
  const fields = line.split("|").map((f) => f.trim());
  if (fields.length < 2 || fields.length > 4) return null;
  const side = fields[0]!;
  let where = fields[fields.length - 1]!;
  let arm: Arm = "infantry";
  let label = "";
  if (fields.length === 4) {
    arm = armOf(fields[1]!) ?? "infantry";
    label = fields[2]!;
  } else if (fields.length === 3) {
    const a = armOf(fields[1]!);
    if (a) arm = a;
    else label = fields[1]!;
  }
  const routed = ROUTED.test(where);
  where = where.replace(ROUTED, "");
  const steps = where.split(STEP);
  const start = readKm(steps[0] ?? "");
  if (!side || !start) return null;
  const moves: (Km | null)[] = [];
  for (const s of steps.slice(1, MAX_PHASES + 1)) {
    if (HOLD.test(s.trim())) moves.push(null);
    else {
      const p = readKm(s);
      if (!p) return null;
      moves.push(p);
    }
  }
  return { side, arm, label, start, moves, routed };
}

const linesOf = (s: string): string[] =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** The units of a list (lines that cannot be read are left out). */
export const parseBattle = (s: string): UnitLine[] =>
  linesOf(s)
    .map(readUnitLine)
    .filter((u) => u !== null)
    .slice(0, MAX_UNITS);

/** The lines of a list that cannot be read: the inspector names them. */
export const unreadableUnits = (s: string): string[] => linesOf(s).filter((l) => !readUnitLine(l));

/** The sides in the order they are first named (case aside): index 0 is ours, 1 the enemy. */
export function sidesOf(units: readonly UnitLine[]): string[] {
  const out: string[] = [];
  for (const u of units) if (!out.some((s) => s.toLocaleLowerCase() === u.side.toLocaleLowerCase())) out.push(u.side);
  return out;
}

export const sideIndex = (sides: readonly string[], side: string): number => sides.findIndex((s) => s.toLocaleLowerCase() === side.toLocaleLowerCase());

/** How many phases the battle has: the longest list of moves. */
export const phaseCount = (units: readonly UnitLine[]): number => Math.min(MAX_PHASES, Math.max(0, ...units.map((u) => u.moves.length)));

/** When a phase runs: from `start`, for `dur` seconds. */
export interface Phase {
  start: number;
  dur: number;
}

/** Phases of equal length one after another between t0 and t1, with a short pause between. */
export function phaseWindows(n: number, t0: number, t1: number): Phase[] {
  if (n <= 0) return [];
  const gap = n > 1 ? Math.min(0.4, (t1 - t0) * 0.06) : 0;
  const dur = Math.max(0.6, (t1 - t0 - gap * (n - 1)) / n);
  return Array.from({ length: n }, (_, k) => ({ start: t0 + k * (dur + gap), dur }));
}

/**
 * The places a unit passes through (its start and every move, holds left out), and for each
 * phase the leg it runs then: the index of the place it leaves, or null when it holds.
 */
export function unitLegs(u: UnitLine): { stops: Km[]; legs: (number | null)[] } {
  const stops: Km[] = [u.start];
  const legs: (number | null)[] = [];
  for (const m of u.moves) {
    const last = stops[stops.length - 1]!;
    if (!m || (Math.abs(m[0] - last[0]) < 1e-9 && Math.abs(m[1] - last[1]) < 1e-9)) legs.push(null);
    else {
      legs.push(stops.length - 1);
      stops.push(m);
    }
  }
  return { stops, legs };
}

/** Kilometres per map unit (a degree of longitude) at a latitude. */
export const kmPerUnit = (lat: number): number => 111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180));

/** A point in km east and north of `at` (map units, y growing south), in map units. */
export const kmToMap = (at: readonly [number, number], lat: number, p: Km): [number, number] => {
  const k = kmPerUnit(lat);
  return [at[0] + p[0] / k, at[1] - p[1] / k];
};
