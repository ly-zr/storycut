// Version history of a project (ADR 0017): what a snapshot holds in short, which snapshots
// are kept as they age, and how a snapshot differs from the current project. The engines
// store snapshots; the summary and the thinning rules are repeated in Python
// (engine/storycut_engine/project/history.py) and checked against the same fixture.

import type { Project, SnapshotSummary } from "../engine/types";

/** Snapshots made in the last KEEP_RECENT saves are all kept. */
export const KEEP_RECENT = 20;
/** Older ones: one per hour for two days, then one per day for a month, then none. */
export const HOURLY_FOR_S = 48 * 3600;
export const DAILY_FOR_S = 30 * 86400;
/** At most this many automatic snapshots survive thinning. */
export const MAX_AUTO = 60;
/** Snapshots the user saved or named are not thinned; past this many the oldest go. */
export const MAX_KEPT = 100;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** A short description of a project for the history list (works on any parsed project file). */
export function summarize(project: unknown): SnapshotSummary {
  const p = record(project);
  const chapters = list(record(p.script).chapters).map(record);
  let words = 0;
  for (const chapter of chapters) {
    for (const paragraph of list(chapter.paragraphs).map(record)) {
      if (typeof paragraph.text === "string") words += countWords(paragraph.text);
    }
  }
  const timeline = record(p.timeline);
  const clips = list(timeline.tracks).reduce<number>((sum, track) => sum + list(record(track).clips).length, 0);
  const duration = typeof timeline.duration_us === "number" ? timeline.duration_us : Number.NaN;
  return {
    title: typeof p.title === "string" ? p.title : "",
    chapters: chapters.length,
    words,
    scenes: list(p.scenes).length,
    clips,
    assets: Object.keys(record(p.assets)).length,
    duration_us: Number.isFinite(duration) ? Math.max(0, Math.floor(duration + 0.5)) : 0,
  };
}

export interface ThinItem {
  name: string;
  saved_at: number;
  /** Saved or named by the user: not thinned. */
  kept: boolean;
}

/**
 * Names of the snapshots to delete. Names sort in time order; newer snapshots win: the
 * newest KEEP_RECENT automatic ones stay, then the newest of each hour (for two days) and of
 * each day (for a month).
 */
export function snapshotsToDelete(items: ThinItem[], now: number): string[] {
  const newest = [...items].sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  const remove: string[] = newest.filter((i) => i.kept).slice(MAX_KEPT).map((i) => i.name);
  const seen = new Set<string>();
  let survivors = 0;
  newest
    .filter((i) => !i.kept)
    .forEach((item, index) => {
      const age = now - item.saved_at;
      const bucket =
        age < HOURLY_FOR_S
          ? `h${Math.floor(item.saved_at / 3600)}`
          : age < DAILY_FOR_S
            ? `d${Math.floor(item.saved_at / 86400)}`
            : null;
      if (index < KEEP_RECENT) {
        if (bucket) seen.add(bucket);
        survivors += 1;
        return;
      }
      if (bucket === null || seen.has(bucket) || survivors >= MAX_AUTO) {
        remove.push(item.name);
        return;
      }
      seen.add(bucket);
      survivors += 1;
    });
  return remove;
}

/** A canonical text of a project for telling identical snapshots apart (updated_at aside). */
export function fingerprintText(project: unknown): string {
  const { updated_at: _ignored, ...rest } = record(project);
  return stableJson(rest);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

// -- comparing a snapshot with the current project ------------------------------------------

export interface Changes {
  added: number;
  removed: number;
  changed: number;
}

export interface ChapterChange {
  id: string;
  title: string;
  status: "added" | "removed" | "changed";
  /** Paragraphs added, removed or rewritten in the chapter. */
  paragraphs: number;
}

export interface ProjectDiff {
  title: { from: string; to: string } | null;
  /** Words in the current project minus words in the snapshot. */
  words: number;
  chapters: ChapterChange[];
  scenes: Changes;
  clips: Changes;
  assets: Changes;
  /** Narration, voices, style or settings differ. */
  other: string[];
  identical: boolean;
}

const byId = (items: unknown[]): Map<string, Record<string, unknown>> => {
  const map = new Map<string, Record<string, unknown>>();
  items.map(record).forEach((item, index) => map.set(typeof item.id === "string" ? item.id : `#${index}`, item));
  return map;
};

function compare(from: Map<string, unknown>, to: Map<string, unknown>): Changes {
  const result: Changes = { added: 0, removed: 0, changed: 0 };
  for (const [id, value] of to) {
    if (!from.has(id)) result.added += 1;
    else if (stableJson(from.get(id)) !== stableJson(value)) result.changed += 1;
  }
  for (const id of from.keys()) if (!to.has(id)) result.removed += 1;
  return result;
}

const clipsOf = (project: Record<string, unknown>): Map<string, unknown> => {
  const map = new Map<string, unknown>();
  for (const track of list(record(project.timeline).tracks).map(record)) {
    for (const [id, clip] of byId(list(track.clips))) map.set(`${String(track.kind)}/${id}`, clip);
  }
  return map;
};

const OTHER_PARTS = ["brief", "style_bible", "voices", "pronunciation", "settings", "publish", "variants", "facts"] as const;

/** What changed from `snapshot` to `current`: the summary the history dialog shows. */
export function diffProjects(snapshot: Project | unknown, current: Project | unknown): ProjectDiff {
  const a = record(snapshot);
  const b = record(current);
  const titleA = String(a.title ?? "");
  const titleB = String(b.title ?? "");

  const chaptersA = byId(list(record(a.script).chapters));
  const chaptersB = byId(list(record(b.script).chapters));
  const chapters: ChapterChange[] = [];
  const paragraphMap = (chapter: Record<string, unknown>) =>
    new Map([...byId(list(chapter.paragraphs))].map(([id, p]) => [id, p.text] as [string, unknown]));
  for (const [id, chapter] of chaptersB) {
    const before = chaptersA.get(id);
    const title = String(chapter.title ?? "");
    if (!before) {
      chapters.push({ id, title, status: "added", paragraphs: list(chapter.paragraphs).length });
      continue;
    }
    const p = compare(paragraphMap(before), paragraphMap(chapter));
    const paragraphs = p.added + p.removed + p.changed;
    if (paragraphs || before.title !== chapter.title) chapters.push({ id, title, status: "changed", paragraphs });
  }
  for (const [id, chapter] of chaptersA) {
    if (!chaptersB.has(id)) {
      chapters.push({ id, title: String(chapter.title ?? ""), status: "removed", paragraphs: list(chapter.paragraphs).length });
    }
  }

  const scenes = compare(byId(list(a.scenes)), byId(list(b.scenes)));
  const clips = compare(clipsOf(a), clipsOf(b));
  const assets = compare(new Map(Object.entries(record(a.assets))), new Map(Object.entries(record(b.assets))));
  const other: string[] = OTHER_PARTS.filter((part) => stableJson(a[part] ?? null) !== stableJson(b[part] ?? null));
  const tracksA = list(record(a.timeline).tracks).map((t) => ({ ...record(t), clips: [] }));
  const tracksB = list(record(b.timeline).tracks).map((t) => ({ ...record(t), clips: [] }));
  if (stableJson(tracksA) !== stableJson(tracksB) || stableJson(record(a.timeline).markers) !== stableJson(record(b.timeline).markers)) {
    other.push("tracks");
  }
  if (a.language !== b.language) other.push("language");

  const empty = (c: Changes) => !c.added && !c.removed && !c.changed;
  const title = titleA !== titleB ? { from: titleA, to: titleB } : null;
  return {
    title,
    words: summarize(b).words - summarize(a).words,
    chapters,
    scenes,
    clips,
    assets,
    other,
    identical: !title && !chapters.length && empty(scenes) && empty(clips) && empty(assets) && !other.length,
  };
}
