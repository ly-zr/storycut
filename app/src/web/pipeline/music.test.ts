import { describe, expect, it } from "vitest";
import type { MediaCandidate } from "../../engine/types";
import type { LlmChain } from "../providers/llm";
import { musicLicenseAllowed, wikimediaAudioCandidate, type MediaProvider } from "../providers/media";
import { MemoryStore } from "../storage";
import { mediaKey, SearchCache } from "./media";
import { cleanMoments, cleanPlan, integratedLoudness, MAX_TRACKS, musicHandlers, pick, queriesFor } from "./music";

const S = 1_000_000;

const piece = (id: string, seconds: number, patch: Partial<MediaCandidate> = {}): MediaCandidate => ({
  id,
  provider: "wikimedia",
  kind: "audio",
  title: id,
  page_url: `https://commons.wikimedia.org/wiki/${id}`,
  thumb_url: "",
  download_url: `https://upload.wikimedia.org/t/${id.replace(":", "_")}.mp3`,
  width: 0,
  height: 0,
  duration_us: seconds * S,
  author: "Musopen",
  license: "PD",
  license_url: null,
  attribution: "",
  rank: 0,
  tags: [],
  ...patch,
});

function commons(results: MediaCandidate[], calls: string[]): MediaProvider {
  return {
    info: { id: "wikimedia", category: "media", mode: "free_api", name: "Commons", license: "wikimedia", needs_key: false, key_url: null, vram_mb: null, languages: null, default_model: null },
    kinds: ["image", "audio"],
    async search(request) {
      calls.push(`${request.kind}:${request.query}`);
      return results;
    },
    async health() {
      return { ok: true, message: "", models: [] };
    },
  };
}

const ctx = (params: Record<string, unknown>) => ({
  jobId: "j",
  params,
  checkpoint: null,
  progress: () => undefined,
  signal: new AbortController().signal,
  saveCheckpoint: async () => undefined,
});

describe("music catalogue", () => {
  it("builds the queries of each source like the Python engine", () => {
    const [incompetech] = queriesFor("incompetech", "epic", "orchestral");
    expect(incompetech!.startsWith("epic action")).toBe(true);
    expect(incompetech).toContain("-synths");
    expect(queriesFor("wikimedia", "somber", "orchestral")[0]).toBe("Musopen adagio");
    expect(queriesFor("wikimedia", "epic", "period")[0]).toBe("medieval music");
    expect(queriesFor("wikimedia", "epic", "electronic")).toEqual([]);
    expect(queriesFor("pexels", "epic", "orchestral")).toEqual([]);
    expect(queriesFor("wikimedia", "??", "??")).toEqual(queriesFor("wikimedia", "calm", "orchestral"));
  });

  it("cleans the plan like the Python engine", () => {
    const items = [{ chapter: 2, mood: "Epic", style: "period" }, { chapter: "1", mood: "nonsense" }, { chapter: 2, mood: "calm" }, { chapter: 9, mood: "dark" }, "junk"];
    expect(cleanPlan(items, ["a", "b", "c"])).toEqual([
      { chapter_id: "a", mood: "calm", style: "period" },
      { chapter_id: "b", mood: "epic", style: "period" },
      { chapter_id: "c", mood: "calm", style: "period" },
    ]);
    expect(cleanPlan([], ["a"])).toEqual([{ chapter_id: "a", mood: "calm", style: "orchestral" }]);
  });

  it("picks pieces to cover a chapter like the Python engine", () => {
    const ranked = [piece("a", 200), piece("b", 100), piece("c", 300), piece("d", 50)];
    expect(pick(ranked, 150 * S, new Set()).map((c) => c.id)).toEqual(["a"]);
    expect(pick(ranked, 290 * S, new Set(["a"])).map((c) => c.id)).toEqual(["b", "c"]);
    expect(pick(ranked, 10_000 * S, new Set())).toHaveLength(MAX_TRACKS);
  });

  it("takes only licenses fit for music", () => {
    expect(["PD", "CC0", "CC-BY-4.0"].every(musicLicenseAllowed)).toBe(true);
    expect(["CC-BY-SA-4.0", "CC-BY-NC-4.0", "Pixabay"].some(musicLicenseAllowed)).toBe(false);
  });

  it("reads Commons recordings with their MP3 copy", () => {
    const page = (license: string, duration: number) => ({
      pageid: 11,
      title: "File:Symphony_11.flac",
      videoinfo: [
        {
          mime: "audio/x-flac",
          url: "https://upload.wikimedia.org/a/Symphony_11.flac",
          duration,
          descriptionurl: "https://commons.wikimedia.org/wiki/File:Symphony_11.flac",
          derivatives: [
            { type: 'audio/ogg; codecs="vorbis"', src: "https://upload.wikimedia.org/t/Symphony_11.flac.ogg" },
            { type: "audio/mpeg", src: "https://upload.wikimedia.org/t/Symphony_11.flac.mp3" },
          ],
          extmetadata: { LicenseShortName: { value: license }, Artist: { value: "Musopen" }, ObjectName: { value: "Symphony 11" } },
        },
      ],
    });
    const found = wikimediaAudioCandidate(page("Public domain", 300.5), 0)!;
    expect(found).toMatchObject({ id: "wikimedia:11", kind: "audio", license: "PD", duration_us: 300_500_000 });
    expect(found.download_url.endsWith("Symphony_11.flac.mp3")).toBe(true);
    expect(wikimediaAudioCandidate(page("CC BY-SA 4.0", 300), 0)).toBeNull();
    expect(wikimediaAudioCandidate(page("Public domain", 30), 0)).toBeNull();
  });
});

describe("loudness", () => {
  const tone = (amplitude: number, seconds = 3, rate = 48000) => {
    const out = new Float32Array(seconds * rate);
    for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 997 * i) / rate);
    return out;
  };

  it("measures a 1 kHz tone as BS.1770 defines it", () => {
    // A full-scale 997 Hz sine in one channel is -3.01 LUFS; at -20 dBFS in both, -20.
    expect(integratedLoudness([tone(1), new Float32Array(3 * 48000)])!).toBeCloseTo(-3.01, 1);
    expect(integratedLoudness([tone(0.1), tone(0.1)])!).toBeCloseTo(-20, 1);
  });

  it("gates silence and refuses what is too short", () => {
    const quietThenLoud = new Float32Array(6 * 48000);
    quietThenLoud.set(tone(0.1), 3 * 48000);
    // The silent half is gated out; only the blocks across the edge pull it a little down.
    expect(integratedLoudness([quietThenLoud, quietThenLoud])!).toBeCloseTo(-20, 0);
    expect(integratedLoudness([new Float32Array(48000)])).toBeNull();
    expect(integratedLoudness([tone(0.1, 0.3)])).toBeNull();
  });
});

describe("music jobs", () => {
  it("plans the moods with the model", async () => {
    const answer = { chapters: [{ chapter: 1, mood: "dark", style: "orchestral" }] };
    const chain = { generate: async () => [JSON.stringify(answer), "fake"] } as unknown as LlmChain;
    const handlers = musicHandlers(chain, { usable: () => ({ sources: [], skipped: {} }) }, new SearchCache(new MemoryStore()), new MemoryStore(), fetch, () => "p");
    const result = await handlers["music.plan"]!(ctx({ language: "en", topic: { title: "Fall" }, chapters: [{ id: "c1", title: "Siege", text: "The walls fell." }] }));
    expect(result).toEqual({ chapters: [{ chapter_id: "c1", mood: "dark", style: "orchestral" }], provider: "fake" });
  });

  it("searches, downloads and measures pieces for the chapters", async () => {
    const calls: string[] = [];
    const store = new MemoryStore();
    const found = [piece("wikimedia:11", 300), piece("wikimedia:14", 1000, { license: "CC-BY-4.0" }), piece("wikimedia:15", 200, { license: "CC-BY-SA-4.0" })];
    const fetchFn = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } })) as unknown as typeof fetch;
    const handlers = musicHandlers(
      { generate: async () => ["{}", "x"] } as unknown as LlmChain,
      { usable: () => ({ sources: [[commons(found, calls), null]], skipped: {} }) },
      new SearchCache(store),
      store,
      fetchFn,
      () => "p",
      async () => -21.5,
    );
    const params = {
      directory: "/proj",
      per_chapter: 3,
      chapters: [
        { id: "c1", mood: "epic", style: "orchestral", duration_us: 400 * S },
        { id: "c2", mood: "epic", style: "orchestral", duration_us: 100 * S },
      ],
    };
    const result = (await handlers["music.search"]!(ctx(params))) as { items: { id: string; candidates: MediaCandidate[]; tracks: { candidate_id: string; path: string; loudness_lufs: number }[] }[] };
    const [c1, c2] = result.items;
    // The share-alike piece is out; two pieces cover 400 s.
    expect(c1!.tracks.map((t) => t.candidate_id)).toEqual(["wikimedia:11", "wikimedia:14"]);
    expect(c1!.tracks[0]).toMatchObject({ path: "media/wikimedia_11.mp3", kind: "audio", loudness_lufs: -21.5 });
    expect(await store.get("media", mediaKey("p", "media/wikimedia_11.mp3"))).toBeTruthy();
    // Pieces are not repeated in the next chapter while there are others… here there are none.
    expect(c2!.tracks.map((t) => t.candidate_id)).toEqual(["wikimedia:11"]);
    expect(c1!.candidates.map((c) => c.id)).toEqual(["wikimedia:11", "wikimedia:14"]);
    // Every query of the mood was asked once; the second chapter is served from the cache.
    expect(calls).toEqual(queriesFor("wikimedia", "epic", "orchestral").map((q) => `audio:${q}`));

    const download = await handlers["music.download"]!(ctx({ directory: "/proj", candidate: found[1], slot: 0 }));
    expect(download).toMatchObject({ path: "media/wikimedia_14.mp3", loudness_lufs: -21.5 });
  });
});

describe("music moments", () => {
  it("keeps one swell and one pause, in different scenes, as the engine does", () => {
    const items = [
      { scene: 3, kind: "Swell", anchor: "  the   walls  fell " },
      { scene: 3, kind: "pause", anchor: "same scene" },
      { scene: "1", kind: "pause", anchor: "He died." },
      { scene: 2, kind: "swell", anchor: "second swell" },
      { scene: 9, kind: "pause" },
      { scene: 2, kind: "boom" },
      "junk",
    ];
    expect(cleanMoments(items, ["a", "b", "c"])).toEqual([
      { scene_id: "a", kind: "pause", anchor: "He died." },
      { scene_id: "c", kind: "swell", anchor: "the walls fell" },
    ]);
    expect(cleanMoments([], ["a"])).toEqual([]);
  });
});
