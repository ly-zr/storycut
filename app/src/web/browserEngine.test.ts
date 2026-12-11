import { describe, expect, it, vi } from "vitest";
import type { EngineEvent } from "../engine/types";
import { BrowserEngine, type BrowserEnvironment } from "./browserEngine";
import { MemoryStore } from "./storage";

export function makeEngine(fetchFn: typeof fetch = () => Promise.reject(new Error("offline"))) {
  const download = vi.fn<BrowserEnvironment["download"]>();
  const env: BrowserEnvironment = {
    download,
    fetch: fetchFn,
    browserInfo: async () => ({
      user_agent: "test",
      webgpu: null,
      storage_usage_mb: 1,
      storage_quota_mb: 100,
      storage_persisted: false,
    }),
  };
  const store = new MemoryStore();
  return { store, download, engine: BrowserEngine.create(store, env) };
}

describe("browser engine projects", () => {
  it("creates, saves and reopens a project", async () => {
    const { engine: pending } = makeEngine();
    const engine = await pending;
    const { directory, project } = await engine.createProject("", "  Battle of Hastings ", "en");
    expect(directory).toBe(`browser:${project.id}`);
    expect(project.title).toBe("Battle of Hastings");
    expect(project.timeline.tracks.map((t) => t.kind)).toEqual([
      "graphics",
      "overlay_video",
      "main_video",
      "voice",
      "music",
      "sfx",
      "subtitles",
    ]);

    await engine.saveProject(directory, { ...project, title: "Hastings 1066" });
    const reopened = await engine.openProject(directory);
    expect(reopened.project.title).toBe("Hastings 1066");

    const recent = await engine.recentProjects();
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ path: directory, title: "Hastings 1066", exists: true });
  });

  it("refuses to save a project under another id", async () => {
    const engine = await makeEngine().engine;
    const a = await engine.createProject("", "A", "ru");
    const b = await engine.createProject("", "B", "ru");
    await expect(engine.saveProject(a.directory, b.project)).rejects.toThrow(/does not match/);
  });

  it("keeps snapshots and restores them reversibly", async () => {
    const engine = await makeEngine().engine;
    const { directory, project } = await engine.createProject("", "V1", "de");
    await engine.saveProject(directory, project, { kind: "manual" });
    await engine.saveProject(directory, { ...project, title: "V2" }, { kind: "ai", reason: "script" });

    const snapshots = await engine.snapshots(directory);
    expect(snapshots.map((s) => [s.kind, s.reason, s.kept, s.summary.title])).toEqual([
      ["ai", "script", false, "V2"],
      ["manual", null, true, "V1"],
    ]);
    const oldest = snapshots[snapshots.length - 1]!;
    expect((await engine.snapshotProject(directory, oldest.name)).title).toBe("V1");
    await engine.saveProject(directory, { ...project, title: "V3" });
    const restored = await engine.restoreSnapshot(directory, oldest.name);
    expect(restored.project.title).toBe("V1");
    // The state before the restore became a snapshot too.
    const after = await engine.snapshots(directory);
    expect(after.map((s) => [s.kind, s.summary.title])[0]).toEqual(["restore", "V3"]);
    await expect(engine.restoreSnapshot(directory, "nope.json")).rejects.toThrow();
  });

  it("skips identical snapshots, names and deletes them", async () => {
    const engine = await makeEngine().engine;
    const { directory, project } = await engine.createProject("", "Same", "en");
    await engine.saveProject(directory, project, { kind: "auto" });
    await engine.saveProject(directory, project, { kind: "auto" });
    let list = await engine.snapshots(directory);
    expect(list).toHaveLength(1);
    expect(list[0]!.kept).toBe(false);
    // Saving the same state by hand marks the snapshot as the user's.
    await engine.saveProject(directory, project, { kind: "manual", label: "  Draft  " });
    list = await engine.snapshots(directory);
    expect(list.map((s) => [s.kind, s.label, s.kept])).toEqual([["manual", "Draft", true]]);

    const renamed = await engine.labelSnapshot(directory, list[0]!.name, "Final cut");
    expect(renamed.label).toBe("Final cut");
    await engine.deleteSnapshot(directory, list[0]!.name);
    expect(await engine.snapshots(directory)).toEqual([]);
    await expect(engine.deleteSnapshot(directory, list[0]!.name)).rejects.toThrow();
  });

  it("exports and imports project files", async () => {
    const { engine: pending, download } = makeEngine();
    const engine = await pending;
    const { directory, project } = await engine.createProject("", "Exported", "es");
    await engine.exportProject(directory);
    expect(download).toHaveBeenCalledOnce();
    const [name, text] = download.mock.calls[0]!;
    expect(name).toBe("project.storycut.json");

    const other = await makeEngine().engine;
    const imported = await other.importProject(text);
    expect(imported.project).toEqual(project);

    await expect(other.importProject("{not json")).rejects.toThrow(/JSON/);
    await expect(other.importProject('{"hello": 1}')).rejects.toThrow(/not a valid/);
    await expect(
      other.importProject(JSON.stringify({ ...project, schema_version: 99 })),
    ).rejects.toThrow(/newer/);
  });

  it("deletes a project with its snapshots", async () => {
    const { engine: pending, store } = makeEngine();
    const engine = await pending;
    const { directory, project } = await engine.createProject("", "Doomed", "ru");
    await engine.saveProject(directory, project, { kind: "manual" });
    await engine.forgetRecent(directory);
    expect(await engine.recentProjects()).toEqual([]);
    expect(await store.entries("snapshots")).toEqual([]);
    await expect(engine.openProject(directory)).rejects.toThrow(/not found/);
  });

  it("rejects paths that are not project ids", async () => {
    const engine = await makeEngine().engine;
    await expect(engine.openProject("browser:../etc")).rejects.toThrow(/not a project/);
  });

  it("writes a redacted diagnostics report", async () => {
    const { engine: pending, download } = makeEngine();
    const engine = await pending;
    const { directory } = await engine.createProject("", "Secret title", "ru");
    await engine.diagnosticsReport(directory);
    const text = download.mock.calls[0]![1];
    expect(text).not.toContain("Secret title");
    expect(JSON.parse(text).project.title).toBe("<12 chars>");
  });
});

describe("browser engine jobs", () => {
  it("runs jobs and streams their progress", async () => {
    vi.useFakeTimers();
    try {
      const engine = await makeEngine().engine;
      const events: EngineEvent[] = [];
      const stream = engine.events();
      stream.on((e) => events.push(e));
      stream.start();

      const job = await engine.submitJob("debug.countdown", { steps: 3, step_s: 0.1 });
      await vi.runAllTimersAsync();
      const [done] = await engine.jobs();
      expect(done).toMatchObject({ id: job.id, status: "done", progress: 1 });
      expect(done?.result).toEqual({ steps: 3, resumed_from: 0 });
      const updates = events.filter((e) => e.type === "job.updated");
      expect(updates.length).toBeGreaterThan(3);
      await expect(engine.submitJob("no.such.kind")).rejects.toThrow(/unknown/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("browser engine series presets", () => {
  it("keeps a preset with its files and copies them into a new project", async () => {
    const { engine: pending, store } = makeEngine();
    const engine = await pending;
    const first = await engine.createProject("", "First", "ru");
    const lut = "LUT_3D_SIZE 2\n" + "0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
    const { path } = await engine.addLut(first.directory, "Film.cube", lut);
    const saved = await engine.saveSeriesPreset(first.directory, {
      id: "imp",
      name: "  Империи ",
      files: [path, "media/lost.png", "../x", path],
    });
    expect(saved).toMatchObject({ id: "imp", name: "Империи", files: [path] });
    expect((await engine.seriesPresets()).map((p) => p.id)).toEqual(["imp"]);

    const second = await engine.createProject("", "Second", "ru");
    expect(await engine.copySeriesPresetFiles(second.directory, "imp")).toEqual({ files: [path] });
    expect(await (await engine.readMedia(second.directory, path)).text()).toBe(lut);

    await expect(engine.saveSeriesPreset(first.directory, { id: "../x", name: "a" })).rejects.toThrow(/bad preset id/);
    await expect(engine.saveSeriesPreset(first.directory, { id: "b", name: " " })).rejects.toThrow(/needs a name/);

    await engine.deleteSeriesPreset("imp");
    expect(await engine.seriesPresets()).toEqual([]);
    expect(await store.keys("presets")).toEqual([]);
    await expect(engine.copySeriesPresetFiles(second.directory, "imp")).rejects.toThrow(/no such preset/);
  });
});
