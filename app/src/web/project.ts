// Project creation and checks for the browser engine.
// Mirrors engine/storycut_engine/project/{schema,migrations}.py and diagnostics.redact_project:
// keep them in step when the project format changes (docs/project-format.md).

import { LANGUAGES, type Language, type Project, type TrackKind } from "../engine/types";

export const SCHEMA_VERSION = 1;

export const TRACK_ORDER: TrackKind[] = [
  "graphics",
  "overlay_video",
  "main_video",
  "voice",
  "music",
  "sfx",
  "subtitles",
];

export function uid(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

export const nowSeconds = (): number => Date.now() / 1000;

export function newProject(title: string, language: Language): Project {
  const trimmed = title.trim();
  if (!trimmed || trimmed.length > 300) throw new Error("title must be 1–300 characters");
  const now = nowSeconds();
  return {
    schema_version: 1,
    id: uid(),
    title: trimmed,
    language,
    created_at: now,
    updated_at: now,
    settings: { resolution: [1920, 1080], fps: 30, sample_rate: 48000 },
    brief: {},
    style_bible: {},
    script: { chapters: [] },
    facts: [],
    pronunciation: {},
    voices: {},
    scenes: [],
    assets: {},
    timeline: {
      duration_us: 0,
      tracks: TRACK_ORDER.map((kind) => ({
        id: `track_${kind}`,
        kind,
        name: "",
        muted: false,
        locked: false,
        hidden: false,
        volume_db: 0,
        clips: [],
      })),
      markers: [],
    },
    variants: {},
    publish: {},
  };
}

type Migration = (data: Record<string, unknown>) => Record<string, unknown>;
/** `MIGRATIONS[n]` upgrades version n to n + 1. */
const MIGRATIONS: Record<number, Migration> = {};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Migrates and checks a project read from storage or from an imported file.
 * The Python engine validates every field with pydantic; here we check the structure the
 * interface relies on, which is enough to reject foreign or broken files.
 */
export function parseProject(raw: unknown): Project {
  if (!isObject(raw)) throw new Error("not a StoryCut project: expected a JSON object");
  let data = raw;
  let version = Number(data.schema_version ?? 1);
  if (!Number.isInteger(version) || version < 1) throw new Error("bad schema_version");
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `project schema v${version} is newer than supported v${SCHEMA_VERSION}; update StoryCut`,
    );
  }
  while (version < SCHEMA_VERSION) {
    const migration = MIGRATIONS[version];
    if (!migration) throw new Error(`no migration from schema v${version}`);
    data = { ...migration(data), schema_version: version + 1 };
    version += 1;
  }

  const problems: string[] = [];
  if (typeof data.id !== "string" || !data.id) problems.push("id");
  if (typeof data.title !== "string" || !data.title || data.title.length > 300) problems.push("title");
  if (!LANGUAGES.includes(data.language as Language)) problems.push("language");
  if (!isObject(data.settings)) problems.push("settings");
  const timeline = data.timeline;
  if (!isObject(timeline) || !Array.isArray(timeline.tracks) || !Array.isArray(timeline.markers)) {
    problems.push("timeline");
  } else {
    for (const track of timeline.tracks) {
      if (!isObject(track) || !TRACK_ORDER.includes(track.kind as TrackKind) || !Array.isArray(track.clips)) {
        problems.push("timeline.tracks");
        break;
      }
    }
  }
  if (problems.length) throw new Error(`not a valid StoryCut project: ${problems.join(", ")}`);
  return data as unknown as Project;
}

// Sections with the user's own writing; only their shape goes into a diagnostics report.
const PRIVATE_SECTIONS = ["brief", "script", "facts", "publish", "pronunciation", "stress", "variants", "translation", "shorts", "title", "reader_translations"];

function redact(value: unknown): unknown {
  if (typeof value === "string") return `<${value.length} chars>`;
  if (Array.isArray(value)) return value.map(redact);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]));
  return value;
}

export function redactProject(project: Project): Record<string, unknown> {
  const out: Record<string, unknown> = { ...project };
  for (const key of PRIVATE_SECTIONS) if (key in out) out[key] = redact(out[key]);
  return out;
}
