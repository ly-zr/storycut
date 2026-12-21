import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineApi } from "../engine/api";
import type { Project } from "../engine/types";
import { useEngine } from "./engineStore";
import { useProject } from "./projectStore";

const project = { id: "p1", title: "Test", updated_at: 1 } as Project;

describe("project store", () => {
  let resolveSave: (value: { updated_at: number }) => void;
  const saveProject = vi.fn(
    () => new Promise<{ updated_at: number }>((resolve) => (resolveSave = resolve)),
  );

  beforeEach(() => {
    saveProject.mockClear();
    useEngine.setState({ client: { saveProject } as unknown as EngineApi });
    useProject.getState().setLoaded("/tmp/p", project);
  });

  it("does not save a clean project", async () => {
    await useProject.getState().save();
    expect(saveProject).not.toHaveBeenCalled();
  });

  it("stays dirty when edited during a save", async () => {
    useProject.getState().update((p) => ({ ...p, title: "A" }));
    const saving = useProject.getState().save();
    expect(useProject.getState().saveState).toBe("saving");
    useProject.getState().update((p) => ({ ...p, title: "B" }));
    resolveSave({ updated_at: 2 });
    await saving;
    expect(useProject.getState().saveState).toBe("dirty");
    expect(useProject.getState().project?.title).toBe("B");
  });

  it("becomes saved after a clean save", async () => {
    useProject.getState().update((p) => ({ ...p, title: "A" }));
    const saving = useProject.getState().save();
    resolveSave({ updated_at: 3 });
    await saving;
    expect(useProject.getState().saveState).toBe("saved");
    expect(useProject.getState().project?.updated_at).toBe(3);
  });
});

describe("undo history", () => {
  const timeline = (duration_us: number) => ({ duration_us, tracks: [], markers: [] });
  const withTimeline = { ...project, timeline: timeline(0) } as Project;

  beforeEach(() => useProject.getState().setLoaded("/tmp/p", withTimeline));

  it("undoes and redoes edits", () => {
    const store = useProject.getState;
    expect(store().edit("history.split", () => timeline(1))).toBe(true);
    expect(store().edit("history.move", () => timeline(2))).toBe(true);
    store().undo();
    expect(store().project?.timeline.duration_us).toBe(1);
    store().undo();
    expect(store().project?.timeline.duration_us).toBe(0);
    store().redo();
    expect(store().project?.timeline.duration_us).toBe(1);
    expect(store().future.map((e) => e.label)).toEqual(["history.move"]);
    // A new edit drops what could be redone.
    store().edit("history.delete", () => timeline(5));
    expect(store().future).toEqual([]);
  });

  it("does not record an edit that cannot be done", () => {
    expect(useProject.getState().edit("history.split", () => null)).toBe(false);
    expect(useProject.getState().past).toEqual([]);
  });

  it("records a drag as one step", () => {
    const store = useProject.getState;
    store().beginGesture();
    for (let i = 1; i <= 5; i++) store().gesture(() => timeline(i));
    store().endGesture("history.move");
    expect(store().past).toHaveLength(1);
    store().undo();
    expect(store().project?.timeline.duration_us).toBe(0);
  });

  it("forgets the history when the timeline is replaced outside the editor", () => {
    const store = useProject.getState;
    store().edit("history.split", () => timeline(1));
    store().update((p) => ({ ...p, title: "Other" }));
    expect(store().past).toHaveLength(1);
    store().update((p) => ({ ...p, timeline: timeline(9) }));
    expect(store().past).toHaveLength(0);
  });
});
