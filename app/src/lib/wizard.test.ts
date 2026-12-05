import { describe, expect, it } from "vitest";
import type { Job, Project } from "../engine/types";
import { newProject } from "../web/project";
import { applyJob, applyJobs, briefOf, chaptersFromConcept, scriptOf, withBrief, withScript } from "./wizard";

const job = (id: string, kind: string, status: Job["status"], result: Record<string, unknown> | null, params = {}): Job => ({
  id,
  kind,
  pool: "cpu",
  project_id: null,
  params,
  status,
  progress: 1,
  message: "",
  depends_on: [],
  result,
  error: status === "failed" ? "boom" : null,
  created_at: 0,
  updated_at: 0,
});

const concept = { title: "C", logline: "", angle: "", chapters: [{ title: "A", beats: ["x"] }, { title: "B", beats: [] }] };

function base(): Project {
  return newProject("Test", "ru");
}

describe("applying jobs", () => {
  it("appends or replaces topics", () => {
    let p = withBrief(base(), (b) => ({ ...b, topics: [{ title: "Old", summary: "", hook: "", visual_richness: 3 }], jobs: { topics: "j1" } }));
    const topic = { title: "New", summary: "", hook: "", visual_richness: 4 };
    p = applyJob(p, job("j1", "script.topics", "done", { topics: [topic] }, { append: true }))!;
    expect(briefOf(p).topics?.map((t) => t.title)).toEqual(["Old", "New"]);
    expect(briefOf(p).jobs).toEqual({});
    // already applied: nothing to do
    expect(applyJob(p, job("j1", "script.topics", "done", { topics: [] }))).toBeNull();
  });

  it("records failures and ignores unfinished jobs", () => {
    const p = withBrief(base(), (b) => ({ ...b, jobs: { concepts: "j2" } }));
    expect(applyJob(p, job("j2", "script.concepts", "running", null))).toBeNull();
    const failed = applyJob(p, job("j2", "script.concepts", "failed", null))!;
    expect(briefOf(failed).errors?.concepts).toBe("boom");
  });

  it("adds a merged concept and selects it", () => {
    const p = withBrief(base(), (b) => ({ ...b, concepts: [concept], jobs: { concept: "m" } }));
    const merged = { ...concept, title: "M" };
    const next = applyJob(p, job("m", "script.merge_concepts", "done", { concept: merged }))!;
    expect(briefOf(next).concept?.title).toBe("M");
    expect(briefOf(next).concepts).toHaveLength(2);
  });

  it("fills chapters and rewrites fragments", () => {
    const chapters = chaptersFromConcept(concept);
    chapters[0]!.job_id = "c0";
    let p = withScript(base(), () => ({ chapters }));
    p = applyJob(p, job("c0", "script.chapter", "done", { paragraphs: ["Раз два.", "Три."] }))!;
    const para = scriptOf(p).chapters[0]!.paragraphs[0]!;
    expect(para.text).toBe("Раз два.");

    p = withScript(p, (s) => ({
      chapters: s.chapters.map((c, i) =>
        i ? c : { ...c, paragraphs: c.paragraphs.map((x, j) => (j ? x : { ...x, pending: { job_id: "r", original: "два" } })) },
      ),
    }));
    p = applyJob(p, job("r", "script.rewrite", "done", { text: "четыре" }))!;
    expect(scriptOf(p).chapters[0]!.paragraphs[0]!.text).toBe("Раз четыре.");
  });

  it("reports jobs the engine no longer knows", () => {
    const p = withBrief(base(), (b) => ({ ...b, jobs: { topics: "gone" } }));
    const next = applyJobs(p, {})!;
    expect(briefOf(next).errors?.topics).toContain("lost");
  });
});
