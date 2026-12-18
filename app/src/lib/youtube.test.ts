import { describe, expect, it } from "vitest";
import type { Clip, Job, Marker, Project, Track } from "../engine/types";
import { applyJob, pendingJobIds } from "./wizard";
import {
  buildDescription,
  creditLine,
  fitTags,
  packageFiles,
  parseTags,
  projectCredits,
  timecode,
  withYoutube,
  youtubeChapters,
  youtubeOf,
  youtubeParams,
} from "./youtube";

const S = 1_000_000;
const marker = (at_s: number, label: string): Marker => ({ id: label, at_us: at_s * S, label, kind: "chapter" });
const clip = (id: string, asset_id: string, start_s: number): Clip => ({ id, asset_id, start_us: start_s * S }) as Clip;
const track = (kind: Track["kind"], clips: Clip[]): Track => ({ id: kind, kind, clips }) as Track;

const project = (extra: Partial<Project> = {}): Project =>
  ({
    id: "p",
    title: "Последний день",
    language: "ru",
    publish: {},
    brief: { topic: { title: "Падение Константинополя" }, narration: { genre: "documentary" } },
    script: {
      chapters: [
        { id: "c1", title: "Цепь", paragraphs: [{ id: "p1", text: "Весной  1453 года\nгород ждал." }] },
        { id: "c2", title: "Штурм", paragraphs: [{ id: "p2", text: "Штурм начался." }] },
        { id: "c3", title: "Пустая", paragraphs: [] },
      ],
    },
    facts: [
      {
        id: "f2",
        chapter_id: "c2",
        status: "confirmed",
        sources: [{ kind: "wikipedia", title: "Штурм", url: "https://ru.wikipedia.org/wiki/%D0%A8" }],
      },
      {
        id: "f1",
        chapter_id: "c1",
        status: "confirmed",
        sources: [{ kind: "wikipedia", title: "Цепь", url: "https://ru.wikipedia.org/wiki/Chain" }],
      },
    ],
    scenes: [],
    assets: {
      a1: { origin: { type: "archive", attribution: '"Map", CC BY-SA 4.0, Wikimedia' } },
      a2: { origin: { type: "stock", author: "Ann", license: "CC-BY-4.0", url: "https://x/2" } },
      a3: { origin: { type: "user", attribution: "mine" } },
      m1: { origin: { type: "archive", attribution: "Music by Kevin MacLeod, CC BY 4.0" } },
      s1: { origin: { type: "archive", license: "CC0" } },
      v1: { origin: { type: "generated", provider: "edge" } },
    },
    timeline: {
      duration_us: 600 * S,
      markers: [marker(4, "Цепь"), marker(200, "Штурм"), marker(205, "Миг"), marker(400, "Конец")],
      tracks: [
        track("main_video", [clip("x2", "a2", 50), clip("x1", "a1", 0), clip("x3", "a3", 90), clip("x4", "a1", 100)]),
        track("music", [clip("y1", "m1", 0)]),
        track("sfx", [clip("z1", "s1", 10)]),
        track("voice", [clip("v", "v1", 0)]),
      ],
    },
    ...extra,
  }) as unknown as Project;

describe("YouTube chapters", () => {
  it("start at 0:00 and join chapters shorter than 10 s", () => {
    const list = youtubeChapters(project().timeline);
    expect(list.chapters).toEqual([
      { at_us: 0, label: "Цепь" },
      { at_us: 200 * S, label: "Штурм" },
      { at_us: 400 * S, label: "Конец" },
    ]);
    expect(list).toMatchObject({ problem: null, dropped: 1 });
  });

  it("drop a last chapter too close to the end and report too few", () => {
    const timeline = { ...project().timeline, markers: [marker(0, "A"), marker(100, "B"), marker(595, "C")] };
    expect(youtubeChapters(timeline)).toMatchObject({ problem: "few", chapters: [{ label: "A" }, { label: "B" }] });
    expect(youtubeChapters({ ...timeline, markers: [] }).problem).toBe("none");
  });

  it("write timecodes with hours only for long videos", () => {
    expect(timecode(65 * S + 400_000, false)).toBe("01:05");
    expect(timecode(3725 * S, true)).toBe("1:02:05");
    expect(timecode(0, true)).toBe("0:00:00");
  });
});

describe("credits", () => {
  it("use the prepared line, or author, license and link; free and own files need none", () => {
    expect(creditLine({ type: "stock", attribution: " Photo by A " })).toBe("Photo by A");
    expect(creditLine({ type: "stock", author: "Ann", license: "CC-BY-4.0", url: "u" })).toBe("Ann, CC-BY-4.0, u");
    expect(creditLine({ type: "archive", license: "CC0", author: "X" })).toBe("");
    expect(creditLine({ type: "user", attribution: "mine" })).toBe("");
    expect(creditLine({ type: "generated", license: "Generated" })).toBe("");
  });

  it("list assets on the timeline by kind, in order, each once", () => {
    expect(projectCredits(project())).toEqual({
      pictures: ['"Map", CC BY-SA 4.0, Wikimedia', "Ann, CC-BY-4.0, https://x/2"],
      music: ["Music by Kevin MacLeod, CC BY 4.0"],
      sounds: [],
    });
  });
});

describe("description", () => {
  it("joins the words, chapters, sources in script order and credits", () => {
    const p = withYoutube(project(), () => ({ description: "Про <b>осаду</b>." }));
    expect(buildDescription(p).text).toBe(
      [
        "Про bосаду/b.",
        "Главы:\n00:00 Цепь\n03:20 Штурм\n06:40 Конец",
        "Источники:\nЦепь — https://ru.wikipedia.org/wiki/Chain\nШтурм — https://ru.wikipedia.org/wiki/Ш",
        'Изображения и видео:\n"Map", CC BY-SA 4.0, Wikimedia\nAnn, CC-BY-4.0, https://x/2',
        "Музыка:\nMusic by Kevin MacLeod, CC BY 4.0",
      ].join("\n\n"),
    );
  });

  it("leaves sources out to fit 5000 characters", () => {
    // 10 characters too many with every source ("\n\n" joins the words to the rest).
    const full = buildDescription(project(), "").text.length;
    const description = buildDescription(project(), "x".repeat(5000 - full - 2 + 10));
    expect(description.trimmedSources).toBe(1);
    expect(description.text).toContain("Цепь — https://ru.wikipedia.org/wiki/Chain\n…");
    expect(description.text.length).toBeLessThanOrEqual(5000);
    expect(description.tooLong).toBe(false);
    expect(buildDescription(project(), "x".repeat(5000)).tooLong).toBe(true);
  });
});

describe("tags", () => {
  it("are parsed from a line and cut to 500 characters", () => {
    expect(parseTags(" #византия, Мехмед  II ,, византия, <b>")).toEqual(["византия", "Мехмед II", "b"]);
    const many = Array.from({ length: 60 }, (_, i) => `tag number ${i}`);
    const fit = fitTags(many);
    expect(fit.used).toBeLessThanOrEqual(500);
    expect(fit.kept.length + fit.dropped.length).toBe(60);
    expect(fitTags(["a b", "c"]).used).toBe(5 + 1 + 1);
  });
});

describe("package job and files", () => {
  const job = (extra: Partial<Job>): Job =>
    ({ id: "y1", kind: "publish.youtube", status: "done", params: {}, result: null, error: null, progress: 1, message: "", ...extra }) as Job;

  it("sends chapters with text", () => {
    expect(youtubeParams(project())).toMatchObject({
      language: "ru",
      title: "Последний день",
      genre: "documentary",
      duration_us: 600 * S,
      chapters: [
        { title: "Цепь", text: "Весной 1453 года город ждал." },
        { title: "Штурм", text: "Штурм начался." },
      ],
    });
    expect(youtubeParams(project({ script: { chapters: [] } }))).toBeNull();
  });

  it("records the answer and keeps an edited title", () => {
    const running = withYoutube(project(), () => ({ job_id: "y1" }));
    expect(pendingJobIds(running)).toContain("y1");
    const result = { titles: ["A", "B", "C"], description: "D", tags: ["t"], thumbnail_texts: ["T"] };
    const done = applyJob(running, job({ result }))!;
    expect(youtubeOf(done)).toMatchObject({ job_id: null, title: "A", titles: ["A", "B", "C"], description: "D" });

    const edited = withYoutube(done, (s) => ({ ...s, title: "Мой заголовок", job_id: "y1" }));
    expect(youtubeOf(applyJob(edited, job({ result: { ...result, titles: ["E", "F", "G"] } }))!).title).toBe("Мой заголовок");
    expect(youtubeOf(applyJob(edited, job({ status: "failed", error: "LLM" }))!)).toMatchObject({ job_id: null, error: "LLM", title: "Мой заголовок" });
  });

  it("makes the text files", () => {
    const p = withYoutube(project(), () => ({ title: "A", titles: ["A", "B"], tags: ["x", "y z"], thumbnail_texts: ["T"] }));
    expect(packageFiles(p).map((f) => [f.name, f.text])).toEqual([
      ["description.txt", buildDescription(p).text + "\n"],
      ["title_options.txt", "A\nB\n"],
      ["tags.txt", "x, y z\n"],
      ["thumbnail_texts.txt", "T\n"],
    ]);
  });
});
