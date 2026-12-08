// Media sources of the web version: the TypeScript twin of
// engine/storycut_engine/providers/media. Same ids, candidate fields, licenses and ranks.
// Wikimedia Commons, Pexels, Pixabay and Freesound all answer cross-origin requests from the
// browser; Incompetech does not, so the web version has no such music source.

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
      const data = await getJson(fetchFn, "wikimedia", `${WIKIMEDIA_API}?${query(params)}`, { "Api-User-Agent": API_USER_AGENT }, signal);
      if ("error" in data) throw new ProviderError("wikimedia", "bad_request", JSON.stringify(data.error).slice(0, 300));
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
  return new Map([wikimedia(fetchFn), pexels(fetchFn), pixabay(fetchFn), freesound(fetchFn)].map((p) => [p.info.id, p]));
}
