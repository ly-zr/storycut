import { describe, expect, it } from "vitest";
import type { Job, Paragraph, Project } from "../engine/types";
import {
  applyPronunciation,
  audioDurationUs,
  markVoiceJob,
  paragraphJob,
  segmentJob,
  splitFragments,
  stripMarkup,
  voiceKey,
  voiceSettingsOf,
  voiceStatus,
} from "./voice";
import { applyJobs, pendingJobIds, scriptOf } from "./wizard";

const paragraph = (text: string): Paragraph => ({ id: "p1", text, stale: false });

const project = (p: Paragraph): Project =>
  ({
    language: "ru",
    voices: {},
    assets: {},
    brief: {},
    script: { chapters: [{ id: "c1", title: "C", beats: [], paragraphs: [p] }] },
  }) as unknown as Project;

const job = (id: string, params: Record<string, unknown>, result: Record<string, unknown> | null, status: Job["status"] = "done"): Job =>
  ({ id, kind: "voice.synthesize", status, params, result, error: status === "failed" ? "boom" : null }) as unknown as Job;

describe("text preparation", () => {
  it("strips markup that is not spoken", () => {
    expect(stripMarkup("A [[visual: a map]] said [[voice:quote]]“Go!”[[/voice]] now.")).toBe("A said “Go!” now.");
  });

  it("applies the pronunciation dictionary to whole words, longest first", () => {
    const dict = { "Людовик XIV": "Людовик Четырнадцатый", XIV: "четырнадцать", ром: "rom" };
    expect(applyPronunciation("Людовик XIV и XIV век. Паром.", dict)).toBe("Людовик Четырнадцатый и четырнадцать век. Паром.");
  });

  it("splits by sentences and pauses", () => {
    const text = "Первое предложение. Второе! [[pause:800]] Третье?";
    expect(splitFragments(text, "sentence", "ru")).toEqual([
      { text: "Первое предложение.", pause_after_us: 0 },
      { text: "Второе!", pause_after_us: 800_000 },
      { text: "Третье?", pause_after_us: 0 },
    ]);
    expect(splitFragments(text, "paragraph", "ru")).toEqual([
      { text: "Первое предложение. Второе!", pause_after_us: 800_000 },
      { text: "Третье?", pause_after_us: 0 },
    ]);
  });

  it("keeps paragraph fragments under the size limit", () => {
    const sentence = `Слово ${"слово ".repeat(29).trim()}.`; // ~180 chars
    const fragments = splitFragments(`${sentence} ${sentence} ${sentence}`, "paragraph", "ru");
    expect(fragments.map((f) => f.text.length)).toEqual([sentence.length * 2 + 1, sentence.length]);
  });

  it("falls back to defaults for the project language", () => {
    expect(voiceSettingsOf(project(paragraph("x")))).toEqual({ provider: "edge", voice: "ru-RU-DmitryNeural", speed: 1, split: "paragraph" });
  });
});

describe("voice jobs", () => {
  const settings = { provider: "edge", voice: "ru-RU-DmitryNeural", speed: 1, split: "sentence" } as const;
  const ctx = { directory: "/p", language: "ru" as const, settings, pronunciation: { XIV: "четырнадцать" }, licenseUrl: null };

  it("voices a paragraph and records assets", () => {
    const p = paragraph("Век XIV. Конец.");
    const request = paragraphJob(p, ctx)!;
    expect(request.params.items).toEqual([
      { id: request.segments[0]!.id, text: "Век четырнадцать." },
      { id: request.segments[1]!.id, text: "Конец." },
    ]);
    let current = markVoiceJob(project(p), "p1", "j1");
    expect(pendingJobIds(current)).toEqual(["j1"]);
    expect(voiceStatus(scriptOf(current).chapters[0]!.paragraphs[0]!, voiceKey(settings))).toBe("working");

    const items = request.segments.map((s, i) => ({ id: s.id, path: `generated/voice/${i}.mp3`, duration_us: 1_000_000 }));
    current = applyJobs(current, { j1: job("j1", request.params, { items }) })!;
    const voiced = scriptOf(current).chapters[0]!.paragraphs[0]!;
    expect(voiceStatus(voiced, voiceKey(settings))).toBe("ready");
    expect(audioDurationUs(voiced.audio)).toBe(2_000_000);
    expect(Object.values(current.assets).map((a) => (a as { path: string }).path)).toEqual(items.map((i) => i.path));
    expect(pendingJobIds(current)).toEqual([]);

    // Editing the text or changing the voice makes the audio stale.
    expect(voiceStatus({ ...voiced, text: "Другое." }, voiceKey(settings))).toBe("stale");
    expect(voiceStatus(voiced, voiceKey({ ...settings, speed: 1.1 }))).toBe("stale");

    // Regenerating one fragment replaces only its asset.
    const segment = voiced.audio!.segments[1]!;
    const single = segmentJob(voiced, segment, ctx);
    current = markVoiceJob(current, "p1", "j2", segment.id);
    const item = { id: segment.id, path: "generated/voice/new.mp3", duration_us: 1_500_000 };
    current = applyJobs(current, { j2: job("j2", single.params, { items: [item] }) })!;
    const regenerated = scriptOf(current).chapters[0]!.paragraphs[0]!;
    expect(regenerated.audio!.segments[0]!.asset_id).toBe(voiced.audio!.segments[0]!.asset_id);
    expect(regenerated.audio!.segments[1]!.duration_us).toBe(1_500_000);
    expect(Object.keys(current.assets)).toHaveLength(3);
  });

  it("keeps the old audio when a job fails or is lost", () => {
    const p = paragraph("Текст.");
    let current = markVoiceJob(project(p), "p1", "j1");
    current = applyJobs(current, { j1: job("j1", {}, null, "failed") })!;
    expect(scriptOf(current).chapters[0]!.paragraphs[0]!.audio).toMatchObject({ job_id: null, error: "boom" });
    current = markVoiceJob(current, "p1", "lost");
    current = applyJobs(current, {})!;
    expect(scriptOf(current).chapters[0]!.paragraphs[0]!.audio!.error).toMatch(/lost/);
  });
});
