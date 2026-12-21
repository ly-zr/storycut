import { describe, expect, it } from "vitest";
import type { Job, Project } from "../engine/types";
import { factCounts, factsOf, factsParams, isStale, projectSources, sourcesText, withFactsJob } from "./facts";
import { applyJobs, pendingJobIds, scriptOf } from "./wizard";

const chapter = (id: string, texts: string[]) => ({
  id,
  title: `Chapter ${id}`,
  beats: [],
  paragraphs: texts.map((text, i) => ({ id: `${id}p${i + 1}`, text, stale: false })),
});

const project = (): Project =>
  ({
    id: "p",
    language: "ru",
    facts: [],
    brief: {},
    scenes: [],
    script: { chapters: [chapter("a", ["Город пал 29 мая 1453 года.", "  "]), chapter("b", ["Мехмеду II был 21 год."])] },
  }) as unknown as Project;

const wiki = { kind: "wikipedia", title: "Wikipedia (ru): Падение", url: "https://ru.wikipedia.org/wiki/X" };

const done = (id: string, claims: unknown[]): Job =>
  ({ id, kind: "facts.check", status: "done", result: { claims }, params: {}, error: null }) as unknown as Job;

describe("fact checking in the project", () => {
  it("sends the chapter's paragraphs with text", () => {
    const p = project();
    expect(factsParams(p, scriptOf(p).chapters[0]!, { title: "T" })).toEqual({
      title: "T",
      language: "ru",
      chapter_title: "Chapter a",
      paragraphs: [{ id: "ap1", text: "Город пал 29 мая 1453 года." }],
    });
  });

  it("applies the result of a check and replaces the old claims of the chapter", () => {
    let p = withFactsJob(project(), "a", "j1");
    expect(pendingJobIds(p)).toContain("j1");
    const claim = { paragraph_id: "ap1", quote: "29 мая 1453", claim: "Fell in 1453.", status: "confirmed", found: "", sources: [wiki] };
    p = applyJobs(p, { j1: done("j1", [claim, { ...claim, status: "contradicts", found: "28 мая" }]) })!;
    expect(pendingJobIds(p)).not.toContain("j1");
    expect(factsOf(p)).toHaveLength(2);
    expect(scriptOf(p).chapters[0]).toMatchObject({ facts_job_id: null, facts_error: null, facts_checked: true });
    expect(factCounts(factsOf(p))).toEqual({ confirmed: 1, not_found: 0, contradicts: 1 });

    p = withFactsJob(p, "a", "j2");
    p = applyJobs(p, { j2: done("j2", [{ ...claim, status: "weird" }]) })!;
    expect(factsOf(p).map((f) => f.status)).toEqual(["not_found"]);
  });

  it("keeps the old claims when the check fails", () => {
    let p = withFactsJob(project(), "b", "j1");
    p = applyJobs(p, {})!;
    expect(scriptOf(p).chapters[1]!.facts_error).toContain("lost");
    expect(scriptOf(p).chapters[1]!.facts_job_id).toBeNull();
  });

  it("notices edited text and collects sources once, in script order", () => {
    let p = withFactsJob(withFactsJob(project(), "a", "ja"), "b", "jb");
    const other = { kind: "wikidata", title: "Wikidata: Q1", url: "https://www.wikidata.org/wiki/Q1" };
    p = applyJobs(p, {
      jb: done("jb", [{ paragraph_id: "bp1", quote: "был  21 год", claim: "21", status: "confirmed", sources: [other] }]),
      ja: done("ja", [
        { paragraph_id: "ap1", quote: "29 мая 1453", claim: "x", status: "confirmed", sources: [wiki] },
        { paragraph_id: "ap1", quote: "Город пал", claim: "y", status: "confirmed", sources: [wiki] },
      ]),
    })!;
    expect(projectSources(p).map((s) => s.url)).toEqual([wiki.url, other.url]);
    expect(sourcesText(projectSources(p)).split("\n")[0]).toBe(`${wiki.title} — ${wiki.url}`);
    const chapters = scriptOf(p).chapters;
    const claims = factsOf(p);
    expect(isStale(claims.find((c) => c.claim === "21")!, chapters[1])).toBe(false);
    const edited = { ...chapters[0]!, paragraphs: [{ ...chapters[0]!.paragraphs[0]!, text: "Город пал весной." }] };
    expect(isStale(claims.find((c) => c.claim === "x")!, edited)).toBe(true);
    expect(isStale(claims.find((c) => c.claim === "y")!, edited)).toBe(false);
  });
});
