import { describe, expect, it } from "vitest";
import type { MediaCandidate } from "../../engine/types";
import type { LlmChain } from "../providers/llm";
import { freesound, freesoundCandidate, freesoundLicense, freesoundLicenseUrl, freesoundParams, soundLicenseAllowed } from "../providers/media";
import { MemoryStore } from "../storage";
import { mediaKey, SearchCache } from "./media";
import { cleanBeds, cleanSpots, KINDS, MAX_BEDS, MAX_SPOTS, queriesFor, sfxHandlers, soundScore, SPOT_KINDS } from "./sfx";

const CC0 = "http://creativecommons.org/publicdomain/zero/1.0/";
const BY4 = "https://creativecommons.org/licenses/by/4.0/";
const NC3 = "http://creativecommons.org/licenses/by-nc/3.0/";

const sound = (id: number, license: string, seconds = 95.5) => ({
  id,
  name: `Rain ${id}`,
  username: "fieldrec",
  license,
  duration: seconds,
  previews: { "preview-hq-mp3": `https://cdn.freesound.org/previews/${id}-hq.mp3` },
  url: `https://freesound.org/people/fieldrec/sounds/${id}/`,
  tags: ["rain", "ambience"],
  images: { waveform_m: `https://cdn.freesound.org/displays/${id}_wave_M.png` },
});

const ctx = (params: Record<string, unknown>) => ({
  jobId: "j",
  params,
  checkpoint: null,
  progress: () => undefined,
  signal: new AbortController().signal,
  saveCheckpoint: async () => undefined,
});

describe("Freesound", () => {
  it("normalizes licenses like the Python engine", () => {
    expect(freesoundLicense(CC0)).toBe("CC0");
    expect(freesoundLicense(BY4)).toBe("CC-BY-4.0");
    expect(freesoundLicense(NC3)).toBe("CC-BY-NC-3.0");
    expect(freesoundLicense("Creative Commons 0")).toBe("CC0");
    expect(freesoundLicense("Attribution")).toBe("CC-BY");
    expect(freesoundLicense("Attribution NonCommercial 4.0")).toBe("CC-BY-NC-4.0");
    expect(freesoundLicense("http://creativecommons.org/licenses/sampling+/1.0/")).toBe("Sampling+");
    expect(freesoundLicenseUrl("CC-BY-3.0")).toBe("https://creativecommons.org/licenses/by/3.0/");
    expect(freesoundLicenseUrl("CC-BY")).toBe("https://creativecommons.org/licenses/by/4.0/");
    expect(soundLicenseAllowed("CC0") && soundLicenseAllowed("CC-BY-4.0")).toBe(true);
    expect(soundLicenseAllowed("CC-BY-NC-3.0") || soundLicenseAllowed("CC-BY-SA-4.0") || soundLicenseAllowed("Sampling+")).toBe(false);
  });

  it("turns sounds into candidates", () => {
    const found = freesoundCandidate(sound(7, BY4), 2)!;
    expect(found).toMatchObject({ id: "freesound:7", kind: "audio", rank: 2, duration_us: 95_500_000, license: "CC-BY-4.0" });
    expect(found.attribution).toBe('"Rain 7" by fieldrec (https://freesound.org/people/fieldrec/sounds/7/), CC BY 4.0');
    expect(freesoundCandidate(sound(8, CC0), 0)!.attribution).toBe("");
    expect(freesoundCandidate(sound(9, NC3), 0)).toBeNull();
    expect(freesoundCandidate({ ...sound(10, CC0), previews: {} }, 0)).toBeNull();
  });

  it("filters by length and sends the key in a header", async () => {
    expect(freesoundParams({ query: "rain", kind: "sound", limit: 80, min_duration_s: 20 })).toMatchObject({ page_size: "50", filter: "duration:[20 TO *]" });
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ results: [sound(1, NC3), sound(2, CC0), "junk"] }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const provider = freesound(fetchFn);
    expect(await provider.search({ query: "rain", kind: "audio", limit: 5 }, "k")).toEqual([]);
    const found = await provider.search({ query: "rain", kind: "sound", limit: 5, min_duration_s: 20, max_duration_s: 900 }, "secret");
    expect(found.map((c) => c.id)).toEqual(["freesound:2"]);
    expect((seen[0]!.init.headers as Record<string, string>).Authorization).toBe("Token secret");
    expect(seen[0]!.url).not.toContain("secret");
    expect(new URL(seen[0]!.url).searchParams.get("filter")).toBe("duration:[20 TO 900]");
  });
});

describe("ambience beds", () => {
  it("cleans the beds like the Python engine", () => {
    const items = [
      { from: 4, to: 5, kind: "Rain" },
      { from: 1, to: 2, kind: "wind" },
      { from: 2, to: 3, kind: "battle" },
      { from: 6, to: 6, kind: "rain" },
      { from: "8", kind: "gunfire" },
      { from: 9, to: 7, kind: "sea" },
      { from: 2, to: 40, kind: "sea" },
      { from: 1, to: 1, kind: "rocket" },
      "junk",
    ];
    const ids = Array.from({ length: 9 }, (_, i) => `s${i + 1}`);
    expect(cleanBeds(items, ids)).toEqual([
      { from_scene_id: "s1", to_scene_id: "s2", kind: "wind" },
      { from_scene_id: "s4", to_scene_id: "s6", kind: "rain" },
      { from_scene_id: "s7", to_scene_id: "s9", kind: "sea" },
    ]);
    expect(cleanBeds([{ from: "2", kind: "gunfire" }], ids)).toEqual([{ from_scene_id: "s2", to_scene_id: "s2", kind: "gunfire" }]);
    const many = Array.from({ length: 10 }, (_, i) => ({ from: i + 1, to: i + 1, kind: i % 2 ? "rain" : "wind" }));
    expect(cleanBeds(many, Array.from({ length: 10 }, (_, i) => `s${i + 1}`))).toHaveLength(MAX_BEDS);
  });

  it("has queries for every kind", () => {
    expect(Object.keys(KINDS).length).toBeGreaterThanOrEqual(20);
    for (const kind of Object.keys(KINDS)) expect(queriesFor("freesound", kind).length).toBeGreaterThan(0);
  });

  it("reads the beds with the model", async () => {
    const chain = { generate: async () => [JSON.stringify({ beds: [{ from: 1, to: 2, kind: "storm" }] }), "fake"] } as unknown as LlmChain;
    const handlers = sfxHandlers(chain, { usable: () => ({ sources: [], skipped: {} }) }, new SearchCache(new MemoryStore()), new MemoryStore(), fetch, () => "p");
    const scenes = [
      { id: "s1", text: "Night." },
      { id: "s2", text: "Thunder." },
    ];
    const result = await handlers["sfx.ambience"]!(ctx({ language: "en", topic: { title: "Fall" }, chapter_title: "Siege", scenes }));
    expect(result).toEqual({ beds: [{ from_scene_id: "s1", to_scene_id: "s2", kind: "storm" }], provider: "fake" });
  });

  it("searches, downloads and measures a recording per kind", async () => {
    const store = new MemoryStore();
    const fetchFn = (async (url: string) => {
      if (url.startsWith("https://freesound.org/")) {
        const results = [sound(3, CC0, 25), sound(4, BY4), sound(5, CC0)];
        return new Response(JSON.stringify({ results }), { headers: { "content-type": "application/json" } });
      }
      if (url.includes("3-hq")) return new Response("", { status: 404 });
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
    }) as unknown as typeof fetch;
    const provider = freesound(fetchFn);
    const noKey = sfxHandlers(
      { generate: async () => ["{}", "x"] } as unknown as LlmChain,
      { usable: () => ({ sources: [], skipped: { freesound: "no_key" } }) },
      new SearchCache(store),
      store,
      fetchFn,
      () => "p",
    );
    await expect(noKey["sfx.search"]!(ctx({ directory: "/proj", kinds: [{ kind: "rain" }] }))).rejects.toThrow("Freesound needs a free API key");

    const handlers = sfxHandlers(
      { generate: async () => ["{}", "x"] } as unknown as LlmChain,
      { usable: () => ({ sources: [[provider, "k"]], skipped: {} }) },
      new SearchCache(store),
      store,
      fetchFn,
      () => "p",
      async () => -30,
    );
    const result = (await handlers["sfx.search"]!(ctx({ directory: "/proj", kinds: [{ kind: "rain" }, { kind: "storm" }] }))) as {
      items: { kind: string; candidates: MediaCandidate[]; file: { candidate_id: string; path: string; loudness_lufs: number } | null; error: string | null }[];
    };
    const [rain, storm] = result.items;
    expect(rain!.candidates.map((c) => c.id)).toEqual(["freesound:5", "freesound:3", "freesound:4"]);
    expect(rain!.file).toMatchObject({ candidate_id: "freesound:5", path: "media/freesound_5.mp3", loudness_lufs: -30 });
    expect(await store.get("media", mediaKey("p", "media/freesound_5.mp3"))).toBeTruthy();
    expect(storm!.file?.candidate_id).toBe("freesound:4");
    expect(storm!.error).toBeNull();

    const download = await handlers["sfx.download"]!(ctx({ directory: "/proj", candidate: rain!.candidates[2] }));
    expect(download).toMatchObject({ path: "media/freesound_4.mp3", loudness_lufs: -30 });
  });
});

describe("spot effects", () => {
  it("cleans the spots like the Python engine", () => {
    const items = [
      { scene: 2, anchor: "  the  cannons ", kind: "Cannon", strength: 2 },
      { scene: 2, anchor: "fired", kind: "explosion", strength: 3 },
      { scene: 2, anchor: "again", kind: "gunshot", strength: 3 },
      { scene: "4", anchor: "signed", kind: "quill" },
      { scene: 5, anchor: "x", kind: "whoosh", strength: 3 },
      { scene: 6, anchor: "x", kind: "laser", strength: 3 },
      { scene: 9, anchor: "x", kind: "bell", strength: 3 },
      { scene: 1, anchor: "x".repeat(200), kind: "bell", strength: 7 },
      "junk",
    ];
    const ids = ["s1", "s2", "s3", "s4", "s5", "s6"];
    expect(cleanSpots(items, ids)).toEqual([
      { scene_id: "s1", anchor: "x".repeat(80), kind: "bell", strength: 3 },
      { scene_id: "s2", anchor: "fired", kind: "explosion", strength: 3 },
      { scene_id: "s4", anchor: "signed", kind: "quill", strength: 2 },
    ]);
    const count = MAX_SPOTS + 6;
    const many = Array.from({ length: count }, (_, i) => ({ scene: i + 1, anchor: "a", kind: "bell", strength: i < 6 ? 1 : 2 }));
    const kept = cleanSpots(
      many,
      many.map((_, i) => `s${i + 1}`),
    );
    expect(kept).toHaveLength(MAX_SPOTS);
    expect(kept[0]!.scene_id).toBe("s7");
  });

  it("has queries for every spot kind, and no id shared with the beds", () => {
    expect(Object.keys(SPOT_KINDS).length).toBeGreaterThanOrEqual(20);
    expect(SPOT_KINDS.whoosh!.transition).toBe(true);
    for (const kind of Object.keys(SPOT_KINDS)) {
      expect(queriesFor("freesound", kind, "spots").length).toBeGreaterThan(0);
      expect(kind in KINDS).toBe(false);
    }
  });

  it("prefers short recordings for spots", () => {
    const c = (seconds: number) => ({ id: "x", license: "CC-BY-4.0", rank: 0, duration_us: seconds * 1e6 }) as MediaCandidate;
    const spot = (seconds: number) => soundScore(c(seconds), { queryIndex: 0, sourceIndex: 0, set: "spots" });
    expect(spot(2)).toBeGreaterThan(spot(7));
    expect(spot(7)).toBeGreaterThan(spot(11));
    expect(spot(0.2)).toBeLessThan(spot(2));
  });

  it("reads the spots with the model and searches short recordings", async () => {
    const chain = { generate: async () => [JSON.stringify({ spots: [{ scene: 2, anchor: "Thunder", kind: "thunder" }] }), "fake"] } as unknown as LlmChain;
    const store = new MemoryStore();
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url.startsWith("https://freesound.org/")) {
        const results = [sound(6, CC0, 11), sound(7, CC0, 1.5)];
        return new Response(JSON.stringify({ results }), { headers: { "content-type": "application/json" } });
      }
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
    }) as unknown as typeof fetch;
    const handlers = sfxHandlers(chain, { usable: () => ({ sources: [[freesound(fetchFn), "k"]], skipped: {} }) }, new SearchCache(store), store, fetchFn, () => "p", async () => -20);
    const scenes = [
      { id: "s1", text: "Night." },
      { id: "s2", text: "Thunder." },
    ];
    const read = await handlers["sfx.spots"]!(ctx({ language: "en", topic: { title: "Fall" }, chapter_title: "Siege", scenes }));
    expect(read).toEqual({ spots: [{ scene_id: "s2", anchor: "Thunder", kind: "thunder", strength: 2 }], provider: "fake" });

    const result = (await handlers["sfx.search"]!(ctx({ directory: "/proj", set: "spots", kinds: [{ kind: "cannon" }] }))) as { items: { file: { candidate_id: string } | null }[] };
    expect(result.items[0]!.file?.candidate_id).toBe("freesound:7");
    expect(new URL(urls[0]!).searchParams.get("filter")).toBe("duration:[0.3 TO 12]");
  });
});
