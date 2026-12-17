// Replacing an insert in the editor (ADR 0120): another kind of insert at the same place of the
// script, with the texts and data of the old one carried over; another variant of the same kind
// (its style and animation choices); the clip keeps its time, fades and transition.

import type { Language, Timeline } from "../engine/types";
import { defaultParams } from "./defaults";
import { TEMPLATES } from "./graphics";
import type { ParamKind, ParamSpec, Template } from "./types";

/** Kinds of parameter whose values carry over to one another (any text fills any text). */
const FAMILY: Record<ParamKind, string> = {
  text: "text",
  multiline: "text",
  point: "point",
  area: "area",
  place: "place",
  places: "places",
  regions: "regions",
  routes: "routes",
  battle: "battle",
  choice: "choice",
  range: "range",
  picture: "picture",
};

/** Parameters whose values are the content of an insert (not its style). */
const isContent = (spec: ParamSpec): boolean => spec.kind !== "choice" && spec.kind !== "range";

/**
 * Values of `to` filled from the values of a clip of `from`: the same key first, then the
 * unused values of the same family in order; what stays empty keeps the template's default.
 * Returns the values and how many content values were carried.
 */
export function carryParams(
  from: Template,
  values: Readonly<Record<string, unknown>>,
  to: Template,
  lang: Language,
): { params: Record<string, string>; carried: number } {
  const params = defaultParams(to.id, lang);
  const text = (key: string): string => (typeof values[key] === "string" ? (values[key] as string) : "");
  const used = new Set<string>();
  const filled = new Set<string>();
  let carried = 0;
  for (const spec of to.params) {
    const old = from.params.find((p) => p.key === spec.key && FAMILY[p.kind] === FAMILY[spec.kind]);
    if (old && text(old.key).trim()) {
      params[spec.key] = fit(spec, text(old.key));
      used.add(old.key);
      filled.add(spec.key);
      if (isContent(spec)) carried++;
    }
  }
  for (const spec of to.params) {
    if (filled.has(spec.key) || !isContent(spec)) continue;
    const old = from.params.find((p) => !used.has(p.key) && isContent(p) && FAMILY[p.kind] === FAMILY[spec.kind] && text(p.key).trim());
    if (!old) continue;
    params[spec.key] = fit(spec, text(old.key));
    used.add(old.key);
    carried++;
  }
  return { params, carried };
}

/** A value made to fit a parameter: within its length; a single line where one line is read. */
function fit(spec: ParamSpec, value: string): string {
  const v = spec.kind === "text" ? value.split("\n").map((l) => l.trim()).filter(Boolean).join(" — ") : value;
  if (spec.kind === "choice") return spec.options?.includes(v) ? v : (spec.options?.[0] ?? "");
  return v.slice(0, spec.max);
}

export interface Replacement {
  id: string;
  /** Content values that carry over. */
  carried: number;
  /** Of the same category as the insert now (date, text, map…). */
  sameCategory: boolean;
}

/**
 * Kinds an insert of `templateId` may become, the best fitting first: those that keep the most
 * of its content, the same category before others. Atmosphere layers are not inserts.
 */
export function replacementsFor(templateId: string, values: Readonly<Record<string, unknown>>, lang: Language): Replacement[] {
  const from = TEMPLATES[templateId];
  if (!from || from.atmosphere) return [];
  const out: Replacement[] = [];
  for (const to of Object.values(TEMPLATES)) {
    if (to.id === from.id || to.atmosphere) continue;
    const { carried } = carryParams(from, values, to, lang);
    const sameCategory = to.category === from.category;
    if (carried > 0 || sameCategory) out.push({ id: to.id, carried, sameCategory });
  }
  return out.sort((a, b) => Number(b.sameCategory) - Number(a.sameCategory) || b.carried - a.carried || a.id.localeCompare(b.id));
}

/** The graphics clip `id` turned into an insert of `templateId`; null when it cannot be. */
export function replaceGraphic(timeline: Timeline, id: string, templateId: string, lang: Language): Timeline | null {
  const to = TEMPLATES[templateId];
  if (!to || to.atmosphere) return null;
  let found = false;
  const tracks = timeline.tracks.map((t) => {
    if (t.locked || t.kind !== "graphics") return t;
    return {
      ...t,
      clips: t.clips.map((c) => {
        const from = TEMPLATES[c.template_id ?? ""];
        if (c.id !== id || !from || from.atmosphere || from.id === to.id) return c;
        found = true;
        const values = c.params ?? {};
        const { params } = carryParams(from, values, to, lang);
        const next: Record<string, unknown> = { ...params };
        // Choosing another kind accepts a suggested graphic, as editing its texts does (ADR 0031).
        const mark = values.suggestion as { pending?: boolean } | undefined;
        if (mark && typeof mark === "object") next.suggestion = { ...mark, pending: false };
        return { ...c, template_id: to.id, params: next };
      }),
    };
  });
  return found ? { ...timeline, tracks } : null;
}

/** Choice parameters of an insert: its style and animation. */
export const variantSpecs = (tpl: Template | undefined): ParamSpec[] => (tpl?.params ?? []).filter((p) => p.kind === "choice" && (p.options?.length ?? 0) > 1);

/**
 * Another variant of the same insert: each style choice moves to its next option, so pressing
 * again walks through them all. Inserts without choices go to the next kind of the same
 * category that keeps all their content. Null when there is no other variant.
 */
export function nextVariant(
  templateId: string,
  values: Readonly<Record<string, unknown>>,
  lang: Language,
): { patch: Record<string, string> } | { templateId: string } | null {
  const tpl = TEMPLATES[templateId];
  if (!tpl || tpl.atmosphere) return null;
  const specs = variantSpecs(tpl);
  if (specs.length) {
    // Walk the choices like an odometer, so every combination comes in turn.
    const patch: Record<string, string> = {};
    for (const spec of specs) {
      const options = spec.options!;
      const now = Math.max(0, options.indexOf(String(values[spec.key] ?? options[0])));
      const i = (now + 1) % options.length;
      patch[spec.key] = options[i]!;
      if (i !== 0) break;
    }
    return { patch };
  }
  const content = tpl.params.filter(isContent).length;
  const kin = Object.values(TEMPLATES)
    .filter((t) => t.category === tpl.category && !t.atmosphere)
    .filter((t) => t.id === tpl.id || carryParams(tpl, values, t, lang).carried >= content)
    .map((t) => t.id)
    .sort();
  if (kin.length < 2) return null;
  return { templateId: kin[(kin.indexOf(tpl.id) + 1) % kin.length]! };
}
