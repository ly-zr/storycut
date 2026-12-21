import { describe, expect, it } from "vitest";
import type { Job, Project } from "../engine/types";
import { applyRenderJob, encoderLabel, exportStage, formatSize, isAudioPreset, PRESET_SIZE, presetsFor, renderJobIds, renderOf, withRender } from "./exportVideo";
import { applyJob, pendingJobIds } from "./wizard";

const project = (): Project =>
  ({ id: "p", publish: {}, script: { chapters: [] }, brief: {}, scenes: [], assets: {}, timeline: { duration_us: 0, tracks: [], markers: [] } }) as unknown as Project;

const job = (status: Job["status"], extra: Partial<Job> = {}): Job =>
  ({ id: "j1", kind: "render.export", status, params: {}, result: null, error: null, progress: 1, message: "", ...extra }) as Job;

describe("export state", () => {
  it("tracks the running job and records the result", () => {
    const running = withRender(project(), () => ({ job_id: "j1", preset: "draft_720p" }));
    expect(renderJobIds(running)).toEqual(["j1"]);
    expect(pendingJobIds(running)).toContain("j1");

    const result = { path: "renders/A/A.mp4", absolute_path: "/x/renders/A/A.mp4", size_bytes: 5e6, parts: 2, reused_parts: 0 };
    const done = applyJob(running, job("done", { result }))!;
    expect(renderOf(done)).toMatchObject({ job_id: null, error: null, preset: "draft_720p", last: { path: "renders/A/A.mp4" } });
    expect(renderJobIds(done)).toEqual([]);
  });

  it("keeps the last result when an export fails, and ignores other jobs", () => {
    const before = withRender(project(), () => ({ job_id: "j1", last: { path: "old.mp4" } as never }));
    const failed = applyRenderJob(before, job("failed", { error: "RenderError: FFmpeg was not found" }))!;
    expect(renderOf(failed)).toMatchObject({ job_id: null, error: "RenderError: FFmpeg was not found", last: { path: "old.mp4" } });
    expect(applyRenderJob(before, job("done", { id: "other" }))).toBeNull();
    expect(applyRenderJob(before, job("running"))).toBeNull();
  });

  it("names the stages and sizes", () => {
    expect(exportStage("2/5")).toEqual({ key: "part", part: "2/5" });
    expect(exportStage("joining")).toEqual({ key: "joining" });
    expect(exportStage("started")).toEqual({ key: "starting" });
    expect(exportStage("stems")).toEqual({ key: "stems" });
    expect(formatSize(1_234_000_000)).toBe("1.23 GB");
    expect(formatSize(52_000_000)).toBe("52.0 MB");
  });

  it("offers the master copy only where FFmpeg renders", () => {
    expect(presetsFor(true)).toContain("master");
    expect(presetsFor(false)).not.toContain("master");
    expect(presetsFor(false)).toContain("youtube_4k");
    // Audio-only presets work everywhere (ADR 0098).
    expect(presetsFor(false)).toEqual(expect.arrayContaining(["audio_voice", "audio_mix"]));
    expect(isAudioPreset("audio_voice")).toBe(true);
    expect(isAudioPreset("master")).toBe(false);
    expect(PRESET_SIZE.youtube_4k).toEqual([3840, 2160]);
  });

  it("names encoders", () => {
    expect(encoderLabel("hevc_nvenc")).toBe("NVENC HEVC");
    expect(encoderLabel("prores_ks")).toBe("ProRes 422 HQ");
    expect(encoderLabel("webcodecs:avc1.640033")).toBe("WebCodecs");
    expect(encoderLabel("webcodecs:hvc1.1.6.L153.B0")).toBe("WebCodecs HEVC");
  });
});
