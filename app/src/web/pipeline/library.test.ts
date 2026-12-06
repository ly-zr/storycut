import { describe, expect, it } from "vitest";
import type { JobContext } from "../jobQueue";
import type { PictureOps } from "../render/previewMedia";
import { MemoryStore } from "../storage";
import { ImportStaging, kindOf, libraryHandlers, safeStem } from "./library";
import { mediaKey } from "./media";

/** Test files are "WxH", "WxH@seconds" (videos) or "@seconds" (sounds). */
const ops = {
  async probe(blob: Blob, kind: "image" | "video" | "audio") {
    const [size, seconds] = (await blob.text()).split("@") as [string, string | undefined];
    const [w, h] = size ? (size.split("x").map(Number) as [number, number]) : [0, 0];
    if (kind !== "audio" && !(w && h)) throw new Error("not a picture");
    return { width: kind === "audio" ? null : w, height: kind === "audio" ? null : h, duration_us: seconds ? Number(seconds) * 1e6 : null };
  },
} as PictureOps;

const ctx = (params: Record<string, unknown>): JobContext => ({
  jobId: "j",
  params,
  checkpoint: null,
  signal: new AbortController().signal,
  progress: () => undefined,
  saveCheckpoint: async () => undefined,
});

describe("media.import (web)", () => {
  it("knows file kinds and safe names like the desktop engine", () => {
    expect(kindOf("a.JPG")).toBe("image");
    expect(kindOf("a.mkv")).toBe("video");
    expect(kindOf("a.flac")).toBe("audio");
    expect(kindOf("a.exe")).toBeNull();
    expect(safeStem("Карта 1812 (копия).PNG")).toBe("1812");
    expect(safeStem("my photo.jpeg")).toBe("my_photo");
    expect(safeStem("...")).toBe("file");
  });

  it("stores staged files, reuses the same file and reports bad ones", async () => {
    const store = new MemoryStore();
    const staging = new ImportStaging();
    const run = libraryHandlers(store, ops, staging, (d) => d)["media.import"]!;
    const files = [
      new File(["640x360"], "Old map.png"),
      new File(["1920x1080@12.5"], "clip.mp4"),
      new File(["@30"], "rain.mp3"),
      new File(["junk"], "broken.png"),
      new File(["x"], "virus.exe"),
    ];
    const tokens = files.map((f) => staging.add(f));
    const result = await run(ctx({ directory: "p1", files: [...tokens, "staged:gone"], names: [...files.map((f) => f.name), "lost.png"] }));
    expect(result.items).toEqual([
      { name: "Old map.png", path: "media/own_Old_map.png", kind: "image", width: 640, height: 360, duration_us: null },
      { name: "clip.mp4", path: "media/own_clip.mp4", kind: "video", width: 1920, height: 1080, duration_us: 12_500_000 },
      { name: "rain.mp3", path: "media/own_rain.mp3", kind: "audio", width: null, height: null, duration_us: 30_000_000 },
      { name: "broken.png", error: "not a readable picture: Error: not a picture" },
      { name: "virus.exe", error: "unsupported file type: .exe" },
      { name: "lost.png", error: "the file is no longer available: import it again" },
    ]);
    expect(await store.get<Blob>("media", mediaKey("p1", "media/own_Old_map.png"))).toBeInstanceOf(Blob);

    // The same file again is reused; another file with the same name gets its own.
    const again = await run(ctx({ directory: "p1", files: [staging.add(new File(["640x360"], "Old map.png"))], names: ["Old map.png"] }));
    expect((again.items as { path: string }[])[0]!.path).toBe("media/own_Old_map.png");
    const other = await run(ctx({ directory: "p1", files: [staging.add(new File(["800x600"], "Old map.png"))], names: ["Old map.png"] }));
    expect((other.items as { path: string }[])[0]!.path).toBe("media/own_Old_map-2.png");
  });
});
