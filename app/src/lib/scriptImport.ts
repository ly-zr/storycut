// Importing a ready script (ADR 0073): text written outside StoryCut (.txt, .md, .docx or pasted)
// becomes the project's chapters and paragraphs. Chapters come from the headings; a text without
// headings is split at paragraph boundaries into chapters of about CHAPTER_WORDS words.
// Runs in the interface only, so the desktop and the web version behave the same.

import type { Concept, Project, ScriptChapter, Topic } from "../engine/types";
import { briefOf, countWords, newId, paragraphsFrom, withBrief, withScript } from "./wizard";

/** Words per chapter when the text has no headings (~5 minutes of narration). */
export const CHAPTER_WORDS = 700;
export const MAX_IMPORT_CHARS = 2_000_000;

export interface ImportedChapter {
  title: string;
  paragraphs: string[];
}

export interface ImportedScript {
  /** The text's own title (a lone top heading), or "". */
  title: string;
  chapters: ImportedChapter[];
  /** The chapters were found by headings (else split by length). */
  byHeadings: boolean;
}

const CHAPTER_WORD = /^(глава|часть|chapter|part|cap[ií]tulo|parte|kapitel|teil)\s+([0-9]+|[ivxlc]+|[a-zа-яё]+)\b\s*[.:—–-]?\s*/i;

/** A heading line → its level (1 = top) and text, or null. */
export function headingOf(line: string): { level: number; text: string } | null {
  const trimmed = line.trim();
  const markdown = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
  if (markdown) return { level: markdown[1]!.length, text: clean(markdown[2]!) };
  if (trimmed.length <= 80 && CHAPTER_WORD.test(trimmed) && !/[.!?…]$/.test(trimmed.replace(CHAPTER_WORD, "x"))) {
    return { level: 2, text: clean(trimmed) };
  }
  return null;
}

/** Markdown emphasis and stray markers removed. */
function clean(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|\s)[*_](\S.*?\S|\S)[*_](?=\s|$|[.,;:!?])/g, "$1$2")
    .replace(/^>\s?/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Paragraphs of a block of text: blank lines separate them; a text without blank lines has one per line. */
function paragraphsOf(lines: string[]): string[] {
  const hasBlank = lines.some((l) => !l.trim());
  const out: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const text = clean(current.join(" "));
    if (text && !/^([-*_=]\s*){3,}$/.test(text)) out.push(text);
    current = [];
  };
  for (const line of lines) {
    if (!line.trim()) flush();
    else {
      current.push(line.trim());
      if (!hasBlank) flush();
    }
  }
  flush();
  return out;
}

/** Splits paragraphs into chapters of about `target` words, never inside a paragraph. */
export function splitByLength(paragraphs: string[], target = CHAPTER_WORDS): string[][] {
  const total = paragraphs.reduce((s, p) => s + countWords(p), 0);
  const count = Math.max(1, Math.round(total / target));
  const size = total / count;
  const chapters: string[][] = [[]];
  let done = 0;
  for (const paragraph of paragraphs) {
    const words = countWords(paragraph);
    const current = chapters.at(-1)!;
    // Start a new chapter when this paragraph's middle crosses the next boundary.
    if (current.length && chapters.length < count && done + words / 2 > size * chapters.length) chapters.push([]);
    chapters.at(-1)!.push(paragraph);
    done += words;
  }
  return chapters.filter((c) => c.length);
}

/** Text → chapters. `chapterTitle(n)` names chapters of a text without headings; `chapterTitle(0)`, an untitled opening. */
export function parseScript(text: string, chapterTitle: (n: number) => string): ImportedScript {
  const lines = text.replace(/\r\n?/g, "\n").replace(/^﻿/, "").split("\n");
  const headings = lines.map(headingOf);
  const levels = headings.filter((h): h is { level: number; text: string } => !!h).map((h) => h.level);
  let title = "";
  let chapterLevel = levels.length ? Math.min(...levels) : 0;
  // A single top heading is the title; the next level makes the chapters.
  if (levels.filter((l) => l === chapterLevel).length === 1 && levels.some((l) => l > chapterLevel)) {
    const at = headings.findIndex((h) => h?.level === chapterLevel);
    const before = paragraphsOf(lines.slice(0, at));
    if (!before.length) {
      title = headings[at]!.text;
      headings[at] = null;
      lines[at] = "";
      chapterLevel = Math.min(...levels.filter((l) => l > chapterLevel));
    }
  }
  const chapters: ImportedChapter[] = [];
  let block: string[] = [];
  let heading: string | null = null;
  const flush = () => {
    const paragraphs = paragraphsOf(block);
    if (heading !== null || paragraphs.length) {
      if (heading === null && !chapters.length && paragraphs.length) heading = ""; // a text before the first heading
      chapters.push({ title: heading ?? "", paragraphs });
    }
    block = [];
  };
  for (const [i, line] of lines.entries()) {
    const h = headings[i];
    if (h && h.level <= chapterLevel) {
      flush();
      heading = h.text;
    } else if (h) {
      block.push("", h.text, ""); // a lower heading stays as a paragraph of its own
    } else block.push(line);
  }
  flush();
  const withText = chapters.filter((c) => c.paragraphs.length);
  if (withText.length >= 2 || (withText.length === 1 && withText[0]!.title)) {
    // An untitled opening chapter is the introduction.
    const named = withText.map((c) => ({ ...c, title: c.title || chapterTitle(0) }));
    return { title, chapters: named, byHeadings: true };
  }
  const all = withText.flatMap((c) => c.paragraphs);
  const parts = splitByLength(all);
  return { title, chapters: parts.map((paragraphs, i) => ({ title: chapterTitle(i + 1), paragraphs })), byHeadings: false };
}

/** The first sentence of the text, for the logline. */
function firstSentence(text: string): string {
  const match = /^(.{20,300}?[.!?…])(\s|$)/.exec(text);
  return (match ? match[1]! : text.slice(0, 200)).trim();
}

/**
 * The project with the imported script: its chapters replace the script, and when the earlier
 * steps were skipped, a topic and a concept are made from the text so the next steps work.
 */
export function applyImportedScript(project: Project, imported: ImportedScript, fallbackTitle: string): Project {
  const brief = briefOf(project);
  const title = imported.title || brief.concept?.title || brief.topic?.title || fallbackTitle;
  const first = imported.chapters[0]?.paragraphs[0] ?? "";
  const chapters: ScriptChapter[] = imported.chapters.map((c) => ({
    id: newId(),
    title: c.title,
    beats: [],
    paragraphs: paragraphsFrom(c.paragraphs),
    job_id: null,
    error: null,
  }));
  const concept: Concept = {
    title,
    logline: brief.concept?.logline || firstSentence(first),
    angle: brief.concept?.angle ?? "",
    chapters: chapters.map((c) => ({ title: c.title, beats: [] })),
  };
  const topic: Topic = brief.topic ?? { title, summary: firstSentence(first), hook: "", visual_richness: 3 };
  const withConcept = withBrief(project, (b) => ({ ...b, topic, concept }));
  return withScript(withConcept, () => ({ chapters }));
}

// -- .docx --------------------------------------------------------------------------------
// A .docx is a zip: word/document.xml holds the paragraphs. A small zip reader is enough
// (stored or deflated entries, as Word writes them).

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One file of a zip archive, or null. */
export async function zipEntry(zip: Uint8Array, name: string): Promise<Uint8Array | null> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip file");
  const entries = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  for (let n = 0; n < entries; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("broken zip directory");
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const entryName = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
    if (entryName === name) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const body = zip.subarray(start, start + compressed);
      if (method === 0) return body;
      if (method === 8) return inflateRaw(body);
      throw new Error(`zip method ${method} is not supported`);
    }
    at += 46 + nameLength + extra + comment;
  }
  return null;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (all, code: string) => {
    if (code[0] === "#") return String.fromCodePoint(code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    return XML_ENTITIES[code] ?? all;
  });
}

/** styles.xml → style id → its built-in name ("heading 1", "Title"), which Word keeps in English. */
export function docxStyleNames(xml: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const [, body] of xml.matchAll(/<w:style\b([\s\S]*?)<\/w:style>/g)) {
    const id = /w:styleId="([^"]+)"/.exec(body ?? "")?.[1];
    const name = /<w:name w:val="([^"]+)"/.exec(body ?? "")?.[1];
    if (id && name) names.set(id, name.toLowerCase());
  }
  return names;
}

/** word/document.xml → text; heading styles become Markdown headings (Title → #, Heading n → #…). */
export function docxXmlToText(xml: string, styles: Map<string, string> = new Map()): string {
  const out: string[] = [];
  for (const [, paragraph = ""] of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const id = /<w:pStyle w:val="([^"]+)"/.exec(paragraph)?.[1] ?? "";
    const name = styles.get(id) ?? id.toLowerCase();
    const level = /^heading\s*([1-6])$/.exec(name)?.[1];
    const body = paragraph.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/g, "").replace(/<w:(?:tab|br|cr)\b[^>]*\/>/g, "<w:t> </w:t>");
    const text = unescapeXml([...body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1]).join(""))
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    out.push(name === "title" ? `# ${text}` : level ? `${"#".repeat(Number(level) + 1)} ${text}` : text, "");
  }
  return out.join("\n");
}

/** The text of a chosen file: .txt and .md as they are, .docx from its paragraphs. */
export async function readScriptFile(file: Blob & { name: string }): Promise<string> {
  if (/\.docx$/i.test(file.name)) {
    const zip = new Uint8Array(await file.arrayBuffer());
    const xml = await zipEntry(zip, "word/document.xml");
    if (!xml) throw new Error("word/document.xml not found");
    const styles = await zipEntry(zip, "word/styles.xml");
    const decoder = new TextDecoder();
    return docxXmlToText(decoder.decode(xml), docxStyleNames(styles ? decoder.decode(styles) : ""));
  }
  if (!/\.(txt|md|markdown|text)$/i.test(file.name)) throw new Error("unsupported file: use .txt, .md or .docx");
  return new TextDecoder().decode(await file.arrayBuffer());
}
