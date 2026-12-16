// Media sources of the web version: the TypeScript twin of
// engine/storycut_engine/providers/media. Same ids, candidate fields, licenses and ranks.
// Wikimedia Commons, the Met, the Smithsonian, Europeana, NASA, Internet Archive, Pexels, Pixabay and Freesound all answer cross-origin requests from the
// browser; Incompetech and the Cleveland Museum of Art
// (ADR 0051) do not, so the web version has no such sources.

import type { HealthStatus, MediaCandidate, ProviderInfo } from "../../engine/types";
import { classify, ProviderError } from "./llm";

export type MediaKind = MediaCandidate["kind"];
/** What a source is asked for: a kind of media, or "sound" — effects and ambiences (Freesound, ADR 0036). */
export type SearchKind = MediaKind | "sound";
type FetchFn = typeof fetch;
type Obj = Record<string, unknown>;

export interface SearchRequest {
  query: string;
  kind: SearchKind;
  limit: number;
  /** Length bounds of sounds (seconds); sources that cannot filter by length ignore them. */
  min_duration_s?: number | null;
  max_duration_s?: number | null;
}

export interface MediaProvider {
  info: ProviderInfo;
  kinds: SearchKind[];
  search(request: SearchRequest, key: string | null, signal?: AbortSignal): Promise<MediaCandidate[]>;
  health(key: string | null): Promise<HealthStatus>;
}

const info = (partial: Pick<ProviderInfo, "id" | "name" | "needs_key" | "key_url">): ProviderInfo => ({
  category: "media",
  mode: "free_api",
  license: partial.id,
  vram_mb: null,
  languages: null,
  default_model: null,
  ...partial,
});

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const int = (v: unknown): number => {
  const n = Math.trunc(Number(v ?? 0));
  return Number.isFinite(n) ? n : 0;
};
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Python's round(): halves go to the even neighbour. */
/** API error codes meaning "overloaded, ask again shortly"; retried after these pauses (ms). */
const WIKIMEDIA_BUSY = ["too-busy", "ratelimited", "maxlag", "readonly"];
export const wikimediaRetry = { delaysMs: [2000, 5000] };

async function wikimediaQueryOnce(fetchFn: typeof fetch, url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const data = await getJson(fetchFn, "wikimedia", url, { "Api-User-Agent": API_USER_AGENT }, signal);
  if (!("error" in data)) return data;
  const code = isObj(data.error) ? String(data.error.code ?? "") : String(data.error);
  if (WIKIMEDIA_BUSY.some((busy) => code.includes(busy))) {
    throw new ProviderError("wikimedia", "unavailable", "Commons search is overloaded right now, try again in a few minutes");
  }
  throw new ProviderError("wikimedia", "bad_request", JSON.stringify(data.error).slice(0, 300));
}

async function wikimediaQuery(fetchFn: typeof fetch, url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  for (const delay of wikimediaRetry.delaysMs) {
    try {
      return await wikimediaQueryOnce(fetchFn, url, signal);
    } catch (error) {
      if (signal?.aborted || !(error instanceof ProviderError) || error.kind !== "unavailable") throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return wikimediaQueryOnce(fetchFn, url, signal);
}

export function pyRound(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (Math.abs(diff - 0.5) < 1e-9) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

// -- licenses -------------------------------------------------------------------------------
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Text of an HTML snippet (Wikimedia metadata), whitespace collapsed. */
export function plainText(html: string | null | undefined): string {
  const text = (html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
      if (code[0] === "#") {
        const n = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
      }
      return ENTITIES[code.toLowerCase()] ?? whole;
    });
  return text.split(/\s+/).filter(Boolean).join(" ");
}

const CC = /^cc[ -]?(by(?:[ -](?:sa|nc|nd))*)(?:[ -]([\d.]+))?/i;

/** 'CC BY-SA 4.0' → 'CC-BY-SA-4.0', 'Public domain' / 'PD-old' → 'PD', 'CC0' → 'CC0'. */
export function normalizeLicense(name: string): string {
  const text = name.split(/\s+/).filter(Boolean).join(" ");
  const lower = text.toLowerCase();
  if (!lower) return "unknown";
  if (["cc0", "cc-zero", "cc zero"].some((p) => lower.startsWith(p))) return "CC0";
  if (["public domain", "pd", "no restrictions"].some((p) => lower.startsWith(p))) return "PD";
  const match = CC.exec(lower);
  if (match) {
    const parts = match[1]!.toUpperCase().split(/[ -]/);
    return ["CC", ...parts, ...(match[2] ? [match[2]] : [])].join("-");
  }
  return text;
}

/** Licenses usable by default: PD, CC0, CC-BY, CC-BY-SA and the stock licenses. */
export function licenseAllowed(license: string): boolean {
  if (["PD", "CC0", "Pexels", "Pixabay"].includes(license)) return true;
  if (!license.startsWith("CC-BY")) return false;
  return !license.includes("-NC") && !license.includes("-ND");
}

export const needsAttribution = (license: string) => license.startsWith("CC-BY");

/**
 * Licenses usable for music: PD, CC0 and CC-BY without SA, NC or ND. Music set to a moving
 * image is adapted material under CC 4.0: share-alike would bind the whole video.
 */
export const musicLicenseAllowed = (license: string): boolean =>
  license === "PD" || license === "CC0" || (license.startsWith("CC-BY") && licenseAllowed(license) && !license.includes("-SA"));

// -- HTTP -----------------------------------------------------------------------------------
async function getJson(
  fetchFn: FetchFn,
  provider: string,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  secret?: string,
): Promise<Obj> {
  let response: Response;
  try {
    response = await fetchFn(url, { headers, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    // In a browser a CORS refusal looks the same as a network failure.
    throw new ProviderError(provider, "unavailable", `network error: ${String(error)}`);
  }
  if (!response.ok) {
    let text = (await response.text().catch(() => "")).slice(0, 300).replace(/\n/g, " ");
    // The body may echo the request; never show the key.
    if (secret) text = text.split(secret).join("***");
    throw new ProviderError(provider, classify(response.status), `HTTP ${response.status}: ${text}`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new ProviderError(provider, "bad_response", "not JSON");
  }
  if (!isObj(data)) throw new ProviderError(provider, "bad_response", "unexpected response shape");
  return data;
}

const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

// -- Wikimedia Commons ----------------------------------------------------------------------
const WIKIMEDIA_API = "https://commons.wikimedia.org/w/api.php";
const WIKIMEDIA_WIDTH = 2560;
const WIKIMEDIA_THUMB = 330;
const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".webp"];
/** Browsers do not let a page set User-Agent; Wikimedia reads this header instead. */
export const API_USER_AGENT = "StoryCut-web (documentary video editor in the browser)";

/** Title, author, license, license URL, page URL and attribution of a Commons file. */
function described(page: Obj, first: Obj) {
  const meta = isObj(first.extmetadata) ? first.extmetadata : {};
  const field = (name: string) => plainText(str(isObj(meta[name]) ? (meta[name] as Obj).value : ""));
  let title = field("ObjectName") || str(page.title).replace(/^File:/, "");
  title = title.replace(/\.\w{3,4}$/, "");
  const author = field("Artist").slice(0, 200) || field("Credit").slice(0, 200);
  const license = normalizeLicense(field("LicenseShortName"));
  const pageUrl = str(first.descriptionurl);
  let attribution = "";
  if (needsAttribution(license) || license === "PD" || license === "CC0") {
    const by = author ? ` by ${author}` : "";
    attribution = `"${title}"${by}, ${license}, via Wikimedia Commons, ${pageUrl}`;
  }
  return { title, author, license, licenseUrl: field("LicenseUrl") || null, pageUrl, attribution };
}

export function wikimediaCandidate(page: Obj, rank: number): MediaCandidate | null {
  const first = Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined;
  if (!isObj(first) || !str(first.mime).startsWith("image/")) return null;
  const download = str(first.thumburl || first.url);
  if (!IMAGE_EXT.some((ext) => download.toLowerCase().split("?")[0]!.endsWith(ext))) return null;
  const width = int(first.thumbwidth || first.width);
  const height = int(first.thumbheight || first.height);
  if (!width || !height) return null;
  const thumb = download.includes("/thumb/")
    ? download.replace(`/${WIKIMEDIA_WIDTH}px-`, `/${WIKIMEDIA_THUMB}px-`)
    : download;
  const d = described(page, first);
  return {
    id: `wikimedia:${str(page.pageid)}`,
    provider: "wikimedia",
    kind: "image",
    title: d.title,
    page_url: d.pageUrl,
    thumb_url: thumb,
    download_url: download,
    width,
    height,
    duration_us: null,
    author: d.author,
    license: d.license,
    license_url: d.licenseUrl,
    attribution: d.attribution,
    rank,
    tags: [],
  };
}

const AUDIO_EXT = [".mp3", ".ogg", ".oga"];
/** Shorter recordings are fragments, signals and spoken word, not a bed for a chapter. */
const MIN_MUSIC_S = 60;

/** The MP3 copy of a recording, else the original when it is MP3 or Ogg. */
function audioFile(first: Obj): string {
  for (const d of Array.isArray(first.derivatives) ? first.derivatives : []) {
    if (isObj(d) && str(d.type).startsWith("audio/mpeg")) return str(d.src);
  }
  const original = str(first.url);
  return AUDIO_EXT.some((ext) => original.toLowerCase().split("?")[0]!.endsWith(ext)) ? original : "";
}

/** A piece of music of Commons (mirrors wikimedia.audio_candidate). */
export function wikimediaAudioCandidate(page: Obj, rank: number): MediaCandidate | null {
  const list = Array.isArray(page.videoinfo) ? page.videoinfo : Array.isArray(page.imageinfo) ? page.imageinfo : [];
  const first: unknown = list[0];
  if (!isObj(first)) return null;
  const mime = str(first.mime);
  if (!mime.startsWith("audio/") && !mime.startsWith("application/ogg")) return null;
  const download = audioFile(first);
  const seconds = Number(first.duration ?? 0) || 0;
  if (!download || seconds < MIN_MUSIC_S) return null;
  const d = described(page, first);
  if (!musicLicenseAllowed(d.license)) return null;
  return {
    id: `wikimedia:${str(page.pageid)}`,
    provider: "wikimedia",
    kind: "audio",
    title: d.title,
    page_url: d.pageUrl,
    thumb_url: "",
    download_url: download,
    width: 0,
    height: 0,
    duration_us: pyRound(seconds * 1_000_000),
    author: d.author,
    license: d.license,
    license_url: d.licenseUrl,
    attribution: d.attribution,
    rank,
    tags: [],
  };
}

/** Pictures by their Commons file names (a Wikidata entity's own image, ADR 0093). */
export async function wikimediaFiles(fetchFn: FetchFn, names: string[], signal?: AbortSignal, rank = 0): Promise<MediaCandidate[]> {
  if (!names.length) return [];
  const params: Record<string, string> = {
    action: "query",
    format: "json",
    formatversion: "2",
    origin: "*",
    titles: names.slice(0, 20).map((n) => `File:${n}`).join("|"),
    prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata",
    iiurlwidth: String(WIKIMEDIA_WIDTH),
    iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ObjectName|Credit",
  };
  const data = await getJson(fetchFn, "wikimedia", `${WIKIMEDIA_API}?${query(params)}`, { "Api-User-Agent": API_USER_AGENT }, signal);
  const pages = (isObj(data.query) && Array.isArray(data.query.pages) ? data.query.pages : []).filter(isObj);
  const out: MediaCandidate[] = [];
  for (const page of pages) {
    const candidate = wikimediaCandidate(page, rank + out.length);
    if (candidate) out.push(candidate);
  }
  return out;
}

export function wikimedia(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "wikimedia", name: "Wikimedia Commons", needs_key: false, key_url: null }),
    kinds: ["image", "audio"],
    async search(request, _key, signal) {
      if (request.kind !== "image" && request.kind !== "audio") return [];
      const audio = request.kind === "audio";
      const params: Record<string, string> = audio
        ? {
            action: "query",
            format: "json",
            formatversion: "2",
            origin: "*",
            generator: "search",
            gsrsearch: `${request.query} filetype:audio`,
            gsrnamespace: "6",
            gsrlimit: String(Math.min(50, request.limit)),
            // videoinfo is imageinfo plus the transcoded copies (derivatives).
            prop: "videoinfo",
            viprop: "url|size|mime|extmetadata|derivatives",
            viextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ObjectName|Credit",
          }
        : {
        action: "query",
        format: "json",
        formatversion: "2",
        // Anonymous cross-origin request (no cookies).
        origin: "*",
        generator: "search",
        gsrsearch: `${request.query} filetype:bitmap`,
        gsrnamespace: "6",
        gsrlimit: String(Math.min(50, request.limit)),
        prop: "imageinfo",
        iiprop: "url|size|mime|extmetadata",
        iiurlwidth: String(WIKIMEDIA_WIDTH),
        iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ObjectName|Credit",
          };
      const data = await wikimediaQuery(fetchFn, `${WIKIMEDIA_API}?${query(params)}`, signal);
      const pages = (isObj(data.query) && Array.isArray(data.query.pages) ? data.query.pages : [])
        .filter(isObj)
        .sort((a, b) => int(a.index) - int(b.index));
      const out: MediaCandidate[] = [];
      for (const page of pages) {
        const candidate = audio ? wikimediaAudioCandidate(page, out.length) : wikimediaCandidate(page, out.length);
        if (candidate) out.push(candidate);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "Constantinople", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- NASA Image and Video Library ------------------------------------------------------------
const NASA_API = "https://images-api.nasa.gov/search";
const NASA_GUIDELINES = "https://www.nasa.gov/nasa-brand-center/images-and-media/";
const NASA_COPIES = ["large", "medium", "orig"];

/** Copies of a NASA item by name ("large", "thumb"...), from ".../id~large.jpg". */
function nasaCopies(links: unknown[]): Map<string, Obj> {
  const out = new Map<string, Obj>();
  for (const link of links) {
    if (!isObj(link) || link.render !== "image") continue;
    const href = str(link.href);
    const name = href.includes("~") ? href.slice(href.lastIndexOf("~") + 1).replace(/\.[^.]*$/, "") : "";
    if (name && /\.(jpe?g|png)$/i.test(href)) out.set(name, link);
  }
  return out;
}

/** A NASA picture (mirrors nasa.nasa_candidate). */
export function nasaCandidate(item: Obj, rank: number): MediaCandidate | null {
  const data = Array.isArray(item.data) ? item.data[0] : null;
  if (!isObj(data) || data.media_type !== "image") return null;
  const nasaId = str(data.nasa_id);
  const copies = nasaCopies(Array.isArray(item.links) ? item.links : []);
  const best = NASA_COPIES.map((name) => copies.get(name)).find((c): c is Obj => !!c);
  if (!nasaId || !best) return null;
  const width = int(best.width);
  const height = int(best.height);
  if (!width || !height) return null;
  const thumb = copies.get("thumb") ?? copies.get("small") ?? best;
  const title = (str(data.title) || nasaId).slice(0, 200);
  const center = str(data.center);
  const photographer = str(data.photographer).slice(0, 200);
  const credit = center ? `NASA/${center}` : "NASA";
  const author = photographer ? `${credit}, ${photographer}` : credit;
  const pageUrl = `https://images.nasa.gov/details/${nasaId}`;
  return {
    id: `nasa:${nasaId}`,
    provider: "nasa",
    kind: "image",
    title,
    page_url: pageUrl,
    thumb_url: str(thumb.href),
    download_url: str(best.href),
    width,
    height,
    duration_us: null,
    author,
    license: "PD",
    license_url: NASA_GUIDELINES,
    attribution: `"${title}", ${author}, via NASA Image and Video Library, ${pageUrl}`,
    rank,
    tags: [],
  };
}

export function nasa(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "nasa", name: "NASA Image and Video Library", needs_key: false, key_url: null }),
    kinds: ["image"],
    async search(request, _key, signal) {
      if (request.kind !== "image") return [];
      const params = { q: request.query, media_type: "image", page_size: String(Math.min(50, request.limit)) };
      const data = await getJson(fetchFn, "nasa", `${NASA_API}?${query(params)}`, {}, signal);
      const items = isObj(data.collection) && Array.isArray(data.collection.items) ? data.collection.items : [];
      const out: MediaCandidate[] = [];
      for (const item of items) {
        const candidate = isObj(item) ? nasaCandidate(item, out.length) : null;
        if (candidate) out.push(candidate);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "Apollo 11", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- The Metropolitan Museum of Art ----------------------------------------------------------
const MET_API = "https://collectionapi.metmuseum.org/public/collection/v1.1";
const MET_OBJECTS = 10;
const CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/";

/** A public-domain object of the Met (mirrors met.met_candidate); its size is unknown (0). */
export function metCandidate(obj: Obj, rank: number): MediaCandidate | null {
  const image = str(obj.primaryImage);
  if (!obj.isPublicDomain || !image) return null;
  const objectId = str(obj.objectID);
  const title = str(obj.title).slice(0, 200);
  const date = str(obj.objectDate);
  const author = str(obj.artistDisplayName).slice(0, 200);
  const pageUrl = str(obj.objectURL) || `https://www.metmuseum.org/art/collection/search/${objectId}`;
  const shown = date ? `${title} (${date})` : title;
  const by = author ? ` by ${author}` : "";
  return {
    id: `met:${objectId}`,
    provider: "met",
    kind: "image",
    title: shown,
    page_url: pageUrl,
    thumb_url: str(obj.primaryImageSmall) || image,
    download_url: image,
    width: 0,
    height: 0,
    duration_us: null,
    author,
    license: "CC0",
    license_url: CC0_URL,
    attribution: `"${shown}"${by}, CC0, The Metropolitan Museum of Art, ${pageUrl}`,
    rank,
    tags: [],
  };
}

export function met(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "met", name: "The Metropolitan Museum of Art", needs_key: false, key_url: null }),
    kinds: ["image"],
    async search(request, _key, signal) {
      if (request.kind !== "image") return [];
      const params = { q: request.query, hasImages: "true", isPublicDomain: "true", limit: String(Math.min(MET_OBJECTS, request.limit)) };
      const found = await getJson(fetchFn, "met", `${MET_API}/search?${query(params)}`, {}, signal);
      const ids = (Array.isArray(found.objectIDs) ? found.objectIDs : []).filter((i): i is number => Number.isInteger(i));
      const objects = await Promise.all(
        // One missing object does not spoil the search.
        ids.slice(0, MET_OBJECTS).map((id) => getJson(fetchFn, "met", `${MET_API}/objects/${id}`, {}, signal).catch((error: unknown) => {
          if (signal?.aborted) throw error;
          return null;
        })),
      );
      const out: MediaCandidate[] = [];
      for (const obj of objects) {
        const candidate = obj ? metCandidate(obj, out.length) : null;
        if (candidate) out.push(candidate);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "Socrates", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- Internet Archive ------------------------------------------------------------------------
const ARCHIVE_SEARCH = "https://archive.org/advancedsearch.php";
const ARCHIVE_METADATA = "https://archive.org/metadata";
const ARCHIVE_ITEMS = 10;
/** Smaller originals are icons and thumbnails rather than pictures for a 1080p frame. */
const ARCHIVE_MIN_FILE_BYTES = 40_000;
const ARCHIVE_LICENSE_QUERY = "(licenseurl:*publicdomain* OR licenseurl:*\\/by\\/* OR licenseurl:*\\/by-sa\\/*)";
const CC_URL = /creativecommons\.org\/licenses\/([a-z-]+)\/([\d.]+)/i;

/** '…/licenses/by-sa/2.0/' → 'CC-BY-SA-2.0', '…/publicdomain/zero/1.0/' → 'CC0' (mirrors license_from_url). */
export function licenseFromUrl(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes("creativecommons.org/publicdomain/zero")) return "CC0";
  if (lower.includes("creativecommons.org/publicdomain/mark")) return "PD";
  const match = CC_URL.exec(lower);
  return match ? ["CC", ...match[1]!.toUpperCase().split("-"), match[2]!].join("-") : "unknown";
}

/** Python's urllib.parse.quote: "/" stays, everything else outside A-Z a-z 0-9 _.-~ is escaped. */
const pyQuote = (text: string): string =>
  encodeURIComponent(text)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%2F/g, "/");

/** Metadata fields may be lists: the first value is used. */
const firstText = (v: unknown): string => str(Array.isArray(v) ? v[0] : v);

/** Film files, best first: an original MP4, then the Archive's own H.264 copies (mirrors VIDEO_FORMATS). */
const ARCHIVE_VIDEO_FORMATS = ["mpeg4", "h.264", "h.264 ia", "512kb mpeg4"];

/** A file length: "754.32" or "12:34" / "1:02:03" (mirrors _seconds). */
export function archiveSeconds(value: unknown): number | null {
  const text = str(value).trim();
  if (!text) return null;
  const parts = text.split(":").map(Number);
  if (parts.some((p) => Number.isNaN(p))) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function archivePicture(files: unknown[]): { name: string; seconds: number | null } | null {
  let picture: { name: string; size: number } | null = null;
  for (const file of files) {
    if (!isObj(file) || file.source !== "original") continue;
    const name = str(file.name);
    if (name.startsWith("__ia_") || !/\.(jpe?g|png)$/i.test(name)) continue;
    const sizeText = str(file.size);
    const size = /^\d+$/.test(sizeText) ? Number(sizeText) : 0;
    if (size < ARCHIVE_MIN_FILE_BYTES) continue;
    if (!picture || size > picture.size) picture = { name, size };
  }
  return picture ? { name: picture.name, seconds: null } : null;
}

function archiveFilm(files: unknown[]): { name: string; seconds: number | null } | null {
  let best: { rank: number; name: string; seconds: number | null } | null = null;
  for (const file of files) {
    if (!isObj(file)) continue;
    const name = str(file.name);
    const format = str(file.format).toLowerCase();
    if (name.startsWith("__ia_") || !name.toLowerCase().endsWith(".mp4")) continue;
    let rank = ARCHIVE_VIDEO_FORMATS.includes(format) ? ARCHIVE_VIDEO_FORMATS.indexOf(format) : ARCHIVE_VIDEO_FORMATS.length;
    if (file.source === "original") rank = -1;
    if (!best || rank < best.rank) best = { rank, name, seconds: archiveSeconds(file.length) };
  }
  return best ? { name: best.name, seconds: best.seconds } : null;
}

/** An image or film item of the Internet Archive (mirrors internet_archive.archive_candidate); size unknown (0). */
export function archiveCandidate(item: Obj, rank: number, kind: "image" | "video" = "image"): MediaCandidate | null {
  const meta = item.metadata;
  if (!isObj(meta)) return null;
  const identifier = firstText(meta.identifier);
  const licenseUrl = firstText(meta.licenseurl);
  const license = licenseFromUrl(licenseUrl);
  const files = Array.isArray(item.files) ? item.files : [];
  const picture = kind === "image" ? archivePicture(files) : archiveFilm(files);
  if (!identifier || !picture || !licenseAllowed(license)) return null;
  const title = (firstText(meta.title) || identifier).slice(0, 200);
  let date = firstText(meta.date).slice(0, 10);
  if (!/^\d{3,4}(-\d\d){0,2}$/.test(date)) date = ""; // "n/a", "1892%", "c1900?" and the like
  const author = firstText(meta.creator).slice(0, 200);
  const shown = date && !title.includes(date) ? `${title} (${date})` : title;
  const pageUrl = `https://archive.org/details/${identifier}`;
  const by = author ? ` by ${author}` : "";
  return {
    id: `internet_archive:${identifier}`,
    provider: "internet_archive",
    kind,
    title: shown,
    page_url: pageUrl,
    thumb_url: `https://archive.org/services/img/${identifier}`,
    download_url: `https://archive.org/download/${identifier}/${pyQuote(picture.name)}`,
    width: 0,
    height: 0,
    duration_us: picture.seconds ? Math.round(picture.seconds * 1e6) : null,
    author,
    license,
    license_url: licenseUrl,
    attribution: `"${shown}"${by}, ${license}, via Internet Archive, ${pageUrl}`,
    rank,
    tags: [],
  };
}

export function internetArchive(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "internet_archive", name: "Internet Archive", needs_key: false, key_url: null }),
    kinds: ["image", "video"],
    async search(request, _key, signal) {
      if (request.kind !== "image" && request.kind !== "video") return [];
      const kind = request.kind;
      const params = {
        q: `(${request.query}) AND mediatype:${kind === "image" ? "image" : "movies"} AND ${ARCHIVE_LICENSE_QUERY}`,
        "fl[]": "identifier",
        rows: String(Math.min(ARCHIVE_ITEMS, request.limit)),
        output: "json",
      };
      const found = await getJson(fetchFn, "internet_archive", `${ARCHIVE_SEARCH}?${query(params)}`, {}, signal);
      const docs = isObj(found.response) && Array.isArray(found.response.docs) ? found.response.docs : [];
      const ids = docs.filter(isObj).map((d) => str(d.identifier)).filter(Boolean);
      const items = await Promise.all(
        // One missing item does not spoil the search.
        ids.slice(0, ARCHIVE_ITEMS).map((id) =>
          getJson(fetchFn, "internet_archive", `${ARCHIVE_METADATA}/${pyQuote(id)}`, {}, signal).catch((error: unknown) => {
            if (signal?.aborted) throw error;
            return null;
          }),
        ),
      );
      const out: MediaCandidate[] = [];
      for (const item of items) {
        const candidate = item ? archiveCandidate(item, out.length, kind) : null;
        if (candidate) out.push(candidate);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "castle", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- Europeana -------------------------------------------------------------------------------
const EUROPEANA_SEARCH = "https://api.europeana.eu/record/v2/search.json";
const EUROPEANA_ITEM_PAGE = "https://www.europeana.eu/item";
const EUROPEANA_ROWS = 20;
/** Facet values of IMAGE_SIZE: small (<0.5 MP), medium (0.5-1 MP), large (1-4 MP), extra_large. */
const EUROPEANA_SIZES = ["large", "extra_large"];
/** Files the program reads; many institutions offer only TIFF masters, which are left out. */
const EUROPEANA_MIME_TYPES = ["image/jpeg", "image/png"];

/** Europeana fields are lists: the first non-empty value that is not a link. */
function firstPlain(value: unknown): string {
  for (const item of Array.isArray(value) ? value : [value]) {
    const text = str(item).trim();
    if (text && !/^(https?:\/\/|#)/.test(text)) return text;
  }
  return "";
}

/**
 * A Europeana item (mirrors europeana.europeana_candidate); size unknown (0). The page is served
 * over HTTPS, where a plain-HTTP file is blocked as mixed content: the web version asks for it
 * over HTTPS (servers without it fail and the next candidate is taken).
 */
export function europeanaCandidate(item: Obj, rank: number, upgrade = false): MediaCandidate | null {
  const recordId = str(item.id);
  const licenseUrl = firstText(item.rights);
  const license = licenseFromUrl(licenseUrl);
  let download = firstText(item.edmIsShownBy);
  if (!/^\/[\w-]+\/\S+$/.test(recordId) || !/^https?:\/\//.test(download) || !licenseAllowed(license)) return null;
  if (upgrade) download = download.replace(/^http:\/\//, "https://");
  const thumb = firstText(item.edmPreview) || download;
  const title = (firstPlain(item.title) || recordId).slice(0, 200);
  let year = firstPlain(item.year).slice(0, 4);
  if (!/^\d{3,4}$/.test(year)) year = "";
  const author = firstPlain(item.dcCreator).slice(0, 200);
  const holder = firstPlain(item.dataProvider).slice(0, 200);
  const shown = year && !title.includes(year) ? `${title} (${year})` : title;
  const pageUrl = `${EUROPEANA_ITEM_PAGE}${recordId}`;
  const by = author ? ` by ${author}` : "";
  const via = holder ? `${holder} via Europeana` : "Europeana";
  return {
    id: `europeana:${recordId.replace(/^\/+/, "")}`,
    provider: "europeana",
    kind: "image",
    title: shown,
    page_url: pageUrl,
    thumb_url: thumb,
    download_url: download,
    width: 0,
    height: 0,
    duration_us: null,
    author,
    license,
    license_url: licenseUrl,
    attribution: `"${shown}"${by}, ${license}, ${via}, ${pageUrl}`,
    rank,
    tags: [],
  };
}

export function europeana(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "europeana", name: "Europeana", needs_key: true, key_url: "https://pro.europeana.eu/page/get-api" }),
    kinds: ["image"],
    async search(request, key, signal) {
      if (request.kind !== "image") return [];
      const apiKey = requireKey("europeana", key);
      const params = new URLSearchParams([
        ["wskey", apiKey],
        ["query", request.query],
        ["qf", "TYPE:IMAGE"],
        ...EUROPEANA_SIZES.map((size) => ["qf", `IMAGE_SIZE:${size}`]),
        ...EUROPEANA_MIME_TYPES.map((mime) => ["qf", `MIME_TYPE:${mime}`]),
        ["reusability", "open"],
        ["media", "true"],
        ["thumbnail", "true"],
        ["profile", "minimal"],
        ["rows", String(Math.min(EUROPEANA_ROWS, request.limit))],
      ]);
      // The body echoes the key ("apikey"): getJson hides it in errors.
      const data = await getJson(fetchFn, "europeana", `${EUROPEANA_SEARCH}?${params.toString()}`, {}, signal, apiKey);
      const out: MediaCandidate[] = [];
      for (const item of Array.isArray(data.items) ? data.items : []) {
        const candidate = isObj(item) ? europeanaCandidate(item, out.length, true) : null;
        if (candidate) out.push(candidate);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "castle", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- Smithsonian Open Access (ADR 0052) -----------------------------------------------------
const SMITHSONIAN_API = "https://api.si.edu/openaccess/api/v1.0/search";
const SMITHSONIAN_DELIVERY = "https://ids.si.edu/ids/deliveryService";
const SMITHSONIAN_ROWS = 20;
const SMITHSONIAN_MAX_SIDE = 2560;
const SMITHSONIAN_THUMB_SIDE = 400;
/** Labels of `freetext.name` entries that name the maker of an object (compared in lower case). */
const SMITHSONIAN_AUTHOR_LABELS = new Set([
  "artist", "author", "creator", "maker", "print maker", "designer", "photographer", "photograph by",
  "engraver", "lithographer", "printer", "original artist", "written by", "manufacturer",
]);
const IDS_ID = /^[\w.-]+$/;

function labelledText(entries: unknown, labels?: Set<string>): string {
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!isObj(entry)) continue;
    if (!labels || labels.has(str(entry.label).trim().toLowerCase())) {
      const text = str(entry.content).trim();
      if (text) return text;
    }
  }
  return "";
}

/** The maker's name without nationality and lifespan (mirrors smithsonian._name). */
export function smithsonianName(text: string): string {
  const parts = text.replace(/[\s,]*\d.*$/s, "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  const name = parts[0]!.includes(" ") || parts.length === 1 ? parts[0]! : parts.slice(0, 2).join(", ");
  return name.slice(0, 200);
}

/** Size of a picture delivered with `max`: the longer side at most maxSide, never enlarged. */
export function scaledSize(width: number, height: number, maxSide = SMITHSONIAN_MAX_SIDE): [number, number] {
  if (!width || !height) return [0, 0];
  const factor = Math.min(1, maxSide / Math.max(width, height));
  return [pyRound(width * factor), pyRound(height * factor)];
}

/** An object with a CC0 picture (mirrors smithsonian.smithsonian_candidate). */
export function smithsonianCandidate(row: Obj, rank: number): MediaCandidate | null {
  const content = isObj(row.content) ? row.content : {};
  const described = isObj(content.descriptiveNonRepeating) ? content.descriptiveNonRepeating : null;
  const freetext = isObj(content.freetext) ? content.freetext : null;
  if (!described || !freetext) return null;
  const online = isObj(described.online_media) ? described.online_media : {};
  const picture = (Array.isArray(online.media) ? online.media : []).find(
    (m): m is Obj => isObj(m) && m.type === "Images" && isObj(m.usage) && m.usage.access === "CC0" && IDS_ID.test(str(m.idsId)),
  );
  if (!picture) return null;
  const idsId = str(picture.idsId);
  const [width, height] = scaledSize(int(picture.width), int(picture.height));
  const recordId = str(described.record_ID) || str(row.id) || idsId;
  const title = (plainText(str(row.title)) || recordId).slice(0, 200);
  const date = labelledText(freetext.date).slice(0, 60);
  const shown = date && !title.includes(date) ? `${title} (${date})` : title;
  const author = smithsonianName(labelledText(freetext.name, SMITHSONIAN_AUTHOR_LABELS));
  const museum = str(described.data_source).trim().slice(0, 200);
  const pageUrl = str(described.record_link) || `https://collections.si.edu/search/detail/${str(row.url)}`;
  const by = author ? ` by ${author}` : "";
  const holder = museum ? `${museum}, Smithsonian Institution` : "Smithsonian Institution";
  return {
    id: `smithsonian:${recordId}`,
    provider: "smithsonian",
    kind: "image",
    title: shown,
    page_url: pageUrl,
    thumb_url: `${SMITHSONIAN_DELIVERY}?id=${idsId}&max=${SMITHSONIAN_THUMB_SIDE}`,
    download_url: `${SMITHSONIAN_DELIVERY}?id=${idsId}&max=${SMITHSONIAN_MAX_SIDE}`,
    width,
    height,
    duration_us: null,
    author,
    license: "CC0",
    license_url: CC0_URL,
    attribution: `"${shown}"${by}, CC0, ${holder}, ${pageUrl}`,
    rank,
    tags: [],
  };
}

export const smithsonianQuery = (query: string) => `(${query}) AND online_media_type:"Images" AND media_usage:"CC0"`;

export function smithsonian(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "smithsonian", name: "Smithsonian Open Access", needs_key: true, key_url: "https://api.data.gov/signup/" }),
    kinds: ["image"],
    async search(request, key, signal) {
      if (request.kind !== "image") return [];
      const apiKey = requireKey("smithsonian", key);
      const params = query({ q: smithsonianQuery(request.query), rows: String(Math.min(SMITHSONIAN_ROWS, request.limit)), api_key: apiKey });
      // The key travels in the URL: getJson hides any echo of it in errors.
      const data = await getJson(fetchFn, "smithsonian", `${SMITHSONIAN_API}?${params}`, {}, signal, apiKey);
      const found = isObj(data.response) ? data.response : {};
      const out: MediaCandidate[] = [];
      for (const row of Array.isArray(found.rows) ? found.rows : []) {
        const candidate = isObj(row) ? smithsonianCandidate(row, out.length) : null;
        if (candidate) out.push(candidate);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "Lincoln", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- Pexels ---------------------------------------------------------------------------------
const PEXELS_PHOTOS = "https://api.pexels.com/v1/search";
const PEXELS_VIDEOS = "https://api.pexels.com/videos/search";
const PEXELS_WIDTH = 2560;
const MAX_VIDEO_WIDTH = 1920;
const PEXELS_LICENSE = "https://www.pexels.com/license/";

export function bestVideoFile(files: unknown[]): Obj | null {
  const mp4 = files.filter(isObj).filter((f) => f.file_type === "video/mp4" && int(f.width) && f.link);
  const fitting = mp4.filter((f) => int(f.width) <= MAX_VIDEO_WIDTH);
  // max/min keep the first of equal widths, like Python's.
  if (fitting.length) return fitting.reduce((best, f) => (int(f.width) > int(best.width) ? f : best));
  return mp4.length ? mp4.reduce((best, f) => (int(f.width) < int(best.width) ? f : best)) : null;
}

export function pexelsPhoto(photo: Obj, rank: number): MediaCandidate | null {
  const src = isObj(photo.src) ? photo.src : {};
  const original = str(src.original);
  const width = int(photo.width);
  const height = int(photo.height);
  if (!original || !width || !height) return null;
  const scale = Math.min(1, PEXELS_WIDTH / width);
  const author = str(photo.photographer);
  const page = str(photo.url);
  return {
    id: `pexels:photo:${str(photo.id)}`,
    provider: "pexels",
    kind: "image",
    title: str(photo.alt),
    page_url: page,
    thumb_url: str(src.medium || src.small || original),
    download_url: `${original}?auto=compress&cs=tinysrgb&w=${Math.min(width, PEXELS_WIDTH)}`,
    width: pyRound(width * scale),
    height: pyRound(height * scale),
    duration_us: null,
    author,
    license: "Pexels",
    license_url: PEXELS_LICENSE,
    attribution: author ? `Photo by ${author} on Pexels, ${page}` : `Pexels, ${page}`,
    rank,
  };
}

export function pexelsVideo(video: Obj, rank: number): MediaCandidate | null {
  const file = bestVideoFile(Array.isArray(video.video_files) ? video.video_files : []);
  if (!file) return null;
  const author = str(isObj(video.user) ? video.user.name : "");
  const page = str(video.url);
  return {
    id: `pexels:video:${str(video.id)}`,
    provider: "pexels",
    kind: "video",
    title: "",
    page_url: page,
    thumb_url: str(video.image),
    download_url: str(file.link),
    width: int(file.width),
    height: int(file.height),
    duration_us: int(video.duration) * 1_000_000,
    author,
    license: "Pexels",
    license_url: PEXELS_LICENSE,
    attribution: author ? `Video by ${author} on Pexels, ${page}` : `Pexels, ${page}`,
    rank,
  };
}

function requireKey(provider: string, key: string | null): string {
  if (!key) throw new ProviderError(provider, "no_key", "API key is not set");
  return key;
}

export function pexels(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "pexels", name: "Pexels", needs_key: true, key_url: "https://www.pexels.com/api/new/" }),
    kinds: ["image", "video"],
    async search(request, key, signal) {
      const apiKey = requireKey("pexels", key);
      const params = query({ query: request.query, orientation: "landscape", per_page: String(Math.min(40, request.limit)) });
      const headers = { Authorization: apiKey };
      if (request.kind === "video") {
        const data = await getJson(fetchFn, "pexels", `${PEXELS_VIDEOS}?${params}`, headers, signal, apiKey);
        const videos = Array.isArray(data.videos) ? data.videos : [];
        return videos.map((v, i) => (isObj(v) ? pexelsVideo(v, i) : null)).filter((c): c is MediaCandidate => !!c);
      }
      const data = await getJson(fetchFn, "pexels", `${PEXELS_PHOTOS}?${params}`, headers, signal, apiKey);
      const photos = Array.isArray(data.photos) ? data.photos : [];
      return photos.map((p, i) => (isObj(p) ? pexelsPhoto(p, i) : null)).filter((c): c is MediaCandidate => !!c);
    },
    async health(key) {
      const found = await self.search({ query: "ocean", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- Pixabay --------------------------------------------------------------------------------
const PIXABAY_PHOTOS = "https://pixabay.com/api/";
const PIXABAY_VIDEOS = "https://pixabay.com/api/videos/";
const PIXABAY_LICENSE = "https://pixabay.com/service/license-summary/";
const PIXABAY_VIDEO_SIZES = ["large", "medium", "small", "tiny"];

const pixabayAttribution = (kind: string, author: string, page: string) =>
  author ? `${kind} by ${author} on Pixabay, ${page}` : `Pixabay, ${page}`;

export function pixabayPhoto(hit: Obj, rank: number): MediaCandidate | null {
  const url = str(hit.largeImageURL);
  const width = int(hit.imageWidth);
  const height = int(hit.imageHeight);
  if (!url || !width || !height) return null;
  const scale = Math.min(1, 1280 / width);
  const author = str(hit.user);
  const page = str(hit.pageURL);
  return {
    id: `pixabay:photo:${str(hit.id)}`,
    provider: "pixabay",
    kind: "image",
    title: str(hit.tags),
    page_url: page,
    thumb_url: str(hit.webformatURL || hit.previewURL || url),
    download_url: url,
    width: pyRound(width * scale),
    height: pyRound(height * scale),
    duration_us: null,
    author,
    license: "Pixabay",
    license_url: PIXABAY_LICENSE,
    attribution: pixabayAttribution("Image", author, page),
    rank,
  };
}

export function pixabayVideo(hit: Obj, rank: number): MediaCandidate | null {
  const videos = isObj(hit.videos) ? hit.videos : {};
  const files = PIXABAY_VIDEO_SIZES.map((s) => videos[s]).filter((f): f is Obj => isObj(f) && !!f.url);
  const fitting = files.filter((f) => int(f.width) > 0 && int(f.width) <= MAX_VIDEO_WIDTH);
  const file = fitting[0] ?? files[files.length - 1];
  if (!file) return null;
  const author = str(hit.user);
  const page = str(hit.pageURL);
  return {
    id: `pixabay:video:${str(hit.id)}`,
    provider: "pixabay",
    kind: "video",
    title: str(hit.tags),
    page_url: page,
    thumb_url: str(file.thumbnail),
    download_url: str(file.url),
    width: int(file.width),
    height: int(file.height),
    duration_us: int(hit.duration) * 1_000_000,
    author,
    license: "Pixabay",
    license_url: PIXABAY_LICENSE,
    attribution: pixabayAttribution("Video", author, page),
    rank,
  };
}

export function pixabay(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "pixabay", name: "Pixabay", needs_key: true, key_url: "https://pixabay.com/api/docs/" }),
    kinds: ["image", "video"],
    async search(request, key, signal) {
      const apiKey = requireKey("pixabay", key);
      const base = { key: apiKey, q: request.query.slice(0, 100), safesearch: "true", per_page: String(Math.max(3, Math.min(200, request.limit))) };
      if (request.kind === "video") {
        const data = await getJson(fetchFn, "pixabay", `${PIXABAY_VIDEOS}?${query(base)}`, {}, signal, apiKey);
        const hits = Array.isArray(data.hits) ? data.hits : [];
        return hits.map((h, i) => (isObj(h) ? pixabayVideo(h, i) : null)).filter((c): c is MediaCandidate => !!c);
      }
      const url = `${PIXABAY_PHOTOS}?${query({ ...base, orientation: "horizontal" })}`;
      const data = await getJson(fetchFn, "pixabay", url, {}, signal, apiKey);
      const hits = Array.isArray(data.hits) ? data.hits : [];
      return hits.map((h, i) => (isObj(h) ? pixabayPhoto(h, i) : null)).filter((c): c is MediaCandidate => !!c);
    },
    async health(key) {
      const found = await self.search({ query: "castle", kind: "image", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- Freesound ------------------------------------------------------------------------------
// Sound effects and ambiences (ADR 0036): only the "sound" kind; CC0 and CC BY kept. The file
// is the high-quality MP3 preview; the key goes in the Authorization header, never the URL.
const FREESOUND_SEARCH = "https://freesound.org/apiv2/search/text/";
const FREESOUND_FIELDS = "id,name,username,license,duration,previews,url,tags,avg_rating,num_ratings,images";
const FREESOUND_MAX_PAGE = 50;

/** Sound effects and ambiences follow the music rule: PD, CC0 and CC-BY without SA. */
export const soundLicenseAllowed = musicLicenseAllowed;

/** The license of a sound, as a URL or a name, normalized: CC0, CC-BY-4.0, CC-BY-NC-3.0… */
export function freesoundLicense(value: string): string {
  const text = str(value).split(/\s+/).filter(Boolean).join(" ");
  const lower = text.toLowerCase();
  if (lower.includes("publicdomain/zero") || lower.startsWith("creative commons 0") || lower.startsWith("cc0")) return "CC0";
  if (lower.includes("sampling+") || lower.includes("sampling plus")) return "Sampling+";
  const match = /\/licenses\/([a-z-]+)/.exec(lower);
  if (match) {
    const version = /\/(\d+(?:\.\d+)?)\/?$/.exec(lower);
    return ["CC", ...match[1]!.toUpperCase().split("-"), ...(version ? [version[1]!] : [])].join("-");
  }
  if (lower.startsWith("attribution")) {
    const nc = lower.replace(/[ -]/g, "").includes("noncommercial");
    const version = /(\d+\.\d+)/.exec(lower);
    return ["CC-BY", ...(nc ? ["NC"] : []), ...(version ? [version[1]!] : [])].join("-");
  }
  return text || "unknown";
}

export function freesoundLicenseUrl(name: string): string | null {
  if (name === "CC0") return "https://creativecommons.org/publicdomain/zero/1.0/";
  if (!name.startsWith("CC-BY")) return null;
  const parts = name.split("-");
  const last = parts[parts.length - 1]!;
  const version = /^\d/.test(last) ? last : "4.0";
  const kind = parts
    .slice(1)
    .filter((p) => !/^\d/.test(p))
    .map((p) => p.toLowerCase())
    .join("-");
  return `https://creativecommons.org/licenses/${kind}/${version}/`;
}

/** A sound of the search answer; null without a preview or under an unusable license. */
export function freesoundCandidate(sound: Obj, rank: number): MediaCandidate | null {
  const previews = isObj(sound.previews) ? sound.previews : {};
  const download = str(previews["preview-hq-mp3"] || previews["preview-lq-mp3"]);
  if (!download || sound.id == null) return null;
  const license = freesoundLicense(str(sound.license));
  if (!soundLicenseAllowed(license)) return null;
  const name = str(sound.name).split(/\s+/).filter(Boolean).join(" ");
  const author = str(sound.username);
  const page = str(sound.url) || `https://freesound.org/s/${str(sound.id)}/`;
  const images = isObj(sound.images) ? sound.images : {};
  const tags = (Array.isArray(sound.tags) ? sound.tags : []).filter((t): t is string => typeof t === "string").slice(0, 10);
  const seconds = Number(sound.duration ?? 0);
  return {
    id: `freesound:${str(sound.id)}`,
    provider: "freesound",
    kind: "audio",
    title: name,
    page_url: page,
    thumb_url: str(images.waveform_m),
    download_url: download,
    width: 0,
    height: 0,
    duration_us: pyRound((Number.isFinite(seconds) ? seconds : 0) * 1_000_000),
    author,
    license,
    license_url: freesoundLicenseUrl(license),
    attribution: license.startsWith("CC-BY") ? `"${name}" by ${author} (${page}), ${license.replace("-", " ").replace("-", " ")}` : "",
    rank,
    tags,
  };
}

/** Python's f"{x:g}" for the whole and simple numbers used here. */
const g = (value: number) => String(value);

export function freesoundParams(request: SearchRequest): Record<string, string> {
  const params: Record<string, string> = {
    query: request.query,
    fields: FREESOUND_FIELDS,
    page_size: String(Math.max(1, Math.min(FREESOUND_MAX_PAGE, request.limit))),
  };
  const low = request.min_duration_s ?? null;
  const high = request.max_duration_s ?? null;
  if (low !== null || high !== null) params.filter = `duration:[${low === null ? "*" : g(low)} TO ${high === null ? "*" : g(high)}]`;
  return params;
}

export function freesound(fetchFn: FetchFn): MediaProvider {
  const self: MediaProvider = {
    info: info({ id: "freesound", name: "Freesound", needs_key: true, key_url: "https://freesound.org/apiv2/apply/" }),
    kinds: ["sound"],
    async search(request, key, signal) {
      if (request.kind !== "sound") return [];
      const apiKey = requireKey("freesound", key);
      const url = `${FREESOUND_SEARCH}?${query(freesoundParams(request))}`;
      const data = await getJson(fetchFn, "freesound", url, { Authorization: `Token ${apiKey}` }, signal, apiKey);
      const out: MediaCandidate[] = [];
      for (const sound of Array.isArray(data.results) ? data.results : []) {
        const found = isObj(sound) ? freesoundCandidate(sound, out.length) : null;
        if (found) out.push(found);
      }
      return out;
    },
    async health(key) {
      const found = await self.search({ query: "rain", kind: "sound", limit: 3 }, key);
      return { ok: true, message: `${found.length} result(s)`, models: [] };
    },
  };
  return self;
}

// -- registry -------------------------------------------------------------------------------
export function buildMediaProviders(fetchFn: FetchFn): Map<string, MediaProvider> {
  return new Map([wikimedia(fetchFn), met(fetchFn), smithsonian(fetchFn), europeana(fetchFn), pexels(fetchFn), pixabay(fetchFn), nasa(fetchFn), internetArchive(fetchFn), freesound(fetchFn)].map((p) => [p.info.id, p]));
}
