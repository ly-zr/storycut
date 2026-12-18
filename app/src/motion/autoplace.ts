// Automatic placement of graphics from the script (ADR 0031). The scenes keep what the text
// model suggested (lib/overlays.ts); here the suggestions become clips of the graphics track,
// each at the moment its words are spoken. Rules (docs/motion-design.md): one graphic at a
// time; no limit on how often by default (ADR 0084: the AI director puts a graphic wherever
// it fits, even in consecutive scenes), an optional least gap between starts; quotations and
// dates go first. Items of a list, and places and routes of a map, appear when the narrator names them. A placed suggestion stays marked until the user accepts it
// (or edits its texts); placing again replaces only the suggestions not accepted.

import type { Clip, MediaAsset, Project, Scene, Timeline } from "../engine/types";
import { narrationStartUs } from "../lib/assembly";
import { clipEnd } from "../lib/compositor";
import { finish, remove } from "../lib/edit";
import { narrationLayout, retimeScenes, sceneWords, wordStarts } from "../lib/storyboard";
import { graphicsTrack, TEMPLATES } from "./graphics";
import { insertGraphic } from "./edit";
import { findPlace, findTerritory, mapData, parsePlaceLine } from "./map/data";
import { eventDate } from "./map/history";
import { parseRoutes, unknownStops } from "./map/route";

/** 0: no limit on how often graphics appear (the user's choice, ADR 0084). */
export const DEFAULT_GAP_S = 0;
export const MIN_GAP_S = 0;
export const MAX_GAP_S = 120;

/** Name and place captions: they may come closer than the gap. */
export const CAPTION_TEMPLATES = new Set(["lower_third", "place_caption"]);
/** Kinds that win a place first. */
const PRIORITY: Record<string, number> = { quote: 0, date: 1 };

/** The mark of a clip placed from a suggestion. */
export interface SuggestionMark {
  id: string;
  kind: string;
  anchor: string;
  /** Not accepted yet: placing again replaces it. */
  pending: boolean;
}

export function suggestionOf(clip: Clip): SuggestionMark | null {
  const mark = clip.params?.suggestion as Partial<SuggestionMark> | undefined;
  return mark && typeof mark === "object" && typeof mark.id === "string"
    ? { id: mark.id, kind: String(mark.kind ?? ""), anchor: String(mark.anchor ?? ""), pending: !!mark.pending }
    : null;
}

export const isPendingSuggestion = (clip: Clip): boolean => !!suggestionOf(clip)?.pending;

/** Clips of the graphics track still waiting to be accepted. */
export const pendingSuggestions = (timeline: Timeline): Clip[] => graphicsTrack(timeline)?.clips.filter(isPendingSuggestion) ?? [];

/** The least distance between the starts of two graphics, seconds (graphics track params). */
export function autoGap(timeline: Timeline): number {
  const value = Number(graphicsTrack(timeline)?.params?.auto_gap_s);
  return Number.isFinite(value) && value >= 0 ? Math.min(MAX_GAP_S, Math.max(MIN_GAP_S, value)) : DEFAULT_GAP_S;
}

export function setAutoGap(timeline: Timeline, seconds: number): Timeline | null {
  const track = graphicsTrack(timeline);
  if (!track || track.locked || !Number.isFinite(seconds)) return null;
  const auto_gap_s = Math.round(Math.min(MAX_GAP_S, Math.max(MIN_GAP_S, seconds)));
  return { ...timeline, tracks: timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, auto_gap_s } } : t)) };
}

// -- anchors ------------------------------------------------------------------------------------

const token = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Two forms of one word: equal, or one begins the other (1453 / 1453-м, Рим / Рима). */
function sameWord(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 3 && long.startsWith(short)) return true;
  let common = 0;
  while (common < short.length && short[common] === long[common]) common++;
  return common >= 4 && common >= short.length * 0.7;
}

/** Index of the scene word where the anchor begins (the best match), 0 when nothing matches. */
export function anchorIndex(words: readonly string[], anchor: string): number {
  const want = anchor.split(/\s+/).map(token).filter(Boolean);
  const have = words.map(token);
  let best = 0;
  let bestScore = 0;
  for (let i = 0; i < have.length; i++) {
    let score = 0;
    let first = -1;
    for (let j = 0; j < want.length && i + j < have.length; j++) {
      if (sameWord(want[j]!, have[i + j]!)) {
        score++;
        if (first < 0) first = i + j;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = first;
    }
  }
  return best;
}

// -- placing ------------------------------------------------------------------------------------

interface Candidate {
  scene: Scene;
  suggestion: Scene["overlays"][number];
  atUs: number;
  priority: number;
  /** Words of the scene from the anchor on, timeline time (to time the items of a list). */
  words: { text: string; atUs: number }[];
}

/** Templates whose items appear one by one when the narrator names them (`times` param). */
export const TIMED_LIST_TEMPLATES = new Set(["bullet_list"]);

/** Maps whose places or routes come in when the narrator names them (ADR 0086). */
export const TIMED_MAP_TEMPLATES = new Set(["map_places", "map_route"]);

/** Maps that can be seen from above or tilted: placed ones take turns (ADR 0085). */
export const TILTABLE_MAPS = new Set(["map_region", "map_places", "map_borders", "map_route"]);

/** The view of a map placed at `from`: the other one than the map before it, from above first. */
export function nextMapView(clips: readonly { start_us: number; template_id?: string | null; params?: Record<string, unknown> }[], from: number): string {
  let last: (typeof clips)[number] | null = null;
  for (const c of clips) if (TILTABLE_MAPS.has(c.template_id ?? "") && c.start_us < from && (!last || c.start_us > last.start_us)) last = c;
  if (!last) return "flat";
  return last.params?.view === "tilt" ? "flat" : "tilt";
}

/**
 * When each item of a list is spoken, seconds from the clip start ("0.0,1.9,3.4"): the first
 * words of each item are looked up in the words after the anchor, in order. Empty when an
 * item is not found (the template then spreads the items evenly).
 */
export function listTimes(items: string, words: readonly { text: string; atUs: number }[], clipStartUs: number): string {
  const lines = items
    .split("\n")
    .map((l) => l.trim().replace(/^([-•*–]|\d+[.)])\s+/, ""))
    .filter(Boolean);
  return namedTimes(
    lines.map((l) => [l]),
    words,
    clipStartUs,
  );
}

/**
 * When each item is named, seconds from the clip start: an item is found by the earliest of its
 * names (in order, after the item before). Empty when an item is never named.
 */
export function namedTimes(items: readonly (readonly string[])[], words: readonly { text: string; atUs: number }[], clipStartUs: number): string {
  const out: number[] = [];
  let from = 0;
  for (const names of items) {
    const rest = words.slice(from);
    let best = -1;
    for (const name of names) {
      if (!name.trim()) continue;
      const head = name.trim().split(/\s+/).slice(0, 3).join(" ");
      const index = anchorIndex(rest.map((w) => w.text), head);
      const word = rest[index];
      const found = word && name.split(/\s+/).map(token).some((t) => t && sameWord(t, token(word.text)));
      if (found && (best < 0 || index < best)) best = index;
    }
    if (best < 0) return "";
    out.push(Math.max(0, (rest[best]!.atUs - clipStartUs) / 1e6));
    from += best + 1;
  }
  return out.map((t) => t.toFixed(1)).join(",");
}

/** The names a map's places or routes are spoken by, one list per place or route (ADR 0086). */
export function mapNames(templateId: string, params: Record<string, string>): string[][] {
  if (templateId === "map_places")
    return (params.places ?? "")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        const p = parsePlaceLine(l);
        return [p.label, p.query];
      });
  if (templateId === "map_route") return parseRoutes(params.routes ?? "").map((r) => [r.name, ...r.stops.slice(1).flatMap((s) => [s.label, s.query])]);
  return [];
}

/**
 * The texts of a suggested map with only what the map can find (ADR 0091): places and regions
 * it does not know are dropped; null when nothing is left (or a route has a stop it does not
 * know), and the map is not placed. Other templates, and maps before the data has arrived,
 * pass as they are.
 */
export function foundOnMap(templateId: string, params: Record<string, string>): Record<string, string> | null {
  const d = mapData();
  if (!d) return params;
  const keep = (key: string, found: (query: string) => boolean): Record<string, string> | null => {
    const lines = (params[key] ?? "").split("\n").filter((l) => l.trim() && found(parsePlaceLine(l).query));
    return lines.length ? { ...params, [key]: lines.join("\n") } : null;
  };
  switch (templateId) {
    case "map_zoom":
      return findPlace(d, parsePlaceLine(params.target ?? "").query) ? params : null;
    case "map_places":
      return keep("places", (q) => !!findPlace(d, q));
    case "map_region":
    case "map_borders": {
      // States of a past date are found in the borders of that date, fetched later.
      const dated = ["map_date", "date_before", "date_after"].some((k) => !!params[k] && eventDate(params[k]) !== null);
      return dated ? params : keep("regions", (q) => !!findTerritory(d, q));
    }
    case "map_route":
      return unknownStops(d, params.routes ?? "").length ? null : params;
    default:
      return params;
  }
}

/** The texts of a clip from a suggestion: choices the model does not fill take their first option. */
function paramsFor(templateId: string, given: Record<string, string>): Record<string, string> {
  const tpl = TEMPLATES[templateId]!;
  return Object.fromEntries(tpl.params.map((p) => [p.key, given[p.key] || p.options?.[0] || ""]));
}

/** Where the suggestions of the scenes would appear on the timeline, in the order they are placed. */
function candidates(project: Project): Candidate[] {
  const layout = narrationLayout(project);
  const starts = wordStarts(layout);
  const { scenes, stale } = retimeScenes(project, layout);
  const out: Candidate[] = [];
  for (const scene of scenes) {
    if (stale.has(scene.id) || !scene.overlays?.length) continue;
    const words = sceneWords(scene, layout, starts);
    if (!words?.length) continue;
    for (const suggestion of scene.overlays) {
      if (!TEMPLATES[suggestion.template_id]) continue;
      const at = anchorIndex(words.map((w) => w.text), suggestion.anchor);
      const word = words[at]!;
      const base = narrationStartUs(project);
      out.push({
        scene,
        suggestion,
        atUs: base + word.start_us,
        priority: PRIORITY[suggestion.kind] ?? 2,
        words: words.slice(at).map((w) => ({ text: w.text, atUs: base + w.start_us })),
      });
    }
  }
  return out.sort((a, b) => a.priority - b.priority || a.atUs - b.atUs);
}

export interface Placement {
  timeline: Timeline;
  placed: number;
  /** Suggestions left out by the rules (too close, or the place is taken). */
  skipped: number;
}

/**
 * Pictures of the main video under an insert placed at `from` (ADR 0110): the image of the clip
 * there, then the images of the clips that follow within the insert.
 */
export function picturesUnder(project: Project, timeline: Timeline, from: number, to: number): string[] {
  const main = timeline.tracks.find((t) => t.kind === "main_video");
  if (!main) return [];
  const out: string[] = [];
  for (const clip of main.clips) {
    if (clipEnd(clip) <= from || clip.start_us >= to) continue;
    const asset = project.assets[clip.asset_id ?? ""] as MediaAsset | undefined;
    if (asset?.kind === "image" && asset.path && !out.includes(asset.path)) out.push(asset.path);
  }
  return out;
}

/** Fills the empty picture parameters from the pictures under the insert; false when it lacks one. */
export function fillPictures(templateId: string, params: Record<string, string>, pictures: readonly string[]): boolean {
  const keys = (TEMPLATES[templateId]?.params ?? []).filter((p) => p.kind === "picture").map((p) => p.key);
  let i = 0;
  for (const key of keys) {
    if (params[key]?.trim()) continue;
    const next = pictures[i++];
    if (!next) return false;
    params[key] = next;
  }
  return true;
}

/**
 * Lays the scenes' suggestions on the graphics track; the earlier suggestions not accepted
 * are replaced. Null when the track is missing or locked.
 */
export function placeSuggestions(project: Project, timeline: Timeline, newId: () => string): Placement | null {
  const track = graphicsTrack(timeline);
  if (!track || track.locked) return null;
  const old = new Set(track.clips.filter(isPendingSuggestion).map((c) => c.id));
  let current = old.size ? (remove(timeline, old, false) ?? timeline) : timeline;
  const kept = graphicsTrack(current)!.clips;
  const accepted = new Set(kept.map((c) => suggestionOf(c)?.id).filter(Boolean));
  const busy = kept.map((c) => [c.start_us, clipEnd(c)] as const);
  const starts = kept.filter((c) => !CAPTION_TEMPLATES.has(c.template_id ?? "")).map((c) => c.start_us);
  const gapUs = autoGap(timeline) * 1e6;
  let placed = 0;
  let skipped = 0;
  for (const c of candidates(project)) {
    if (accepted.has(c.suggestion.id)) continue;
    const tpl = TEMPLATES[c.suggestion.template_id]!;
    const from = c.atUs;
    const to = from + tpl.durationUs;
    const caption = CAPTION_TEMPLATES.has(tpl.id);
    const taken = busy.some(([a, b]) => from < b && a < to);
    const crowded = !caption && starts.some((s) => Math.abs(s - from) < gapUs);
    if (taken || crowded || (current.duration_us > 0 && from >= current.duration_us)) {
      skipped++;
      continue;
    }
    const mark: SuggestionMark = { id: c.suggestion.id, kind: c.suggestion.kind, anchor: c.suggestion.anchor, pending: true };
    const id = newId();
    const found = foundOnMap(tpl.id, paramsFor(tpl.id, c.suggestion.params));
    if (!found) {
      skipped++;
      continue;
    }
    const params = found;
    // An insert drawn over a picture takes the scene's own picture; without one it is left out.
    if (!fillPictures(tpl.id, params, picturesUnder(project, current, from, to))) {
      skipped++;
      continue;
    }
    if (TIMED_LIST_TEMPLATES.has(tpl.id) && !params.times) params.times = listTimes(params.items ?? "", c.words, from);
    if (TIMED_MAP_TEMPLATES.has(tpl.id) && !params.times) params.times = namedTimes(mapNames(tpl.id, params), c.words, from);
    if (TILTABLE_MAPS.has(tpl.id) && !c.suggestion.params.view) params.view = nextMapView(graphicsTrack(current)!.clips, from);
    const result = insertGraphic(current, tpl.id, from, params, id, newId(), { suggestion: mark });
    if (!result) {
      skipped++;
      continue;
    }
    current = result.timeline;
    busy.push([from, to]);
    if (!caption) starts.push(from);
    placed++;
  }
  if (!placed && !old.size) return { timeline, placed, skipped };
  return { timeline: current, placed, skipped };
}

/** Accepts suggestions (all pending ones when `ids` is not given). */
export function acceptSuggestions(timeline: Timeline, ids?: ReadonlySet<string>): Timeline | null {
  const track = graphicsTrack(timeline);
  if (!track || track.locked) return null;
  let changed = false;
  const clips = track.clips.map((clip) => {
    const mark = suggestionOf(clip);
    if (!mark?.pending || (ids && !ids.has(clip.id))) return clip;
    changed = true;
    return { ...clip, params: { ...clip.params, suggestion: { ...mark, pending: false } } };
  });
  return changed ? finish(timeline, timeline.tracks.map((t) => (t === track ? { ...t, clips } : t))) : null;
}

/** Removes the suggestions not accepted (with their sounds). */
export function clearSuggestions(timeline: Timeline, only?: ReadonlySet<string>): Timeline | null {
  const ids = new Set(pendingSuggestions(timeline).map((c) => c.id).filter((id) => !only || only.has(id)));
  return ids.size ? remove(timeline, ids, false) : null;
}
