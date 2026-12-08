// The era of an event (docs/motion-design.md#обозначения-армий): unit signs follow it, so a map
// of the Second World War never shows a modern soldier. A template takes it from its own dates
// (the date of its map, else a year in its caption or title) unless the era is chosen by hand.

import { decimalDate, eventDate } from "../map/history";
import { ERAS, type Era } from "./silhouettes";

/** The era a year falls in (negative years are BC). */
export function eraOfYear(year: number): Era {
  if (year < 500) return "ancient";
  if (year < 1500) return "medieval";
  if (year < 1700) return "earlyModern";
  if (year < 1830) return "linear";
  if (year < 1914) return "midCentury";
  if (year < 1930) return "ww1";
  if (year < 1950) return "ww2";
  return "modern";
}

const BC = /до\s*н\.?\s*э|\bbce?\b|\bb\.\s*c\b|\ba\.?\s*c\.?(?=\s|$)|v\.\s*chr/iu;

/**
 * The year a text names: a whole date ("24.06.1812", "44 до н. э."), else the first number of
 * three or four digits in it ("1202–1204", "Battle of Waterloo, 1815"); null when there is none.
 */
export function yearIn(text: string): number | null {
  const s = text.trim();
  if (!s) return null;
  const whole = eventDate(s);
  if (whole) {
    const y = decimalDate(whole);
    if (y !== null && Number.isFinite(y)) return Math.floor(y);
  }
  const m = /(?<!\d)(\d{3,4})(?!\d)/u.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  return BC.test(s) ? -y : y;
}

/** "auto" and the eras, as the choice of a template (the first is the default). */
export const ERA_CHOICE = ["auto", ...ERAS] as const;

/** Without any date the signs are those of the Napoleonic wars, the commonest era of the genre. */
export const DEFAULT_ERA: Era = "linear";

/** The era chosen by hand, or the one of the first text that names a year. */
export function resolveEra(choice: string, texts: readonly string[]): Era {
  if ((ERAS as readonly string[]).includes(choice)) return choice as Era;
  for (const t of texts) {
    const y = yearIn(t);
    if (y !== null) return eraOfYear(y);
  }
  return DEFAULT_ERA;
}
