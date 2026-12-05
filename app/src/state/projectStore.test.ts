import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineClient } from "../engine/client";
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
    useEngine.setState({ client: { saveProject } as unknown as EngineClient });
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
