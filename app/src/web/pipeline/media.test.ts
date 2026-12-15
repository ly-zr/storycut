import { describe, expect, it } from "vitest";
import type { MediaCandidate } from "../../engine/types";
import { ProviderError } from "../providers/llm";
import { archiveCandidate, europeana, europeanaCandidate, licenseFromUrl, metCandidate, nasaCandidate, normalizeLicense, pexelsPhoto, smithsonian, smithsonianCandidate, smithsonianName, wikimediaCandidate, type MediaProvider } from "../providers/media";
import { MemoryStore } from "../storage";
import { download, fileStem, fitsScene, kindsFor, mediaKey, SceneSearch, score, SearchCache, usable } from "./media";

const candidate = (patch: Partial<MediaCandidate>): MediaCandidate => ({
  id: "wikimedia:1",
  provider: "wikimedia",
  kind: "image",
  title: "",
  page_url: "https://commons.wikimedia.org/wiki/File:A.jpg",
  thumb_url: "https://upload.wikimedia.org/a.jpg",
  download_url: "https://upload.wikimedia.org/a.jpg",
  width: 1920,
  height: 1080,
  duration_us: null,
  author: "",
  license: "PD",
  license_url: null,
  attribution: "",
  rank: 0,
  ...patch,
});

function provider(id: string, results: MediaCandidate[] | ProviderError, calls: string[] = []): MediaProvider {
  return {
    info: {
      id,
      category: "media",
      mode: "free_api",
      name: id,
      license: id,
      needs_key: false,
      key_url: null,
      vram_mb: null,
      languages: null,
      default_model: null,
    },
    kinds: ["image", "video"],
    async search(request) {
      calls.push(`${id}:${request.kind}:${request.query}`);
      if (results instanceof ProviderError) throw results;
      return results;
    },
    async health() {
      return { ok: true, message: "", models: [] };
    },
  };
}

describe("media licenses", () => {
  it("normalizes license names like the Python engine", () => {
    expect(normalizeLicense("CC BY-SA 4.0")).toBe("CC-BY-SA-4.0");
    expect(normalizeLicense("Public domain")).toBe("PD");
    expect(normalizeLicense("PD-old")).toBe("PD");
    expect(normalizeLicense("CC0")).toBe("CC0");
    expect(normalizeLicense("")).toBe("unknown");
  });
});

describe("media providers", () => {
  it("reads a Wikimedia page", () => {
    const c = wikimediaCandidate(
      {
        pageid: 42,
        title: "File:Hagia Sophia.jpg",
        imageinfo: [
          {
            mime: "image/jpeg",
            thumburl: "https://upload.wikimedia.org/thumb/a/ab/H.jpg/2560px-H.jpg",
            thumbwidth: 2560,
            thumbheight: 1440,
            descriptionurl: "https://commons.wikimedia.org/wiki/File:H.jpg",
            extmetadata: {
              LicenseShortName: { value: "CC BY-SA 3.0" },
              Artist: { value: '<a href="x">Jane &amp; Co</a>' },
            },
          },
        ],
      },
      0,
    )!;
    expect(c.id).toBe("wikimedia:42");
    expect(c.title).toBe("Hagia Sophia");
    expect(c.author).toBe("Jane & Co");
    expect(c.license).toBe("CC-BY-SA-3.0");
    expect(c.thumb_url).toContain("/330px-");
    expect(c.attribution).toBe('"Hagia Sophia" by Jane & Co, CC-BY-SA-3.0, via Wikimedia Commons, https://commons.wikimedia.org/wiki/File:H.jpg');
  });

  it("scales a Pexels photo to 2560 px with Python rounding", () => {
    const c = pexelsPhoto({ id: 7, width: 5120, height: 3415, src: { original: "https://images.pexels.com/7.jpg" } }, 2)!;
    expect(c.width).toBe(2560);
    expect(c.height).toBe(1708); // 1707.5 → even neighbour
    expect(c.download_url).toBe("https://images.pexels.com/7.jpg?auto=compress&cs=tinysrgb&w=2560");
  });
});

describe("media search", () => {
  it("prefers landscape, large and public domain pictures", () => {
    const args = { queryIndex: 0, sourceIndex: 0, preferred: "image" as const };
    expect(score(candidate({}), args)).toBeGreaterThan(score(candidate({ width: 800, height: 1200, license: "CC-BY-4.0" }), args));
  });

  it("asks sources in order until a scene has enough candidates, and caches answers", async () => {
    const calls: string[] = [];
    const store = new MemoryStore();
    const first = provider("wikimedia", [candidate({ id: "a" }), candidate({ id: "b" })], calls);
    const second = provider("pexels", [candidate({ id: "c", provider: "pexels" })], calls);
    const list = { usable: () => ({ sources: [[first, null], [second, null]] as [MediaProvider, null][], skipped: {} }) };
    const scene = { id: "s1", queries: ["castle"], shot_type: "archive_photo", avoid: [], describe: [] };

    const found = await new SceneSearch(list, new SearchCache(store)).find(scene, 2);
    expect(found.map((c) => c.id)).toEqual(["a", "b"]);
    expect(calls).toEqual(["wikimedia:image:castle"]);

    await new SceneSearch(list, new SearchCache(store)).find(scene, 2);
    expect(calls).toHaveLength(1);
  });

  it("explains an empty result by the failing sources", async () => {
    const failing = provider("pexels", new ProviderError("pexels", "auth", "bad key"));
    const list = { usable: () => ({ sources: [[failing, "k"]] as [MediaProvider, string][], skipped: {} }) };
    const search = new SceneSearch(list, new SearchCache(new MemoryStore()));
    await expect(search.find({ id: "s", queries: ["x"], shot_type: "archive_photo", avoid: [], describe: [] }, 3)).rejects.toThrow(/pexels: auth/);
    expect(search.failed.pexels).toMatch(/^auth/);
  });

  it("puts a named thing's own pictures first and drops stock pictures of something else", async () => {
    const page = (pageid: number, name: string) => ({
      pageid,
      index: pageid,
      title: `File:${name}`,
      imageinfo: [
        {
          mime: "image/jpeg",
          url: `https://upload.wikimedia.org/${name}`,
          thumburl: `https://upload.wikimedia.org/thumb/2560px-${name}`,
          thumbwidth: 2560,
          thumbheight: 1440,
          descriptionurl: `https://commons.wikimedia.org/wiki/File:${name}`,
          extmetadata: { LicenseShortName: { value: "Public domain" }, ObjectName: { value: name } },
        },
      ],
    });
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const p = url.searchParams;
      let body: unknown;
      if (url.host === "www.wikidata.org") {
        body =
          p.get("action") === "wbsearchentities"
            ? { search: [{ id: "Q1048", label: "Julius Caesar" }] }
            : { entities: { Q1048: { claims: { P18: [{ mainsnak: { datavalue: { value: "Caesar bust.jpg" } } }], P373: [{ mainsnak: { datavalue: { value: "Julius Caesar" } } }] } } } };
      } else if (p.has("titles")) body = { query: { pages: [page(7, "Caesar bust.jpg")] } };
      else body = { query: { pages: [page(8, "Caesar coin.jpg")] } };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const stock = provider("pexels", [
      candidate({ id: "pexels:1", provider: "pexels", title: "Statue of Liberty in New York" }),
      candidate({ id: "pexels:2", provider: "pexels", title: "Bronze statue of Julius Caesar" }),
    ]);
    const list = { usable: () => ({ sources: [[stock, null]] as [MediaProvider, null][], skipped: {} }) };
    const search = new SceneSearch(list, new SearchCache(new MemoryStore()), undefined, null, fetchFn);
    const found = await search.find({ id: "s", queries: ["monument to Caesar"], shot_type: "archive_photo", avoid: [], describe: [], entities: ["Julius Caesar"] }, 3);
    const ids = found.map((c) => c.id);
    expect(ids.slice(0, 2)).toEqual(["wikimedia:7", "wikimedia:8"]);
    expect(ids).toContain("pexels:2");
    expect(ids).not.toContain("pexels:1");
  });
});

describe("media download", () => {
  it("stores the file once under the project and checks its type", async () => {
    const store = new MemoryStore();
    let fetches = 0;
    const fetchFn = (async () => {
      fetches++;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } });
    }) as typeof fetch;
    const c = candidate({ id: "wikimedia:9" });
    const asset = await download(fetchFn, store, "p1", c);
    expect(asset.path).toBe(`media/${fileStem(c.id)}.jpg`);
    expect((await store.get<Blob>("media", mediaKey("p1", asset.path)))?.size).toBe(3);
    await download(fetchFn, store, "p1", c);
    expect(fetches).toBe(1);

    const html = (async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    await expect(download(html, store, "p1", candidate({ id: "other" }))).rejects.toThrow(/unexpected file type/);
  });
});

describe("archives of ADR 0047", () => {
  it("reads a NASA item with its large copy", () => {
    const item = {
      data: [{ media_type: "image", nasa_id: "as11", title: "Moon", center: "JSC" }],
      links: [
        { href: "https://images-assets.nasa.gov/image/as11/as11~thumb.jpg", render: "image", width: 640, height: 480 },
        { href: "https://images-assets.nasa.gov/image/as11/as11~large.jpg", render: "image", width: 1920, height: 1440 },
      ],
    };
    const moon = nasaCandidate(item, 0)!;
    expect(moon.id).toBe("nasa:as11");
    expect(moon.download_url).toMatch(/~large\.jpg$/);
    expect([moon.width, moon.height, moon.license, moon.author]).toEqual([1920, 1440, "PD", "NASA/JSC"]);
    expect(nasaCandidate({ data: [{ media_type: "video", nasa_id: "v" }], links: [] }, 0)).toBeNull();
  });

  it("reads a Europeana item and hides the key", async () => {
    const pd = "http://creativecommons.org/publicdomain/mark/1.0/";
    const item = {
      id: "/2048128/df_lb_1",
      title: ["Edinburgh Castle"],
      year: ["1872"],
      dcCreator: ["http://data.europeana.eu/agent/1", "Wilson, George Washington"],
      dataProvider: ["SLUB Dresden"],
      rights: [pd],
      edmIsShownBy: ["http://fotothek.example.org/df_lb_1.jpg"],
      edmPreview: ["https://api.europeana.eu/thumbnail/v2/url.json?uri=x"],
    };
    const castle = europeanaCandidate(item, 0)!;
    expect([castle.id, castle.license, castle.title, castle.author, castle.width]).toEqual(["europeana:2048128/df_lb_1", "PD", "Edinburgh Castle (1872)", "Wilson, George Washington", 0]);
    expect(castle.download_url).toBe("http://fotothek.example.org/df_lb_1.jpg");
    expect(castle.attribution).toContain("SLUB Dresden via Europeana");
    expect(europeanaCandidate(item, 0, true)!.download_url).toBe("https://fotothek.example.org/df_lb_1.jpg");
    expect(europeanaCandidate({ ...item, rights: ["http://creativecommons.org/licenses/by-nc/4.0/"] }, 0)).toBeNull();
    expect(europeanaCandidate({ ...item, edmIsShownBy: [] }, 0)).toBeNull();

    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url.includes("wskey=bad")) return new Response(JSON.stringify({ apikey: "bad", success: false }), { status: 401 });
      return new Response(JSON.stringify({ items: [item] }), { status: 200 });
    }) as typeof fetch;
    const provider = europeana(fetchFn);
    const found = await provider.search({ query: "castle", kind: "image", limit: 20 }, "eu-key");
    expect(found.map((c) => c.download_url)).toEqual(["https://fotothek.example.org/df_lb_1.jpg"]);
    const params = new URL(urls[0]!).searchParams;
    expect(params.getAll("qf")).toEqual(["TYPE:IMAGE", "IMAGE_SIZE:large", "IMAGE_SIZE:extra_large", "MIME_TYPE:image/jpeg", "MIME_TYPE:image/png"]);
    expect(params.get("reusability")).toBe("open");
    await expect(provider.search({ query: "x", kind: "image", limit: 5 }, null)).rejects.toThrow(/no_key/);
    const refused = await provider.search({ query: "x", kind: "image", limit: 5 }, "bad").catch((e: unknown) => String(e));
    expect(refused).toMatch(/auth/);
    expect(refused).not.toMatch(/bad"/);
  });

  it("reads a Smithsonian object with a CC0 picture and hides the key", async () => {
    const row = (idsId = "NPG-NPG_77_99", access = "CC0") => ({
      id: "ld1-1",
      title: "Napoleon Sarony <I>Self-Portrait</I>",
      url: "edanmdm:npg_NPG.77.99",
      content: {
        freetext: {
          date: [{ label: "Date", content: "c. 1874" }],
          name: [
            { label: "Sitter", content: "Someone Else" },
            { label: "Artist", content: "Napoleon Sarony, 9 Mar 1821 - 9 Nov 1896" },
          ],
        },
        descriptiveNonRepeating: {
          record_ID: "npg_NPG.77.99",
          data_source: "National Portrait Gallery",
          record_link: "https://npg.si.edu/object/npg_NPG.77.99",
          online_media: { media: [{ type: "Images", idsId, usage: { access }, width: 5705, height: 7360 }] },
        },
      },
    });
    const found = smithsonianCandidate(row(), 0)!;
    expect([found.id, found.license, found.title, found.author, found.width, found.height]).toEqual([
      "smithsonian:npg_NPG.77.99", "CC0", "Napoleon Sarony Self-Portrait (c. 1874)", "Napoleon Sarony", 1984, 2560,
    ]);
    expect(found.download_url).toBe("https://ids.si.edu/ids/deliveryService?id=NPG-NPG_77_99&max=2560");
    expect(found.attribution).toContain("National Portrait Gallery, Smithsonian Institution");
    expect(smithsonianCandidate(row("NPG-1", "usage conditions apply"), 0)).toBeNull();
    expect(smithsonianCandidate(row("bad id/../x"), 0)).toBeNull();
    expect(["Allen Carter Redwood, American, 1844 - 1922", "Luxton, J", "Barbelle 1888-1957"].map(smithsonianName)).toEqual([
      "Allen Carter Redwood", "Luxton, J", "Barbelle",
    ]);

    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      if (url.includes("api_key=bad")) return new Response(JSON.stringify({ error: { code: "API_KEY_INVALID", key: "bad" } }), { status: 403 });
      return new Response(JSON.stringify({ response: { rows: [row()] } }), { status: 200 });
    }) as typeof fetch;
    const provider = smithsonian(fetchFn);
    expect(await provider.search({ query: "Sarony", kind: "image", limit: 20 }, "si-key")).toHaveLength(1);
    expect(new URL(urls[0]!).searchParams.get("q")).toBe('(Sarony) AND online_media_type:"Images" AND media_usage:"CC0"');
    await expect(provider.search({ query: "x", kind: "image", limit: 5 }, null)).rejects.toThrow(/no_key/);
    const refused = await provider.search({ query: "x", kind: "image", limit: 5 }, "bad").catch((e: unknown) => String(e));
    expect(refused).toMatch(/auth/);
    expect(refused).not.toMatch(/"bad"/);
  });

  it("reads an Internet Archive item: license from its URL, largest original picture", () => {
    expect(licenseFromUrl("http://creativecommons.org/licenses/by-sa/2.0/")).toBe("CC-BY-SA-2.0");
    expect(licenseFromUrl("https://creativecommons.org/publicdomain/zero/1.0/")).toBe("CC0");
    expect(licenseFromUrl("http://creativecommons.org/publicdomain/mark/1.0/")).toBe("PD");
    const by = "http://creativecommons.org/licenses/by/4.0/";
    const item = {
      metadata: { identifier: "GIB1", title: "Bolton Castle", creator: ["Gibson, Adrian"], date: "n/a", licenseurl: by },
      files: [
        { name: "__ia_thumb.jpg", source: "original", size: "90000" },
        { name: "small.jpg", source: "original", size: "2000" },
        { name: "GIB 1's.JPG", source: "original", size: "302494" },
      ],
    };
    const castle = archiveCandidate(item, 0)!;
    expect([castle.id, castle.license, castle.title, castle.author, castle.width]).toEqual(["internet_archive:GIB1", "CC-BY-4.0", "Bolton Castle", "Gibson, Adrian", 0]);
    expect(castle.download_url).toBe("https://archive.org/download/GIB1/GIB%201%27s.JPG");
    expect(archiveCandidate({ ...item, metadata: { ...item.metadata, licenseurl: "https://creativecommons.org/licenses/by-nc/4.0/" } }, 0)).toBeNull();
  });

  it("picks the H.264 copy of an archive film with its length", () => {
    const film = {
      metadata: { identifier: "Newsreel1936", title: "Newsreel", licenseurl: "http://creativecommons.org/publicdomain/mark/1.0/" },
      files: [
        { name: "Newsreel1936.mpeg", source: "original", format: "MPEG2" },
        { name: "Newsreel1936_512kb.mp4", source: "derivative", format: "512Kb MPEG4" },
        { name: "Newsreel1936.ia.mp4", source: "derivative", format: "h.264 IA", length: "9:30" },
      ],
    };
    const found = archiveCandidate(film, 0, "video")!;
    expect([found.kind, found.license, found.duration_us]).toEqual(["video", "PD", 570_000_000]);
    expect(found.download_url).toMatch(/Newsreel1936\.ia\.mp4$/);
  });

  it("keeps only public-domain Met objects, with an unknown size", () => {
    const obj = { objectID: 1, isPublicDomain: true, primaryImage: "https://images.metmuseum.org/a.jpg", title: "Socrates", objectDate: "1787" };
    const socrates = metCandidate(obj, 0)!;
    expect([socrates.id, socrates.license, socrates.title, socrates.width]).toEqual(["met:1", "CC0", "Socrates (1787)", 0]);
    expect(usable(socrates)).toBe(true);
    expect(score(socrates, { queryIndex: 0, sourceIndex: 0, preferred: "image" })).toBe(5);
    expect(metCandidate({ ...obj, isPublicDomain: false }, 0)).toBeNull();
  });
});

describe("media preference", () => {
  it("looks for video first unless the shot is a still by nature (same as Python kinds_for)", () => {
    expect(kindsFor("archive_photo", "video")).toEqual(["video", "image"]);
    expect(kindsFor("painting", "video")).toEqual(["image"]);
    expect(kindsFor("map", "video")).toEqual(["image"]);
    expect(kindsFor("archive_photo", "mixed")).toEqual(["image"]);
    expect(kindsFor("footage")).toEqual(["video", "image"]);
    expect(kindsFor("footage", "photo")).toEqual(["image", "video"]);
    expect(kindsFor("archive_photo", "photo")).toEqual(["image"]);
  });
});

describe("unfitting candidates", () => {
  it("drops what CLIP sees as unrelated or far behind the best", () => {
    expect(fitsScene(0.3, 0.31)).toBe(true);
    expect(fitsScene(0.18, 0.19)).toBe(false);
    expect(fitsScene(0.23, 0.31)).toBe(false);
  });
});
