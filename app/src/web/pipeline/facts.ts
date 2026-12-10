// Step 4 of the web engine: fact checking of the script against Wikipedia and Wikidata
// (facts.check, ADR 0056). Mirrors engine/storycut_engine/pipeline/facts.py: same params,
// prompts, evidence texts and result; engine/tests/fixtures/prompt_cases.json keeps them
// identical. Both APIs answer browsers (origin=*), without a key.

import type { JobContext, JobHandler } from "../jobQueue";
import { CancelledError } from "../jobQueue";
import { render } from "../prompts";
import { generateStructured, type LlmChain } from "../providers/llm";
import { API_USER_AGENT } from "../providers/media";
import { languageName, messages, toTopic, topicBlock } from "./writing";

type Fetch = typeof fetch;
type Obj = Record<string, unknown>;

export const MAX_CLAIMS = 12;
const MAX_PARAGRAPHS = 60;
const MAX_PARAGRAPH_CHARS = 6000;
const MAX_QUOTE = 160;
const MAX_CLAIM = 300;
const MAX_FOUND = 400;
export const PASSAGE_WORDS_CHARS = 700;
const EVIDENCE_CHARS = 2500;
const WIKIDATA_VALUES = 3;
const STATUSES = ["confirmed", "not_found", "contradicts"] as const;
export type FactStatus = (typeof STATUSES)[number];

const WIKIDATA_PROPERTIES: [string, string][] = [
  ["P569", "date of birth"],
  ["P570", "date of death"],
  ["P571", "inception"],
  ["P576", "dissolved or abolished"],
  ["P580", "start time"],
  ["P582", "end time"],
  ["P585", "point in time"],
  ["P577", "publication date"],
  ["P1619", "date of official opening"],
  ["P606", "first flight"],
  ["P729", "service entry"],
  ["P730", "service retirement"],
  ["P1082", "population"],
  ["P2046", "area"],
  ["P2043", "length"],
  ["P2044", "elevation above sea level"],
  ["P2048", "height"],
  ["P1120", "number of deaths"],
  ["P1339", "number of injured"],
  ["P1590", "number of casualties"],
  ["P1098", "number of speakers"],
];
const UNITS: Record<string, string> = {
  Q712226: "km²",
  Q11573: "m",
  Q828224: "km",
  Q25343: "m²",
  Q35852: "ha",
};
// Python's [^\W_]+ and \d (Unicode letters and numbers).
const WORD = /[\p{L}\p{N}]+/gu;
const DIGIT = /\p{Nd}/u;
const TIME = /^([+-])0*(\d+)-(\d\d)-(\d\d)T/;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
/** Python's " ".join(str(value).split()). */
export const clean = (v: unknown): string => str(v).split(/\s+/).filter(Boolean).join(" ");
const chars = (s: string): string[] => Array.from(s);
const cut = (s: string, n: number): string => chars(s).slice(0, n).join("");

function num(value: unknown): number {
  if (typeof value === "number") return Number.isInteger(value) ? value : 0;
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value)) return Number(value.trim());
  return 0;
}

// -- params ---------------------------------------------------------------------------------
interface ParagraphText {
  id: string;
  text: string;
}

interface CheckParams {
  language: string;
  topic: ReturnType<typeof toTopic>;
  title: string;
  chapterTitle: string;
  paragraphs: ParagraphText[];
}

function checkParams(params: Obj): CheckParams {
  const paragraphs = params.paragraphs;
  if (!Array.isArray(paragraphs) || paragraphs.length < 1 || paragraphs.length > MAX_PARAGRAPHS) {
    throw new Error(`paragraphs: 1–${MAX_PARAGRAPHS} paragraphs expected`);
  }
  return {
    language: str(params.language || "en"),
    topic: toTopic(isObj(params.topic) ? params.topic : { title: "(untitled)" }),
    title: str(params.title),
    chapterTitle: str(params.chapter_title),
    paragraphs: paragraphs.map((v) => {
      const p = isObj(v) ? v : {};
      const id = str(p.id);
      const text = str(p.text);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("paragraph id: invalid");
      if (!text || chars(text).length > MAX_PARAGRAPH_CHARS) throw new Error(`paragraph text: 1–${MAX_PARAGRAPH_CHARS} characters`);
      return { id, text };
    }),
  };
}

// -- text helpers (same results as facts.py) ------------------------------------------------
/** Numbers whole, words by their first 6 letters (inflected forms still match). */
export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of text.toLowerCase().match(WORD) ?? []) {
    if (DIGIT.test(word)) out.add(word);
    else if (chars(word).length >= 3) out.add(cut(word, 6));
  }
  return out;
}

/** Paragraphs of an article without section headings, long ones cut at word ends. */
export function passages(extract: string): string[] {
  const out: string[] = [];
  for (const raw of extract.split("\n")) {
    const line = clean(raw);
    if (!line || line.startsWith("=")) continue;
    let part = "";
    for (const word of line.split(" ")) {
      if (part && chars(part).length + 1 + chars(word).length > PASSAGE_WORDS_CHARS) {
        out.push(part);
        part = word;
      } else {
        part = part ? `${part} ${word}` : word;
      }
    }
    if (part) out.push(part);
  }
  return out;
}

export function selectPassages(extract: string, claim: string, quote: string): string {
  const units = passages(extract);
  if (!units.length) return "";
  const wanted = tokens(`${claim} ${quote}`);
  const scored: [number, number][] = [];
  units.forEach((unit, index) => {
    if (index === 0) return;
    let score = 0;
    for (const t of tokens(unit)) if (wanted.has(t)) score += DIGIT.test(t) ? 3 : 1;
    if (score > 0) scored.push([score, index]);
  });
  scored.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const chosen = new Set([0]);
  let total = chars(units[0]!).length;
  for (const [, index] of scored) {
    const size = chars(units[index]!).length;
    if (total + size > EVIDENCE_CHARS) continue;
    chosen.add(index);
    total += size;
  }
  return [...chosen]
    .sort((a, b) => a - b)
    .map((i) => units[i])
    .join("\n");
}

export function formatTime(value: Obj): string {
  const match = TIME.exec(str(value.time));
  if (!match) return "";
  const [, sign, yearText, month, day] = match;
  const year = Number(yearText);
  const precision = num(value.precision);
  const era = sign === "-" ? " BC" : "";
  if (precision >= 11) return `${year}-${month}-${day}${era}`;
  if (precision === 10) return `${year}-${month}${era}`;
  if (precision === 9) return `${year}${era}`;
  if (precision === 8) return `${year}s${era}`;
  if (precision === 7) return `${Math.ceil(year / 100)}th century${era}`;
  return "";
}

export function formatQuantity(value: Obj): string {
  const amount = str(value.amount).replace(/^\++/, "");
  if (!amount) return "";
  const unit = str(value.unit).split("/").at(-1) ?? "";
  return unit in UNITS ? `${amount} ${UNITS[unit]}` : amount;
}

export function wikidataFacts(entity: Obj): string[] {
  const claims = entity.claims;
  if (!isObj(claims)) return [];
  const lines: string[] = [];
  for (const [prop, label] of WIKIDATA_PROPERTIES) {
    const values: string[] = [];
    const statements = claims[prop];
    for (const statement of Array.isArray(statements) ? statements : []) {
      const snak = isObj(statement) && isObj(statement.mainsnak) ? statement.mainsnak : {};
      const data = isObj(snak.datavalue) ? snak.datavalue : {};
      if (!isObj(data.value)) continue;
      const text = data.type === "time" ? formatTime(data.value) : data.type === "quantity" ? formatQuantity(data.value) : "";
      if (text && !values.includes(text)) values.push(text);
      if (values.length >= WIKIDATA_VALUES) break;
    }
    if (values.length) lines.push(`- ${label}: ${values.join("; ")}`);
  }
  return lines;
}

function entityLabel(entity: Obj, language: string): string {
  const labels = entity.labels;
  if (!isObj(labels)) return "";
  for (const code of [language, "en"]) {
    const item = labels[code];
    if (isObj(item) && item.value) return str(item.value);
  }
  return "";
}

const wikipediaUrl = (language: string, title: string): string =>
  `https://${language}.wikipedia.org/wiki/${title.split(" ").join("_")}`;
const wikidataUrl = (qid: string): string => `https://www.wikidata.org/wiki/${qid}`;

export interface FoundPage {
  wiki: string;
  title: string;
  url: string;
  extract: string;
  qid?: string;
  entity?: Obj | null;
}

export interface ExtractedClaim {
  paragraph_id?: string;
  quote: string;
  claim: string;
  query?: string;
  query_en?: string;
  page?: FoundPage | null;
}

interface EvidenceItem {
  kind: "wikipedia" | "wikidata";
  title: string;
  url: string;
  text: string;
}

export function evidenceItems(claim: ExtractedClaim, language: string): EvidenceItem[] {
  const page = claim.page;
  if (!isObj(page)) return [];
  const items: EvidenceItem[] = [];
  const text = selectPassages(str(page.extract), claim.claim, claim.quote);
  const wiki = str(page.wiki ?? language);
  if (text) {
    items.push({
      kind: "wikipedia",
      title: `Wikipedia (${wiki}): ${page.title}`,
      url: str(page.url) || wikipediaUrl(wiki, str(page.title)),
      text,
    });
  }
  const entity = page.entity;
  if (isObj(entity) && entity.id) {
    const facts = wikidataFacts(entity);
    if (facts.length) {
      const label = entityLabel(entity, language) || str(page.title);
      items.push({
        kind: "wikidata",
        title: `Wikidata: ${label} (${str(entity.id)})`,
        url: wikidataUrl(str(entity.id)),
        text: facts.join("\n"),
      });
    }
  }
  return items;
}

// -- prompts --------------------------------------------------------------------------------
export function extractPrompt(params: Obj): string {
  const p = checkParams(params);
  return render("facts_extract", {
    topic: topicBlock(p.topic),
    title: clean(p.title) || "(untitled)",
    chapter_title: clean(p.chapterTitle),
    count: p.paragraphs.length,
    paragraphs: p.paragraphs.map((item, i) => `${i + 1}. ${clean(item.text)}`).join("\n"),
    max_claims: MAX_CLAIMS,
    language_name: languageName(p.language),
  });
}

export function verifyPrompt(language: string, claims: ExtractedClaim[]): string {
  const blocks = claims.map((claim, i) => {
    const lines = [`Claim ${i + 1}: ${claim.claim}`, `Said in the video: "${claim.quote}"`];
    const items = evidenceItems(claim, language);
    if (!items.length) lines.push("Evidence: none found.");
    else {
      lines.push("Evidence:");
      items.forEach((item, index) => lines.push(`[${index + 1}] ${item.title}\n${item.text}`));
    }
    return lines.join("\n");
  });
  return render("facts_verify", { claims: blocks.join("\n\n"), language_name: languageName(language) });
}

export function cleanClaims(items: unknown[], paragraphIds: string[]): ExtractedClaim[] {
  const out: ExtractedClaim[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!isObj(item)) continue;
    const number = num(item.paragraph);
    const claim = cut(clean(item.claim), MAX_CLAIM);
    if (number < 1 || number > paragraphIds.length || !claim || seen.has(claim.toLowerCase())) continue;
    seen.add(claim.toLowerCase());
    out.push({
      paragraph_id: paragraphIds[number - 1]!,
      quote: cut(clean(item.quote), MAX_QUOTE),
      claim,
      query: cut(clean(item.query), 200),
      query_en: cut(clean(item.query_en), 200),
    });
    if (out.length >= MAX_CLAIMS) break;
  }
  return out;
}

export interface CheckedClaim {
  paragraph_id: string;
  quote: string;
  claim: string;
  status: FactStatus;
  found: string;
  sources: { kind: string; title: string; url: string }[];
}

export function applyVerdicts(claims: ExtractedClaim[], verdicts: unknown[], language: string): CheckedClaim[] {
  const byNumber = new Map<number, Obj>();
  for (const item of verdicts) {
    if (!isObj(item)) continue;
    const number = num(item.claim);
    if (number >= 1 && number <= claims.length && !byNumber.has(number)) byNumber.set(number, item);
  }
  return claims.map((claim, i) => {
    const items = evidenceItems(claim, language);
    const verdict = byNumber.get(i + 1) ?? {};
    let status = clean(verdict.status).toLowerCase().split(" ").join("_") as FactStatus;
    if (!STATUSES.includes(status) || !items.length) status = "not_found";
    const sources: CheckedClaim["sources"] = [];
    if (status !== "not_found") {
      const index = num(verdict.source);
      const item = index >= 1 && index <= items.length ? items[index - 1]! : items[0]!;
      sources.push({ kind: item.kind, title: item.title, url: item.url });
    }
    return {
      paragraph_id: claim.paragraph_id ?? "",
      quote: claim.quote,
      claim: claim.claim,
      status,
      found: status === "contradicts" ? cut(clean(verdict.found), MAX_FOUND) : "",
      sources,
    };
  });
}

// -- Wikipedia and Wikidata -----------------------------------------------------------------
export function pageQuery(wiki: string, query: string): string {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    origin: "*",
    redirects: "1",
    generator: "search",
    gsrsearch: query,
    gsrlimit: "1",
    prop: "extracts|pageprops|info",
    inprop: "url",
    explaintext: "1",
    exsectionformat: "wiki",
    ppprop: "wikibase_item",
  });
  return `https://${wiki}.wikipedia.org/w/api.php?${params}`;
}

export function entitiesQuery(ids: string[], language: string): string {
  const params = new URLSearchParams({
    action: "wbgetentities",
    format: "json",
    origin: "*",
    ids: ids.join("|"),
    props: "claims|labels",
    languages: language === "en" ? "en" : `${language}|en`,
  });
  return `https://www.wikidata.org/w/api.php?${params}`;
}

export function pageOf(wiki: string, data: unknown): FoundPage | null {
  const query = isObj(data) && isObj(data.query) ? data.query : {};
  const pages = query.pages;
  if (!Array.isArray(pages) || !pages.length || !isObj(pages[0])) return null;
  const page = pages[0];
  if (page.missing || !page.title) return null;
  const props = page.pageprops;
  return {
    wiki,
    title: str(page.title),
    url: str(page.fullurl) || wikipediaUrl(wiki, str(page.title)),
    extract: str(page.extract),
    qid: isObj(props) ? str(props.wikibase_item) : "",
  };
}

class Encyclopedia {
  private readonly pages = new Map<string, FoundPage | null>();

  constructor(
    private readonly fetchFn: Fetch,
    private readonly signal: AbortSignal,
  ) {}

  private async get(url: string): Promise<unknown> {
    const host = new URL(url).host;
    let response: Response;
    try {
      response = await this.fetchFn(url, { headers: { "Api-User-Agent": API_USER_AGENT }, signal: this.signal });
    } catch (error) {
      if (this.signal.aborted) throw new CancelledError();
      throw new Error(`${host} is unreachable: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (response.status !== 200) throw new Error(`${host} answered ${response.status}`);
    try {
      return await response.json();
    } catch {
      throw new Error(`${host} answered not JSON`);
    }
  }

  async page(wiki: string, query: string): Promise<FoundPage | null> {
    const key = `${wiki}\n${query.toLowerCase()}`;
    if (!this.pages.has(key)) this.pages.set(key, pageOf(wiki, await this.get(pageQuery(wiki, query))));
    return this.pages.get(key)!;
  }

  async find(claim: ExtractedClaim, language: string): Promise<FoundPage | null> {
    const tries: [string, string][] = [[language, claim.query ?? ""]];
    if (language !== "en") tries.push(["en", claim.query_en ?? ""]);
    for (const [wiki, query] of tries) {
      if (!query) continue;
      const page = await this.page(wiki, query);
      if (page) return page;
    }
    return null;
  }

  async entities(ids: string[], language: string): Promise<Record<string, Obj>> {
    const out: Record<string, Obj> = {};
    for (let start = 0; start < ids.length; start += 50) {
      const data = await this.get(entitiesQuery(ids.slice(start, start + 50), language));
      const entities = isObj(data) && isObj(data.entities) ? data.entities : {};
      for (const [qid, entity] of Object.entries(entities)) {
        if (isObj(entity) && !("missing" in entity)) out[qid] = entity;
      }
    }
    return out;
  }
}

async function gatherEvidence(encyclopedia: Encyclopedia, claims: ExtractedClaim[], language: string, ctx: JobContext): Promise<void> {
  for (let i = 0; i < claims.length; i++) {
    if (ctx.signal.aborted) throw new CancelledError();
    ctx.progress(0.25 + (0.5 * i) / claims.length, `looking up claim ${i + 1}`);
    claims[i]!.page = await encyclopedia.find(claims[i]!, language);
  }
  const ids = [...new Set(claims.map((c) => c.page?.qid ?? "").filter(Boolean))].sort();
  const entities = ids.length ? await encyclopedia.entities(ids, language) : {};
  for (const claim of claims) if (claim.page) claim.page.entity = entities[claim.page.qid ?? ""] ?? null;
}

// -- job handler ----------------------------------------------------------------------------
const claimsAnswer = (value: unknown): unknown[] => {
  const claims = isObj(value) ? value.claims : undefined;
  return Array.isArray(claims) ? claims : [];
};
const verdictsAnswer = (value: unknown): unknown[] => {
  const verdicts = isObj(value) ? value.verdicts : undefined;
  return Array.isArray(verdicts) ? verdicts : [];
};

export function factsHandlers(chain: LlmChain, fetchFn: Fetch): Record<string, JobHandler> {
  return {
    "facts.check": async (ctx) => {
      const params = checkParams(ctx.params);
      ctx.progress(0.05, `finding claims in ${params.paragraphs.length} paragraph(s)`);
      const [items, extractedBy] = await generateStructured(chain, messages(params.language, extractPrompt(ctx.params)), claimsAnswer, {
        temperature: 0.2,
        maxTokens: 4096,
        signal: ctx.signal,
      });
      let provider = extractedBy;
      const claims = cleanClaims(items, params.paragraphs.map((p) => p.id));
      if (!claims.length) return { claims: [], provider };
      await gatherEvidence(new Encyclopedia(fetchFn, ctx.signal), claims, params.language, ctx);
      let verdicts: unknown[] = [];
      if (claims.some((c) => evidenceItems(c, params.language).length)) {
        if (ctx.signal.aborted) throw new CancelledError();
        ctx.progress(0.8, `checking ${claims.length} claim(s)`);
        [verdicts, provider] = await generateStructured(chain, messages(params.language, verifyPrompt(params.language, claims)), verdictsAnswer, {
          temperature: 0.1,
          maxTokens: 4096,
          signal: ctx.signal,
        });
      }
      return { claims: applyVerdicts(claims, verdicts, params.language), provider };
    },
  };
}
