// "Project licenses" (stage 5, ADR 0068): every asset the video uses, by kind of license, with
// the problems that can get a monetized video claimed or taken down. The YouTube package builds
// its credits from the same origins (lib/youtube.ts), so what is fixed here is credited there.
//
// Everything is read from the project: nothing is stored but the corrections of an asset's
// origin the author makes on the screen (license, author, source, ready credit line).

import type { Language, MediaAsset, Project, Timeline } from "../engine/types";
import { creditLine, type CreditKind } from "./youtube";

type Origin = MediaAsset["origin"];

/** What a license lets the video do, as the screen groups it. */
export type LicenseClass =
  | "free" // PD, CC0: nothing is owed
  | "attribution" // CC BY: the author goes to the description
  | "share_alike" // CC BY-SA: credit, and a changed picture stays under the same license
  | "stock" // Pexels, Pixabay: free under the stock's own license
  | "generated" // made by a generator of the app (pictures, music, footage)
  | "manual_ai" // made by hand in a web AI service: its terms apply
  | "own" // the author's own work, as the author said
  | "user" // the author's file with no license given
  | "noncommercial" // NC: not for a monetized video
  | "no_derivatives" // ND: no changes allowed
  | "unknown";

export const LICENSE_CLASSES: LicenseClass[] = [
  "free",
  "attribution",
  "share_alike",
  "stock",
  "generated",
  "manual_ai",
  "own",
  "user",
  "noncommercial",
  "no_derivatives",
  "unknown",
];

export type IssueSeverity = "error" | "warning" | "info";

export type LicenseIssueKind =
  | "noncommercial"
  | "unknown"
  | "sa_music"
  | "no_derivatives"
  | "unconfirmed"
  | "no_author"
  | "no_source"
  | "share_alike"
  | "service_terms";

export const ISSUE_SEVERITY: Record<LicenseIssueKind, IssueSeverity> = {
  noncommercial: "error",
  unknown: "error",
  sa_music: "error",
  no_derivatives: "warning",
  unconfirmed: "warning",
  no_author: "warning",
  no_source: "warning",
  share_alike: "info",
  service_terms: "info",
};

/** The license value the screen stores for "my own work". */
export const OWN_WORK = "Own work";

/** Licenses the screen offers when the author fills an origin in. */
export const LICENSE_CHOICES = [OWN_WORK, "CC0", "PD", "CC-BY-4.0", "CC-BY-SA-4.0", "Pexels", "Pixabay"];

const FREE = /^(cc0|cc-zero|pd\b|pd-|public domain|no restrictions)/i;
const CC = /^cc[ -]?by/i;

/** "CC BY-SA 4.0", "cc-by-sa-4.0" → "CC-BY-SA-4.0"; anything else is kept, trimmed. */
export function normalizeLicense(license: string | null | undefined): string {
  const text = (license ?? "").trim().replace(/\s+/g, " ");
  if (!CC.test(text)) return text;
  return text.toUpperCase().replace(/[ _]+/g, "-");
}

/** The kind of license of an asset's origin. */
export function licenseClass(origin: Partial<Origin> | undefined): LicenseClass {
  const license = normalizeLicense(origin?.license);
  if (CC.test(license) && license.includes("-NC")) return "noncommercial";
  if (CC.test(license) && license.includes("-ND")) return "no_derivatives";
  const type = origin?.type;
  if (type === "generated") return "generated";
  if (type === "manual_ai" && !license.startsWith("CC")) return "manual_ai";
  if (license === OWN_WORK) return "own";
  if (FREE.test(license)) return "free";
  if (CC.test(license)) return license.includes("-SA") ? "share_alike" : "attribution";
  if (/^(pexels|pixabay)$/i.test(license)) return "stock";
  if (type === "user" && !license) return "user";
  return "unknown";
}

/** The page of a license, when it is a well-known one. */
export function licenseUrl(license: string | null | undefined): string | null {
  const name = normalizeLicense(license);
  const cc = /^CC-(BY(?:-(?:SA|NC|ND))*)(?:-([\d.]+))?$/.exec(name);
  if (cc) return `https://creativecommons.org/licenses/${cc[1]!.toLowerCase()}/${cc[2] ?? "4.0"}/`;
  if (/^cc0/i.test(name)) return "https://creativecommons.org/publicdomain/zero/1.0/";
  if (/^pexels$/i.test(name)) return "https://www.pexels.com/license/";
  if (/^pixabay$/i.test(name)) return "https://pixabay.com/service/license-summary/";
  if (/^apache-2\.0$/i.test(name)) return "https://www.apache.org/licenses/LICENSE-2.0";
  return null;
}

export interface LicenseIssue {
  kind: LicenseIssueKind;
  severity: IssueSeverity;
}

/** What may be wrong with an asset used as `use` in a monetized video. */
export function issuesOf(origin: Partial<Origin> | undefined, use: CreditKind): LicenseIssue[] {
  const kinds: LicenseIssueKind[] = [];
  const cls = licenseClass(origin);
  if (cls === "noncommercial") kinds.push("noncommercial");
  if (cls === "unknown") kinds.push("unknown");
  if (cls === "no_derivatives") kinds.push("no_derivatives");
  if (cls === "user") kinds.push("unconfirmed");
  if (cls === "manual_ai") kinds.push("service_terms");
  const attributed = cls === "attribution" || cls === "share_alike";
  // Music set to a moving image is an adaptation: share-alike would bind the whole video.
  if (cls === "share_alike" && use === "music") kinds.push("sa_music");
  else if (cls === "share_alike") kinds.push("share_alike");
  if (attributed && !(origin?.author ?? "").trim() && !(origin?.attribution ?? "").trim()) kinds.push("no_author");
  if ((origin?.type === "archive" || origin?.type === "stock") && !(origin.url ?? "").trim()) kinds.push("no_source");
  return kinds.map((kind) => ({ kind, severity: ISSUE_SEVERITY[kind] }));
}

export interface LicenseEntry {
  asset_id: string;
  /** How the video uses it (the group of the YouTube credits). */
  use: CreditKind;
  kind: "image" | "video" | "audio";
  origin: Partial<Origin>;
  cls: LicenseClass;
  license: string;
  /** A short name: the quoted title of the credit, or the file name. */
  name: string;
  /** The line the description credits it with ("" when nothing is owed). */
  credit: string;
  issues: LicenseIssue[];
  /** Clips using it in the open version. */
  uses: number;
  /** Its first clip in the open version (none when only other versions use it). */
  first_us: number | null;
  first_clip_id: string | null;
  /** Other language versions that use it. */
  languages: Language[];
}

export interface LicenseSummary {
  entries: LicenseEntry[];
  counts: Record<LicenseClass, number>;
  errors: number;
  warnings: number;
  /** Assets of the media library that no version uses (they do not get into the video). */
  unused: number;
}

const USE_OF: Partial<Record<string, CreditKind>> = {
  main_video: "pictures",
  overlay_video: "pictures",
  graphics: "pictures",
  music: "music",
  sfx: "sounds",
};

interface Use {
  use: CreditKind;
  start: number;
  clip: string;
}

/** Clips with an asset by asset, in the order they play; voice-over and subtitles are left out. */
function usesOf(timeline: Timeline | undefined): Map<string, Use[]> {
  const out = new Map<string, Use[]>();
  for (const track of timeline?.tracks ?? []) {
    const use = USE_OF[track.kind];
    if (!use) continue;
    for (const clip of track.clips) {
      if (!clip.asset_id) continue;
      const list = out.get(clip.asset_id) ?? [];
      list.push({ use, start: clip.start_us, clip: clip.id });
      out.set(clip.asset_id, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.start - b.start);
  return out;
}

/** The voice-over's own assets: generated speech needs no license check. */
function voiceAssets(project: Project): Set<string> {
  const ids = new Set<string>();
  const timelines = [project.timeline, ...Object.values(project.variants ?? {}).map((v) => (v as { timeline?: Timeline }).timeline)];
  for (const timeline of timelines) {
    for (const track of timeline?.tracks ?? []) if (track.kind === "voice") for (const clip of track.clips) if (clip.asset_id) ids.add(clip.asset_id);
  }
  return ids;
}

/** A short name of an asset: the quoted title of its credit, or its file name. */
export function assetName(asset: { path?: string; origin?: Partial<Origin> }): string {
  const quoted = /"([^"]{1,120})"/.exec(asset.origin?.attribution ?? "");
  if (quoted) return quoted[1]!;
  const file = (asset.path ?? "").split(/[\\/]/).pop() ?? "";
  return file || "—";
}

const RANK: Record<IssueSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Every asset the video uses in any language version, in the order the open version plays them. */
export function projectLicenses(project: Project): LicenseSummary {
  const open = usesOf(project.timeline);
  const others = Object.entries(project.variants ?? {}).map(([lang, v]) => [lang as Language, usesOf((v as { timeline?: Timeline }).timeline)] as const);
  const entries: LicenseEntry[] = [];
  const counts = Object.fromEntries(LICENSE_CLASSES.map((c) => [c, 0])) as Record<LicenseClass, number>;
  let errors = 0;
  let warnings = 0;
  let unused = 0;
  const voice = voiceAssets(project);
  for (const [id, raw] of Object.entries(project.assets)) {
    const asset = raw as { kind?: string; path?: string; origin?: Partial<Origin> };
    const here = open.get(id) ?? [];
    const languages = others.filter(([, uses]) => uses.has(id)).map(([lang]) => lang);
    if (!here.length && !languages.length) {
      if (!voice.has(id)) unused++;
      continue;
    }
    const first = here[0] ?? others.map(([, uses]) => uses.get(id)?.[0]).find(Boolean)!;
    const origin = asset.origin ?? {};
    const issues = issuesOf(origin, first.use).sort((a, b) => RANK[a.severity] - RANK[b.severity]);
    const cls = licenseClass(origin);
    counts[cls]++;
    errors += issues.filter((i) => i.severity === "error").length ? 1 : 0;
    warnings += !issues.some((i) => i.severity === "error") && issues.some((i) => i.severity === "warning") ? 1 : 0;
    entries.push({
      asset_id: id,
      use: first.use,
      kind: (asset.kind ?? "image") as LicenseEntry["kind"],
      origin,
      cls,
      license: normalizeLicense(origin.license),
      name: assetName(asset),
      credit: creditLine(origin),
      issues,
      uses: here.length,
      first_us: here[0]?.start ?? null,
      first_clip_id: here[0]?.clip ?? null,
      languages,
    });
  }
  entries.sort((a, b) => (a.first_us ?? Number.MAX_SAFE_INTEGER) - (b.first_us ?? Number.MAX_SAFE_INTEGER));
  return { entries, counts, errors, warnings, unused };
}

/** The worst severity of an entry, or null when it has nothing to say. */
export const worstOf = (entry: LicenseEntry): IssueSeverity | null => entry.issues[0]?.severity ?? null;

/** Assets with an error or a warning: what the screen's button counts. */
export const problemCount = (summary: LicenseSummary): number => summary.errors + summary.warnings;

/** The project with the origin of one asset changed (the fields the screen edits). */
export function withOrigin(project: Project, assetId: string, patch: Partial<Pick<Origin, "license" | "author" | "url" | "attribution">>): Project {
  const asset = project.assets[assetId] as { origin?: Origin } | undefined;
  if (!asset?.origin) return project;
  const clean = (value: string | null | undefined) => {
    const text = (value ?? "").trim();
    return text ? text : null;
  };
  const origin = { ...asset.origin };
  if ("license" in patch) origin.license = clean(normalizeLicense(patch.license));
  if ("author" in patch) origin.author = clean(patch.author);
  if ("url" in patch) origin.url = clean(patch.url);
  if ("attribution" in patch) origin.attribution = clean(patch.attribution);
  return { ...project, assets: { ...project.assets, [assetId]: { ...asset, origin } } };
}

// -- report -------------------------------------------------------------------------------------

export type Label = (key: string, vars?: Record<string, unknown>) => string;

const timecode = (us: number): string => {
  const total = Math.floor(us / 1_000_000);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(total / 3600);
  return h ? `${h}:${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}` : `${two(Math.floor(total / 60))}:${two(total % 60)}`;
};

/** A plain-text record of the licenses: kept with the video in case of a claim. */
export function licenseReport(project: Project, summary: LicenseSummary, label: Label): string {
  const lines = [label("licenses.report.heading", { title: project.title }), ""];
  for (const use of ["pictures", "music", "sounds"] as CreditKind[]) {
    const group = summary.entries.filter((e) => e.use === use);
    if (!group.length) continue;
    lines.push(`${label(`licenses.use.${use}`)}:`);
    for (const e of group) {
      const at = e.first_us === null ? e.languages.join(", ") : timecode(e.first_us);
      const parts = [e.name, e.license || label(`licenses.class.${e.cls}`), e.origin.author, e.origin.url, licenseUrl(e.license)];
      lines.push(`${at}\t${parts.filter((p) => p && String(p).trim()).join(" · ")}`);
      if (e.origin.type === "generated" || e.origin.type === "manual_ai") {
        const made = [e.origin.provider, e.origin.model].filter(Boolean).join(" / ");
        if (made) lines.push(`\t${label("licenses.report.made", { by: made })}`);
      }
      for (const issue of e.issues) lines.push(`\t! ${label(`licenses.issue.${issue.kind}`)}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
