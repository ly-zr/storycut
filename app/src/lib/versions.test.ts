// Version history: summaries, thinning of old snapshots and comparing versions. The engine
// repeats the summary and the thinning in Python (project/history.py); this test writes down
// what TypeScript computes, and the engine's tests check Python against the same file:
//   UPDATE_VERSION_PARITY=1 npx vitest run src/lib/versions.test.ts
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newProject } from "../web/project";
import {
  DAILY_FOR_S,
  diffProjects,
  fingerprintText,
  HOURLY_FOR_S,
  KEEP_RECENT,
  MAX_AUTO,
  snapshotsToDelete,
  summarize,
  type ThinItem,
} from "./versions";

const FIXTURE = new URL("../../../engine/tests/fixtures/version_parity.json", import.meta.url);

const NOW = 1_800_000_000;
const name = (t: number) => `${String(Math.round(t * 1000)).padStart(15, "0")}.json`;
const item = (t: number, kept = false): ThinItem => ({ name: name(t), saved_at: t, kept });

/** Several projects' worth of snapshot lists and what thinning removes from each. */
function thinningCases() {
  const cases: { now: number; items: ThinItem[] }[] = [];
  // A day of steady work: a snapshot every 10 minutes, a few saved by hand.
  cases.push({
    now: NOW,
    items: Array.from({ length: 150 }, (_, i) => item(NOW - i * 600, i % 37 === 5)),
  });
  // A project edited on and off over three months.
  cases.push({
    now: NOW,
    items: Array.from({ length: 120 }, (_, i) => item(NOW - i * 0.75 * 86400 - (i % 7) * 977)),
  });
  // Few snapshots, all old: the newest ones stay whatever their age.
  cases.push({ now: NOW, items: [item(NOW - 90 * 86400), item(NOW - 80 * 86400), item(NOW - 70 * 86400, true)] });
  // More saved-by-hand snapshots than are kept.
  cases.push({ now: NOW, items: Array.from({ length: 105 }, (_, i) => item(NOW - i * 3600, true)) });
  // Snapshots on the hour and day boundaries.
  cases.push({
    now: NOW,
    items: [0, 1, HOURLY_FOR_S - 1, HOURLY_FOR_S, HOURLY_FOR_S + 1, DAILY_FOR_S - 1, DAILY_FOR_S, DAILY_FOR_S + 1]
      .flatMap((age) => [age, age + 0.5])
      .concat(Array.from({ length: KEEP_RECENT }, (_, i) => i * 0.01))
      .map((age) => item(NOW - age)),
  });
  return cases.map((c) => ({ ...c, delete: snapshotsToDelete(c.items, c.now).sort() }));
}

function richProject() {
  const project = newProject("Падение Константинополя", "ru");
  return {
    ...project,
    id: "fixture",
    created_at: 1_700_000_000,
    updated_at: 1_700_000_100,
    script: {
      chapters: [
        { id: "c1", title: "Осада", paragraphs: [{ id: "p1", text: "Весной 1453 года армия  султана\nподошла к стенам." }, { id: "p2", text: "" }] },
        { id: "c2", title: "Штурм", paragraphs: [{ id: "p3", text: "Ночь на 29 мая." }, { id: "p4" }] },
        { id: "c3", title: "Пустая", paragraphs: [] },
      ],
    },
    scenes: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
    assets: { a1: { id: "a1" }, a2: { id: "a2" } },
    timeline: {
      ...project.timeline,
      duration_us: 61_500_000,
      tracks: project.timeline.tracks.map((t, i) => ({ ...t, clips: i === 2 ? [{ id: "k1" }, { id: "k2" }] : i === 3 ? [{ id: "k3" }] : [] })),
    },
  };
}

describe("summaries", () => {
  it("counts chapters, words, scenes, clips and assets", () => {
    expect(summarize(richProject())).toEqual({
      title: "Падение Константинополя",
      chapters: 3,
      words: 12,
      scenes: 3,
      clips: 3,
      assets: 2,
      duration_us: 61_500_000,
    });
  });

  it("survives a damaged file", () => {
    expect(summarize({ script: { chapters: "x" }, timeline: { tracks: [null], duration_us: "?" } })).toEqual({
      title: "",
      chapters: 0,
      words: 0,
      scenes: 0,
      clips: 0,
      assets: 0,
      duration_us: 0,
    });
  });
});

describe("thinning", () => {
  it("keeps recent snapshots, then one an hour and one a day", () => {
    const [day, months] = thinningCases();
    const left = day!.items.filter((i) => !day!.delete.includes(i.name));
    // Ten-minute snapshots: the last 20 stay, then one per hour of the remaining day.
    expect(left.filter((i) => !i.kept)).toHaveLength(KEEP_RECENT + Math.ceil((150 * 600 - KEEP_RECENT * 600) / 3600) - 1);
    expect(left.filter((i) => i.kept)).toHaveLength(day!.items.filter((i) => i.kept).length);
    const old = months!.items.filter((i) => !months!.delete.includes(i.name) && NOW - i.saved_at >= DAILY_FOR_S);
    expect(old.length).toBeLessThan(KEEP_RECENT + 1);
  });

  it("caps automatic and kept snapshots", () => {
    const many = Array.from({ length: 300 }, (_, i) => item(NOW - i * 3700));
    expect(many.length - snapshotsToDelete(many, NOW).length).toBeLessThanOrEqual(MAX_AUTO);
    const [, , , kept] = thinningCases();
    expect(kept!.delete).toHaveLength(5);
    expect(kept!.delete).toContain(name(NOW - 104 * 3600));
  });
});

describe("comparing versions", () => {
  it("reports what changed", () => {
    const before = richProject();
    const after = {
      ...before,
      title: "Конец Византии",
      updated_at: before.updated_at + 50,
      script: {
        chapters: [
          { ...before.script.chapters[0]!, paragraphs: [{ id: "p1", text: "Весной 1453 года." }, { id: "p5", text: "Новый абзац здесь" }] },
          before.script.chapters[1]!,
          { id: "c4", title: "Эпилог", paragraphs: [{ id: "p6", text: "Конец." }] },
        ],
      },
      scenes: [{ id: "s1" }, { id: "s2", visual_description: "стены" }],
      voices: { narrator: { voice: "x" } },
    };
    const diff = diffProjects(before, after);
    expect(diff.identical).toBe(false);
    expect(diff.title).toEqual({ from: "Падение Константинополя", to: "Конец Византии" });
    expect(diff.words).toBe(summarize(after).words - summarize(before).words);
    expect(diff.chapters).toEqual([
      { id: "c1", title: "Осада", status: "changed", paragraphs: 3 },
      { id: "c4", title: "Эпилог", status: "added", paragraphs: 1 },
      { id: "c3", title: "Пустая", status: "removed", paragraphs: 0 },
    ]);
    expect(diff.scenes).toEqual({ added: 0, removed: 1, changed: 1 });
    expect(diff.clips).toEqual({ added: 0, removed: 0, changed: 0 });
    expect(diff.other).toEqual(["voices"]);
  });

  it("finds a saved-again project identical", () => {
    const project = richProject();
    expect(diffProjects(project, { ...project, updated_at: project.updated_at + 1 }).identical).toBe(true);
    expect(fingerprintText(project)).toBe(fingerprintText({ ...structuredClone(project), updated_at: 0 }));
  });
});

describe("parity with the engine", () => {
  it("matches the fixture the engine tests use", () => {
    const project = richProject();
    const data = JSON.parse(
      JSON.stringify({
        constants: { KEEP_RECENT, HOURLY_FOR_S, DAILY_FOR_S, MAX_AUTO },
        summary: { project, expected: summarize(project) },
        thinning: thinningCases(),
      }),
    );
    if (process.env.UPDATE_VERSION_PARITY) writeFileSync(FIXTURE, `${JSON.stringify(data, null, 1)}\n`);
    expect(JSON.parse(readFileSync(FIXTURE, "utf-8"))).toEqual(data);
  });
});
