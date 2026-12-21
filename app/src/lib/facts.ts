// Fact checking of the script (step 4, ADR 0056): facts.check jobs by chapter, their claims
// in project.facts, and the list of sources for the video description.

import type { FactClaim, FactSource, FactStatus, Job, Project, ScriptChapter } from "../engine/types";
import { newId, scriptOf, withScript } from "./wizard";

/** At most this many paragraphs go into one facts.check job (the engine's limit). */
export const MAX_PARAGRAPHS = 60;
const STATUSES: FactStatus[] = ["confirmed", "not_found", "contradicts"];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function factsOf(project: Project): FactClaim[] {
  return (project.facts ?? []).filter(
    (f): f is FactClaim & Record<string, unknown> =>
      isObj(f) && typeof f.id === "string" && typeof f.chapter_id === "string" && STATUSES.includes(f.status as FactStatus),
  );
}

export const withFacts = (project: Project, facts: FactClaim[]): Project => ({
  ...project,
  facts: facts as unknown as Record<string, unknown>[],
});

export function factsJobIds(project: Project): string[] {
  return scriptOf(project)
    .chapters.map((c) => c.facts_job_id)
    .filter((id): id is string => !!id);
}

/** The params of a facts.check job for a chapter, or null when it has no text. */
export function factsParams(project: Project, chapter: ScriptChapter, extra: Record<string, unknown>): Record<string, unknown> | null {
  const paragraphs = chapter.paragraphs
    .filter((p) => p.text.trim())
    .slice(0, MAX_PARAGRAPHS)
    .map((p) => ({ id: p.id, text: p.text.slice(0, 6000) }));
  if (!paragraphs.length) return null;
  return { ...extra, language: project.language, chapter_title: chapter.title, paragraphs };
}

/** Marks a chapter as being checked by the job (its old claims stay until the result). */
export const withFactsJob = (project: Project, chapterId: string, jobId: string): Project =>
  withScript(project, (s) => ({
    chapters: s.chapters.map((c) => (c.id === chapterId ? { ...c, facts_job_id: jobId, facts_error: null } : c)),
  }));

/** Writes a finished facts.check job into the project; null when it is not this project's. */
export function applyFactsJob(project: Project, job: Job): Project | null {
  const chapter = scriptOf(project).chapters.find((c) => c.facts_job_id === job.id);
  if (!chapter) return null;
  const ok = job.status === "done" && job.result !== null;
  const next = withScript(project, (s) => ({
    chapters: s.chapters.map((c) =>
      c.id !== chapter.id
        ? c
        : {
            ...c,
            facts_job_id: null,
            facts_error: ok ? null : job.status === "cancelled" ? "cancelled" : (job.error ?? "failed"),
            facts_checked: c.facts_checked || ok,
          },
    ),
  }));
  if (!ok) return next;
  const found = Array.isArray(job.result?.claims) ? (job.result.claims as unknown[]) : [];
  const claims: FactClaim[] = found.filter(isObj).map((c) => ({
    id: newId(),
    chapter_id: chapter.id,
    paragraph_id: String(c.paragraph_id ?? ""),
    quote: String(c.quote ?? ""),
    claim: String(c.claim ?? ""),
    status: STATUSES.includes(c.status as FactStatus) ? (c.status as FactStatus) : "not_found",
    found: String(c.found ?? ""),
    sources: Array.isArray(c.sources)
      ? c.sources.filter(isObj).map((s) => ({ kind: String(s.kind ?? ""), title: String(s.title ?? ""), url: String(s.url ?? "") }))
      : [],
  }));
  // A new check replaces the claims of the chapter.
  return withFacts(next, [...factsOf(next).filter((f) => f.chapter_id !== chapter.id), ...claims]);
}

const squash = (text: string): string => text.toLowerCase().split(/\s+/).filter(Boolean).join(" ");

/** True when the words of the claim are no longer in its paragraph (the text was edited). */
export function isStale(claim: FactClaim, chapter: ScriptChapter | undefined): boolean {
  const paragraph = chapter?.paragraphs.find((p) => p.id === claim.paragraph_id);
  if (!paragraph) return true;
  return !!claim.quote && !squash(paragraph.text).includes(squash(claim.quote));
}

export function factCounts(claims: FactClaim[]): Record<FactStatus, number> {
  const counts: Record<FactStatus, number> = { confirmed: 0, not_found: 0, contradicts: 0 };
  for (const claim of claims) if (!claim.dismissed) counts[claim.status] += 1;
  return counts;
}

/** Sources of the project in the order of the script, each once: for the video description. */
export function projectSources(project: Project): FactSource[] {
  const order = new Map(scriptOf(project).chapters.map((c, i) => [c.id, i]));
  const claims = factsOf(project)
    .filter((c) => order.has(c.chapter_id))
    .sort((a, b) => order.get(a.chapter_id)! - order.get(b.chapter_id)!);
  const seen = new Set<string>();
  const out: FactSource[] = [];
  for (const claim of claims) {
    for (const source of claim.sources) {
      if (!source.url || seen.has(source.url)) continue;
      seen.add(source.url);
      out.push(source);
    }
  }
  return out;
}

/** A link as people read it: Wikipedia gives titles percent-encoded. */
function readableUrl(url: string): string {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

/** The sources as lines for the video description. */
export const sourcesText = (sources: FactSource[]): string =>
  sources.map((s) => `${s.title} — ${readableUrl(s.url)}`).join("\n");
