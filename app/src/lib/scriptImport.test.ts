import { describe, expect, it } from "vitest";
import type { Project } from "../engine/types";
import { applyImportedScript, docxStyleNames, docxXmlToText, headingOf, parseScript, readScriptFile, splitByLength, zipEntry } from "./scriptImport";
import { briefOf, scriptOf } from "./wizard";

const title = (n: number) => `Chapter ${n}`;
const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ") + ".";

/** A zip with the given files (stored, or deflated when `deflate`). */
async function zip(files: Record<string, string>, deflate = false): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text);
    const body = deflate
      ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer())
      : raw;
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, deflate ? 8 : 0, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(10, deflate ? 8 : 0, true);
    dv.setUint32(20, body.length, true);
    dv.setUint32(24, raw.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    parts.push(local, body);
    central.push(dir);
    offset += local.length + body.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe("script import", () => {
  it("finds headings", () => {
    expect(headingOf("## The **Siege**")).toEqual({ level: 2, text: "The Siege" });
    expect(headingOf("Глава 3. Осада")).toEqual({ level: 2, text: "Глава 3. Осада" });
    expect(headingOf("Chapter IV: The End")).toEqual({ level: 2, text: "Chapter IV: The End" });
    expect(headingOf("Part of the army stayed behind.")).toBeNull();
    expect(headingOf("Just a line")).toBeNull();
  });

  it("splits by Markdown headings and takes a lone top heading as the title", () => {
    const text = "# The Great War\n\n## Intro\n\nFirst *paragraph*\ncontinues.\n\nSecond.\n\n## Battle\n\n### Morning\n\nThird.\n";
    const script = parseScript(text, title);
    expect(script.title).toBe("The Great War");
    expect(script.byHeadings).toBe(true);
    expect(script.chapters).toEqual([
      { title: "Intro", paragraphs: ["First paragraph continues.", "Second."] },
      { title: "Battle", paragraphs: ["Morning", "Third."] },
    ]);
  });

  it("keeps an opening without a heading and reads 'Глава N' lines", () => {
    const text = "Вступление без заголовка.\r\n\r\nГлава 1. Начало\r\nТекст один.\r\nТекст два.\r\nГлава 2. Конец\r\nТекст три.";
    const script = parseScript(text, (n) => (n ? `Глава ${n}` : "Вступление"));
    expect(script.chapters.map((c) => c.title)).toEqual(["Вступление", "Глава 1. Начало", "Глава 2. Конец"]);
    expect(script.chapters[1]!.paragraphs).toEqual(["Текст один.", "Текст два."]);
  });

  it("splits a text without headings by length at paragraph boundaries", () => {
    const paragraphs = Array.from({ length: 20 }, () => words(100));
    const parts = splitByLength(paragraphs, 700);
    expect(parts).toHaveLength(3);
    expect(parts.flat()).toHaveLength(20);
    const script = parseScript(paragraphs.join("\n\n"), title);
    expect(script.byHeadings).toBe(false);
    expect(script.chapters.map((c) => c.title)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
    expect(parseScript("Short text.", title).chapters).toEqual([{ title: "Chapter 1", paragraphs: ["Short text."] }]);
  });

  it("fills the topic, the concept and the chapters of a new project", () => {
    const project = { brief: {}, script: {} } as unknown as Project;
    const next = applyImportedScript(project, parseScript("## A\n\nThe fleet sailed at dawn. It was cold.\n\n## B\n\nEnd.", title), "My video");
    const brief = briefOf(next);
    expect(brief.topic?.title).toBe("My video");
    expect(brief.concept?.logline).toBe("The fleet sailed at dawn.");
    expect(brief.concept?.chapters.map((c) => c.title)).toEqual(["A", "B"]);
    const chapters = scriptOf(next).chapters;
    expect(chapters.map((c) => c.paragraphs.map((p) => p.text))).toEqual([["The fleet sailed at dawn. It was cold."], ["End."]]);
    expect(chapters[0]!.id).not.toBe(chapters[1]!.id);
  });

  it("reads .docx files with their heading styles", async () => {
    const styles = '<w:styles><w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="a3"><w:name w:val="Title"/></w:style></w:styles>';
    const doc =
      '<w:document><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="a3"/></w:pPr><w:r><w:t>Война</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>Начало</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t xml:space="preserve">Текст </w:t></w:r><w:r><w:t>&amp; ещё</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>Конец</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Финал.</w:t></w:r></w:p>' +
      "</w:body></w:document>";
    expect(docxXmlToText(doc, docxStyleNames(styles))).toBe("# Война\n\n## Начало\n\nТекст & ещё\n\n## Конец\n\nФинал.\n");
    for (const deflate of [false, true]) {
      const bytes = await zip({ "word/styles.xml": styles, "word/document.xml": doc }, deflate);
      expect(new TextDecoder().decode((await zipEntry(bytes, "word/document.xml"))!)).toBe(doc);
      const file = Object.assign(new Blob([bytes as BlobPart]), { name: "script.docx" });
      const script = parseScript(await readScriptFile(file), title);
      expect(script.title).toBe("Война");
      expect(script.chapters.map((c) => c.title)).toEqual(["Начало", "Конец"]);
    }
    await expect(readScriptFile(Object.assign(new Blob(["x"]), { name: "a.pdf" }))).rejects.toThrow();
  });
});
