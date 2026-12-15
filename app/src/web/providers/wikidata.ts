// Named things of a scene in Wikidata (ADR 0093): the web twin of
// engine/storycut_engine/providers/media/wikidata.py. Its own picture (P18) and its Commons
// category (P373); Wikidata allows anonymous cross-origin requests (origin=*).

import { API_USER_AGENT } from "./media";

const API = "https://www.wikidata.org/w/api.php";
const MAX_IMAGES = 3;

export interface Entity {
  name: string;
  qid: string;
  label: string;
  /** Commons file names of its own pictures (P18), without "File:". */
  images: string[];
  /** Its Commons category (P373), without "Category:". */
  category: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

async function get(fetchFn: typeof fetch, params: Record<string, string>, signal?: AbortSignal): Promise<Obj | null> {
  const url = `${API}?${new URLSearchParams({ format: "json", origin: "*", ...params })}`;
  try {
    const response = await fetchFn(url, { headers: { "Api-User-Agent": API_USER_AGENT }, signal, credentials: "omit" });
    if (response.status !== 200) return null;
    const data: unknown = await response.json();
    return isObj(data) ? data : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn("Wikidata did not answer:", error);
    return null;
  }
}

function values(claims: Obj, prop: string): string[] {
  const list = Array.isArray(claims[prop]) ? (claims[prop] as unknown[]) : [];
  return list.flatMap((claim) => {
    const value = isObj(claim) && isObj(claim.mainsnak) && isObj(claim.mainsnak.datavalue) ? claim.mainsnak.datavalue.value : null;
    return typeof value === "string" && value ? [value] : [];
  });
}

/** The entity a name stands for, with its pictures; empty when Wikidata does not know it. */
export async function lookup(fetchFn: typeof fetch, name: string, signal?: AbortSignal): Promise<Entity> {
  const entity: Entity = { name, qid: "", label: "", images: [], category: "" };
  const found = await get(fetchFn, { action: "wbsearchentities", search: name, language: "en", limit: "1" }, signal);
  const hit = found && Array.isArray(found.search) && isObj(found.search[0]) ? found.search[0] : null;
  if (!hit) return entity;
  entity.qid = String(hit.id ?? "");
  entity.label = String(hit.label || name);
  const data = await get(fetchFn, { action: "wbgetentities", ids: entity.qid, props: "claims" }, signal);
  const item = data && isObj(data.entities) && isObj(data.entities[entity.qid]) ? (data.entities[entity.qid] as Obj) : {};
  const claims = isObj(item.claims) ? item.claims : {};
  entity.images = values(claims, "P18").slice(0, MAX_IMAGES);
  entity.category = values(claims, "P373")[0] ?? "";
  return entity;
}

const WORD = /[\p{L}]{4,}/gu;
/** Words that say nothing about which thing it is. */
const COMMON = new Set(
  "the of and statue monument memorial battle church cathedral palace temple tower castle bridge house king queen emperor saint great".split(" "),
);

/** Words of an entity's names that a caption showing it would contain. */
export function nameWords(entity: Pick<Entity, "name" | "label">): Set<string> {
  const words = new Set<string>();
  for (const text of [entity.name, entity.label]) for (const w of text.match(WORD) ?? []) if (!COMMON.has(w.toLowerCase())) words.add(w.toLowerCase());
  return words;
}

/** Whether a caption names at least one of the entities. */
export function namesIt(text: string, entities: Pick<Entity, "name" | "label">[]): boolean {
  const found = new Set((text.match(WORD) ?? []).map((w) => w.toLowerCase()));
  return entities.some((e) => [...nameWords(e)].some((w) => found.has(w)));
}
