import { describe, expect, it } from "vitest";
import type { Job, Paragraph, Project } from "../engine/types";
import {
  alignJob,
  applyPronunciation,
  markAlignJob,
  needsTimings,
  timingProgress,
  audioDurationUs,
  markVoiceJob,
  paragraphJob,
  paragraphVoiceKey,
  respokenSegments,
  rolesIn,
  segmentJob,
  segmentOfClip,
  speakerSettings,
  spokenText,
  voiceContext,
  withRoleVoice,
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
    pronunciation: {},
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

  it("keeps Chatterbox expressiveness in the settings, the key and the job", () => {
    const base = project(paragraph("Первое. Второе."));
    const saved = { ...base, voices: { narrator: { provider: "chatterbox", voice: "c:anna.wav", speed: 1, exaggeration: 5 } } } as unknown as Project;
    const settings = voiceSettingsOf(saved);
    expect(settings).toEqual({ provider: "chatterbox", voice: "c:anna.wav", speed: 1, split: "paragraph", exaggeration: 2, cfg_weight: 0.5 });
    // Edge and Piper keys do not change, so their voiced paragraphs stay ready.
    expect(voiceKey({ provider: "edge", voice: "v", speed: 1, split: "paragraph" })).toBe("edge|v|1|paragraph");
    expect(voiceKey(settings)).toBe("chatterbox|c:anna.wav|1|paragraph|2|0.5");
    expect(voiceKey({ ...settings, exaggeration: 0.7 })).not.toBe(voiceKey(settings));
    const ctx = { directory: "/p", language: "ru" as const, settings, pronunciation: undefined, licenseUrl: null };
    const request = paragraphJob(paragraph("Первое."), ctx)!;
    expect(request.params.voice).toEqual({ provider: "chatterbox", voice: "c:anna.wav", speed: 1, exaggeration: 2, cfg_weight: 0.5 });
    expect(request.params.language).toBe("ru");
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

  it("puts a re-voiced fragment on the timeline in place of its clip (ADR 0100)", () => {
    const p = paragraph("Замок. Конец.");
    const request = paragraphJob(p, ctx)!;
    const items = request.segments.map((s, i) => ({ id: s.id, path: `generated/voice/${i}.mp3`, duration_us: 1_000_000 }));
    let current = applyJobs(markVoiceJob(project(p), "p1", "j1"), { j1: job("j1", request.params, { items }) })!;
    const [first, second] = scriptOf(current).chapters[0]!.paragraphs[0]!.audio!.segments;
    const voiceClip = (segment: typeof first, start: number) => ({
      id: `voice_${segment!.id}`, asset_id: segment!.asset_id, start_us: start, in_us: 0, out_us: 1_000_000, speed: 1, params: { paragraph_id: "p1" },
    });
    const picture = { id: "main_1", asset_id: "img", start_us: 0, in_us: 0, out_us: 2_200_000, speed: 1 };
    current = {
      ...current,
      timeline: {
        duration_us: 2_200_000,
        markers: [],
        tracks: [
          { id: "main", kind: "main_video", clips: [picture] },
          { id: "voice", kind: "voice", clips: [voiceClip(first, 0), voiceClip(second, 1_100_000)] },
        ],
      },
    } as unknown as Project;
    expect(segmentOfClip(current, `voice_${first!.id}`)?.segment.id).toBe(first!.id);
    expect(segmentOfClip(current, "main_1")).toBeNull();

    // The first fragment comes back 0.3 s longer: the next voice clip moves by the overlap.
    current = markVoiceJob(current, "p1", "j2", first!.id);
    const item = { id: first!.id, path: "generated/voice/again.mp3", duration_us: 1_300_000 };
    current = applyJobs(current, { j2: job("j2", segmentJob(scriptOf(current).chapters[0]!.paragraphs[0]!, first!, ctx).params, { items: [item] }) })!;
    const [a, b] = current.timeline.tracks[1]!.clips;
    const again = scriptOf(current).chapters[0]!.paragraphs[0]!.audio!.segments[0]!;
    expect(a).toMatchObject({ asset_id: again.asset_id, start_us: 0, out_us: 1_300_000 });
    expect(b!.start_us).toBe(1_300_000);
    // Pictures stay where they were.
    expect(current.timeline.tracks[0]!.clips[0]!.start_us).toBe(0);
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

describe("word timings", () => {
  const voiced = (): Project => {
    const p = project({
      id: "p1",
      text: "Город ждал.",
      stale: false,
      audio: {
        source_text: "Город ждал.",
        voice_key: "k",
        segments: [{ id: "s1", text: "Город ждал.", asset_id: "a1", duration_us: 1_000_000, pause_after_us: 0 }],
      },
    });
    return { ...p, assets: { a1: { id: "a1", path: "generated/voice/x.mp3" } } } as unknown as Project;
  };
  const words = [
    { text: "Город", start_us: 0, end_us: 400_000 },
    { text: "ждал.", start_us: 450_000, end_us: 900_000 },
  ];
  const alignDone = (params: Record<string, unknown>, status: Job["status"] = "done"): Job =>
    ({
      id: "j1",
      kind: "voice.align",
      status,
      params,
      result: status === "done" ? { items: [{ id: "s1", words, match: 1 }] } : null,
      error: status === "failed" ? "no recognizer" : null,
    }) as unknown as Job;

  it("submits fragments without timings and applies the result", () => {
    let p = voiced();
    const paragraph = scriptOf(p).chapters[0]!.paragraphs[0]!;
    expect(needsTimings(paragraph, "ready")).toBe(true);
    const params = alignJob(p, paragraph, "/proj")!;
    expect(params.items).toEqual([{ id: "s1", path: "generated/voice/x.mp3", text: "Город ждал.", asset_id: "a1" }]);

    p = markAlignJob(p, "p1", "j1");
    expect(pendingJobIds(p)).toContain("j1");
    p = applyJobs(p, { j1: alignDone(params) })!;
    const segment = scriptOf(p).chapters[0]!.paragraphs[0]!.audio!.segments[0]!;
    expect(segment.words).toEqual(words);
    expect(segment.words_match).toBe(1);
    expect(timingProgress(scriptOf(p).chapters[0]!.paragraphs)).toEqual({ total: 1, done: 1 });
    expect(needsTimings(scriptOf(p).chapters[0]!.paragraphs[0]!, "ready")).toBe(false);
  });

  it("drops timings of a fragment voiced again meanwhile and reports failures", () => {
    let p = voiced();
    const params = alignJob(p, scriptOf(p).chapters[0]!.paragraphs[0]!, "/proj")!;
    p = markAlignJob(p, "p1", "j1");
    const revoiced = { ...(params.items as object[])[0], asset_id: "other" };
    const stale = applyJobs(p, { j1: alignDone({ ...params, items: [revoiced] }) })!;
    expect(scriptOf(stale).chapters[0]!.paragraphs[0]!.audio!.segments[0]!.words).toBeUndefined();

    const failed = applyJobs(p, { j1: alignDone(params, "failed") })!;
    const audio = scriptOf(failed).chapters[0]!.paragraphs[0]!.audio!;
    expect([audio.align_job_id, audio.align_error]).toEqual([null, "no recognizer"]);
  });
});

describe("voices of roles and emotions (ADR 0039)", () => {
  const text = "Он сказал: [[voice:quote]]«Вперёд!»[[/voice]] И войска пошли. [[voice:Наполеон:tense]]Солдаты![[/voice]]";

  it("finds roles and cuts fragments at a change of speaker", () => {
    expect(rolesIn(text)).toEqual(["quote", "наполеон"]);
    expect(splitFragments(text, "paragraph", "ru")).toEqual([
      { text: "Он сказал:", pause_after_us: 0 },
      { text: "«Вперёд!»", pause_after_us: 0, role: "quote" },
      { text: "И войска пошли.", pause_after_us: 0 },
      { text: "Солдаты!", pause_after_us: 0, role: "наполеон", emotion: "tense" },
    ]);
    // Speakers that sound the same are read on as one fragment.
    expect(splitFragments(text, "paragraph", "ru", () => true)).toEqual([
      { text: "Он сказал: «Вперёд!» И войска пошли. Солдаты!", pause_after_us: 0 },
    ]);
    expect(splitFragments("[[voice:x:1,4]]Да.[[pause:500]][[/voice]]Нет.", "sentence", "ru")).toEqual([
      { text: "Да.", pause_after_us: 500_000, role: "x", emotion: "1.4" },
      { text: "Нет.", pause_after_us: 0 },
    ]);
  });

  it("voices roles with their own voice and keeps old audio of plain paragraphs ready", () => {
    const plain = paragraph("Просто текст.");
    const marked = { ...paragraph(text), id: "p2" };
    let current = project(plain);
    const before = paragraphVoiceKey(current, plain);
    expect(before).toBe("edge|ru-RU-DmitryNeural|1|paragraph");
    // A quote role with no voice of its own reads with the narrator's: one fragment, one key.
    expect(paragraphVoiceKey(current, paragraph("А [[voice:quote]]б.[[/voice]]"))).toBe(before);
    let request = paragraphJob(paragraph("А [[voice:quote]]б.[[/voice]]"), voiceContext(current, "/p", null))!;
    expect(request.segments.map((s) => s.text)).toEqual(["А б."]);

    current = withRoleVoice(current, "quote", { provider: "piper", voice: "ru_RU-denis-medium" });
    expect(speakerSettings(current, { role: "quote" })).toEqual({ provider: "piper", voice: "ru_RU-denis-medium", speed: 1, split: "paragraph" });
    expect(paragraphVoiceKey(current, plain)).toBe(before);
    const key = paragraphVoiceKey(current, marked);
    expect(key).toBe(`${before}||piper|ru_RU-denis-medium|1|paragraph`);

    request = paragraphJob(marked, voiceContext(current, "/p", null))!;
    expect(request.params.voice_key).toBe(key);
    const items = request.params.items as { text: string; voice?: { provider: string } }[];
    // Emotions mean nothing to Edge: the narrator's lines and Napoleon's read on together.
    expect(items.map((i) => [i.text, i.voice?.provider ?? null])).toEqual([
      ["Он сказал:", null],
      ["«Вперёд!»", "piper"],
      ["И войска пошли. Солдаты!", null],
    ]);

    // The asset of a role's fragment records the role's voice.
    const results = request.segments.map((s, i) => ({ id: s.id, path: `generated/voice/${i}.wav`, duration_us: 1 }));
    current = applyJobs(markVoiceJob(project(marked), "p2", "j1"), { j1: job("j1", request.params, { items: results }) })!;
    const models = Object.values(current.assets).map((a) => (a as { origin: { model: string } }).origin.model);
    expect(models).toEqual(["ru-RU-DmitryNeural", "ru_RU-denis-medium", "ru-RU-DmitryNeural"]);
    current = withRoleVoice(current, "quote", null);
    expect(current.voices.quote).toBeUndefined();
  });

  it("gives Chatterbox fragments the emotion of their markup", () => {
    const base = withRoleVoice(project(paragraph(text)), "наполеон", { provider: "chatterbox", voice: "p:Emily.wav" });
    expect(speakerSettings(base, { role: "наполеон", emotion: "tense" })).toMatchObject({ exaggeration: 0.8, cfg_weight: 0.4 });
    expect(speakerSettings(base, { role: "наполеон", emotion: "1.4" })).toMatchObject({ exaggeration: 1.4, cfg_weight: 0.5 });
    expect(speakerSettings(base, { role: "наполеон" })).toMatchObject({ exaggeration: 0.5, cfg_weight: 0.5 });
    const items = paragraphJob(paragraph(text), voiceContext(base, "/p", null))!.params.items as { voice?: Record<string, unknown> }[];
    expect(items.at(-1)!.voice).toEqual({ provider: "chatterbox", voice: "p:Emily.wav", speed: 1, exaggeration: 0.8, cfg_weight: 0.4 });
  });
});

describe("pronunciation and stale fragments (ADR 0040)", () => {
  const settings = { provider: "edge", voice: "ru-RU-DmitryNeural", speed: 1, split: "sentence" } as const;

  it("applies global, project and paragraph dictionaries, the narrower winning", () => {
    const base = { ...project(paragraph("x")), pronunciation: { ru: { замок: "з+амок", XIV: "четырнадцать" } } } as Project;
    const ctx = voiceContext(base, "/p", null, { XIV: "четырнадцатый", Рим: "Рим" });
    const p = { ...paragraph("Замок. XIV."), pronunciation: { замок: "зам+ок" } };
    expect(spokenText("Замок. XIV.", ctx, p)).toBe("Замо\u0301к. четырнадцать.");
    const request = paragraphJob(p, { ...ctx, settings })!;
    expect(request.segments.map((s) => s.spoken)).toEqual(["Замо\u0301к.", "четырнадцать."]);
    expect((request.params.items as { text: string }[]).map((i) => i.text)).toEqual(["Замо\u0301к.", "четырнадцать."]);
  });

  it("marks only fragments whose reading changed as stale", () => {
    const p = paragraph("Замок. Конец.");
    let ctx = { directory: "/p", language: "ru" as const, settings, pronunciation: {}, licenseUrl: null };
    const request = paragraphJob(p, ctx)!;
    let current = markVoiceJob(project(p), "p1", "j1");
    const items = request.segments.map((s, i) => ({ id: s.id, path: `generated/voice/${i}.mp3`, duration_us: 1_000_000 }));
    current = applyJobs(current, { j1: job("j1", request.params, { items }) })!;
    const voiced = scriptOf(current).chapters[0]!.paragraphs[0]!;
    const spoken = (c: typeof ctx) => (s: { text: string }) => spokenText(s.text, c, voiced);
    expect(voiceStatus(voiced, voiceKey(settings), spoken(ctx))).toBe("ready");

    ctx = { ...ctx, pronunciation: { замок: "з+амок" } };
    expect(voiceStatus(voiced, voiceKey(settings), spoken(ctx))).toBe("stale");
    expect(respokenSegments(voiced, ctx).map((s) => s.text)).toEqual(["Замок."]);

    // Re-voicing that fragment records its new reading, and the paragraph is ready again.
    const segment = respokenSegments(voiced, ctx)[0]!;
    const single = segmentJob(voiced, segment, ctx);
    current = markVoiceJob(current, "p1", "j2", segment.id);
    current = applyJobs(current, { j2: job("j2", single.params, { items: [{ id: segment.id, path: "generated/voice/n.mp3", duration_us: 900_000 }] }) })!;
    const again = scriptOf(current).chapters[0]!.paragraphs[0]!;
    expect(again.audio!.segments[0]!.spoken).toBe("За\u0301мок.");
    expect(voiceStatus(again, voiceKey(settings), (s) => spokenText(s.text, ctx, again))).toBe("ready");
  });

  it("does not check fragments voiced before readings were recorded", () => {
    const voiced: Paragraph = {
      ...paragraph("Замок."),
      audio: { source_text: "Замок.", voice_key: voiceKey(settings), segments: [{ id: "s", text: "Замок.", asset_id: "a", duration_us: 1, pause_after_us: 0 }] },
    };
    expect(voiceStatus(voiced, voiceKey(settings), () => "другое")).toBe("ready");
  });
});
