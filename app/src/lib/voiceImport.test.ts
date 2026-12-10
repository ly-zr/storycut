import { describe, expect, it } from "vitest";
import type { Job, Project } from "../engine/types";
import { voiceStatus } from "./voice";
import { applyVoiceImportJob, voiceImportParams } from "./voiceImport";
import { applyJob, briefOf, scriptOf } from "./wizard";

const part = (id: string | null, text: string, path: string) => ({
  id,
  text,
  path,
  duration_us: 2_000_000,
  words: [{ text: text.split(" ")[0]!, start_us: 100_000, end_us: 400_000 }],
  match: 0.9,
});

function job(params: Record<string, unknown>, parts: unknown[], status: Job["status"] = "done"): Job {
  return { id: "j1", kind: "voice.import", status, params, result: status === "done" ? { parts } : null, error: status === "done" ? null : "boom" } as unknown as Job;
}

const base = (script: unknown): Project =>
  ({ title: "My video", language: "en", brief: { jobs: { voice_import: "j1" } }, script, assets: {}, voices: {} }) as unknown as Project;

describe("voice-over import", () => {
  it("gives each paragraph its part of the recording", () => {
    const project = base({
      chapters: [{ id: "c1", title: "One", beats: [], paragraphs: [{ id: "p1", text: "First text.", stale: false }, { id: "p2", text: "Second.", stale: false }] }],
    });
    expect(voiceImportParams(project, "/d", "media/v.mp3", "Chapter {n}").paragraphs).toEqual([
      { id: "p1", text: "First text." },
      { id: "p2", text: "Second." },
    ]);
    const next = applyJob(project, job({ path: "media/v.mp3" }, [part("p1", "First text.", "generated/voice/imported/a.wav"), part("p2", "Second.", "generated/voice/imported/b.wav")]))!;
    const [p1, p2] = scriptOf(next).chapters[0]!.paragraphs;
    expect(p1!.audio!.segments[0]!.words![0]).toEqual({ text: "First", start_us: 100_000, end_us: 400_000 });
    const asset = next.assets[p2!.audio!.segments[0]!.asset_id!] as { path: string; origin: { type: string } };
    expect(asset.path).toBe("generated/voice/imported/b.wav");
    expect(asset.origin.type).toBe("user");
    expect(briefOf(next).jobs?.voice_import).toBeUndefined();
    // Imported audio is ready whatever the voice settings are, until the text changes.
    expect(voiceStatus(p1!, "edge|other-voice")).toBe("ready");
    expect(voiceStatus({ ...p1!, text: "Changed." }, "edge|other-voice")).toBe("stale");
  });

  it("makes the script from the recognized text when there is none", () => {
    const parts = [part(null, "The fleet sailed. It was cold.", "a.wav"), part(null, "Then it rained.", "b.wav")];
    const next = applyVoiceImportJob(base({ chapters: [] }), job({ path: "media/voice.mp3", chapter_label: "Chapter {n}" }, parts))!;
    const chapters = scriptOf(next).chapters;
    expect(chapters.map((c) => c.title)).toEqual(["Chapter 1"]);
    expect(chapters[0]!.paragraphs.map((p) => [p.text, p.audio?.segments[0]?.duration_us])).toEqual([
      ["The fleet sailed. It was cold.", 2_000_000],
      ["Then it rained.", 2_000_000],
    ]);
    expect(briefOf(next).concept?.logline).toBe("The fleet sailed. It was cold.");
    expect(briefOf(next).topic?.title).toBe("My video");
  });

  it("reports a failed import and ignores other jobs", () => {
    const project = base({ chapters: [] });
    const failed = applyVoiceImportJob(project, job({}, [], "failed"))!;
    expect(briefOf(failed).errors?.voice_import).toBe("boom");
    expect(applyVoiceImportJob(project, { ...job({}, []), id: "other" })).toBeNull();
  });
});
