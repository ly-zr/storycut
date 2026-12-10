import { describe, expect, it } from "vitest";
import type { Clip, Project, Track, TrackKind } from "../engine/types";
import { assetName, issuesOf, licenseClass, licenseReport, licenseUrl, normalizeLicense, OWN_WORK, problemCount, projectLicenses, withOrigin } from "./licenses";
import { creditLine } from "./youtube";

const S = 1_000_000;

function clip(id: string, asset: string, start: number): Clip {
  return {
    id,
    asset_id: asset,
    template_id: null,
    start_us: start * S,
    in_us: 0,
    out_us: 5 * S,
    speed: 1,
    transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
    motion: null,
    opacity: 1,
    fade_in_us: 0,
    fade_out_us: 0,
    filters: [],
    transition_in: null,
    audio: null,
    params: {},
  };
}

const track = (kind: TrackKind, clips: Clip[]): Track => ({ id: `t_${kind}`, kind, name: kind, muted: false, locked: false, hidden: false, volume_db: 0, clips });

const origin = (fields: Record<string, unknown>) => ({ type: "archive", provider: "wikimedia", url: "https://x", author: "Ann", license: null, attribution: null, prompt: null, seed: null, model: null, ...fields });

function project(): Project {
  return {
    title: "Siege",
    language: "ru",
    assets: {
      pd: { kind: "image", path: "media/pd.jpg", origin: origin({ license: "PD", attribution: '"Old map", PD, via Wikimedia Commons' }) },
      sa: { kind: "image", path: "media/sa.jpg", origin: origin({ license: "CC-BY-SA-4.0" }) },
      nc: { kind: "image", path: "media/nc.jpg", origin: origin({ license: "CC BY-NC 2.0" }) },
      mine: { kind: "image", path: "media/mine.png", origin: origin({ type: "user", provider: null, url: null, author: null }) },
      song: { kind: "audio", path: "media/song.mp3", origin: origin({ license: "CC-BY-SA-3.0" }) },
      boom: { kind: "audio", path: "media/boom.wav", origin: origin({ provider: "freesound", license: "CC0" }) },
      voice: { kind: "audio", path: "voice/1.wav", origin: origin({ type: "generated", provider: "edge" }) },
      spare: { kind: "image", path: "media/spare.jpg", origin: origin({ license: "CC0" }) },
      es: { kind: "image", path: "media/es.jpg", origin: origin({ type: "stock", provider: "pexels", license: "Pexels" }) },
    },
    timeline: {
      duration_us: 100 * S,
      markers: [],
      tracks: [
        track("main_video", [clip("c2", "sa", 20), clip("c1", "pd", 0), clip("c3", "nc", 40), clip("c5", "pd", 60)]),
        track("overlay_video", [clip("c4", "mine", 30)]),
        track("music", [clip("m1", "song", 0)]),
        track("sfx", [clip("s1", "boom", 10)]),
        track("voice", [clip("v1", "voice", 0)]),
      ],
    },
    variants: { es: { timeline: { duration_us: 100 * S, markers: [], tracks: [track("main_video", [clip("e1", "es", 5)]), track("voice", [])] } } },
  } as unknown as Project;
}

describe("licenses", () => {
  it("normalizes and classifies licenses", () => {
    expect(normalizeLicense("CC BY-SA 4.0")).toBe("CC-BY-SA-4.0");
    expect(normalizeLicense("  Pexels ")).toBe("Pexels");
    expect(licenseClass({ type: "archive", license: "CC0-1.0" })).toBe("free");
    expect(licenseClass({ type: "archive", license: "PD-old" })).toBe("free");
    expect(licenseClass({ type: "archive", license: "CC-BY-4.0" })).toBe("attribution");
    expect(licenseClass({ type: "archive", license: "CC-BY-SA-2.0" })).toBe("share_alike");
    expect(licenseClass({ type: "archive", license: "CC-BY-NC-SA-3.0" })).toBe("noncommercial");
    expect(licenseClass({ type: "archive", license: "CC-BY-ND-4.0" })).toBe("no_derivatives");
    expect(licenseClass({ type: "stock", license: "Pixabay" })).toBe("stock");
    expect(licenseClass({ type: "generated", license: "ComfyUI" })).toBe("generated");
    expect(licenseClass({ type: "manual_ai", license: "ChatGPT terms" })).toBe("manual_ai");
    expect(licenseClass({ type: "user", license: null })).toBe("user");
    expect(licenseClass({ type: "user", license: OWN_WORK })).toBe("own");
    expect(licenseClass({ type: "user", license: "CC-BY-4.0" })).toBe("attribution");
    expect(licenseClass({ type: "archive", license: "unknown" })).toBe("unknown");
    expect(licenseClass({ type: "archive", license: null })).toBe("unknown");
  });

  it("links well-known licenses", () => {
    expect(licenseUrl("CC-BY-SA-2.0")).toBe("https://creativecommons.org/licenses/by-sa/2.0/");
    expect(licenseUrl("CC BY 4.0")).toBe("https://creativecommons.org/licenses/by/4.0/");
    expect(licenseUrl("CC0")).toBe("https://creativecommons.org/publicdomain/zero/1.0/");
    expect(licenseUrl("Pexels")).toBe("https://www.pexels.com/license/");
    expect(licenseUrl("PD")).toBeNull();
  });

  it("finds the problems of an asset by how the video uses it", () => {
    const kinds = (o: Record<string, unknown>, use: "pictures" | "music" | "sounds" = "pictures") => issuesOf(origin(o) as never, use).map((i) => i.kind);
    expect(kinds({ license: "CC-BY-NC-4.0" })).toEqual(["noncommercial"]);
    expect(kinds({ license: "CC-BY-SA-4.0" }, "music")).toEqual(["sa_music"]);
    expect(kinds({ license: "CC-BY-SA-4.0" })).toEqual(["share_alike"]);
    expect(kinds({ license: "CC-BY-4.0", author: null })).toEqual(["no_author"]);
    expect(kinds({ license: "CC-BY-4.0", author: null, attribution: "by Bob" })).toEqual([]);
    expect(kinds({ license: "PD", url: null })).toEqual(["no_source"]);
    expect(kinds({ type: "user", license: null, url: null })).toEqual(["unconfirmed"]);
    expect(kinds({ type: "user", license: OWN_WORK, url: null })).toEqual([]);
    expect(kinds({ type: "generated", license: "Generated", url: null })).toEqual([]);
    expect(issuesOf(origin({ license: "CC-BY-NC-4.0" }) as never, "pictures")[0]!.severity).toBe("error");
  });

  it("lists the assets of every version in the order they play", () => {
    const summary = projectLicenses(project());
    expect(summary.entries.map((e) => e.asset_id)).toEqual(["pd", "song", "boom", "sa", "mine", "nc", "es"]);
    const pd = summary.entries[0]!;
    expect(pd).toMatchObject({ uses: 2, first_us: 0, first_clip_id: "c1", use: "pictures", cls: "free", name: "Old map" });
    expect(summary.entries.find((e) => e.asset_id === "es")).toMatchObject({ first_us: null, languages: ["es"], cls: "stock" });
    expect(summary.entries.find((e) => e.asset_id === "song")!.issues.map((i) => i.kind)).toEqual(["sa_music"]);
    // The voice-over is not listed, nor counted as unused; the spare picture is unused.
    expect(summary.unused).toBe(1);
    expect(summary.counts).toMatchObject({ free: 2, share_alike: 2, noncommercial: 1, user: 1, stock: 1 });
    expect(summary.errors).toBe(2); // nc, song
    expect(summary.warnings).toBe(1); // mine
    expect(problemCount(summary)).toBe(3);
  });

  it("names an asset by its credit's title or its file", () => {
    expect(assetName({ path: "media/x/a.jpg", origin: { attribution: '"Battle", CC BY' } })).toBe("Battle");
    expect(assetName({ path: "media\\x\\a.jpg", origin: {} })).toBe("a.jpg");
  });

  it("changes the origin of an asset; the author's own CC BY file is credited", () => {
    const before = project();
    const after = withOrigin(before, "mine", { license: "cc by 4.0", author: " Me ", url: "", attribution: "" });
    const asset = after.assets.mine as { origin: Record<string, unknown> };
    expect(asset.origin).toMatchObject({ type: "user", license: "CC-BY-4.0", author: "Me", url: null, attribution: null });
    expect(before.assets.mine).not.toBe(after.assets.mine);
    expect(creditLine(asset.origin as never)).toBe("Me, CC-BY-4.0");
    expect(creditLine({ type: "user", license: OWN_WORK, author: "Me" })).toBe("");
    expect(withOrigin(before, "missing", { license: "PD" })).toBe(before);
  });

  it("writes a plain-text report", () => {
    const p = project();
    const text = licenseReport(p, projectLicenses(p), (key, vars) => (vars ? `${key}${JSON.stringify(vars)}` : key));
    const lines = text.split("\n");
    expect(lines[0]).toBe('licenses.report.heading{"title":"Siege"}');
    expect(lines).toContain("licenses.use.pictures:");
    expect(lines).toContain("00:00\tOld map · PD · Ann · https://x");
    expect(lines).toContain("es\tes.jpg · Pexels · Ann · https://x · https://www.pexels.com/license/");
    expect(lines).toContain("\t! licenses.issue.noncommercial");
    expect(lines).toContain("\t! licenses.issue.sa_music");
  });
});
