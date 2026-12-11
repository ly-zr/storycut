import { describe, expect, it, vi } from "vitest";
import type { JobContext } from "../jobQueue";
import { mediaKey } from "../pipeline/media";
import { MemoryStore } from "../storage";
import { proxyHandler, proxyName, thumbHeight, thumbnail, waveform, type PictureOps } from "./previewMedia";

function fakeOps(): PictureOps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    resize: vi.fn(async (blob: Blob, maxW: number, maxH: number) => {
      calls.push(`resize ${maxW}x${maxH}`);
      const [w, h] = (await blob.text()).split("x").map(Number) as [number, number];
      return { jpeg: new Blob([`jpeg ${Math.min(w, maxW)}`]), width: w, height: h };
    }),
    videoFrame: vi.fn(async (_blob: Blob, atUs: number, height: number) => {
      calls.push(`frame ${atUs} ${height}`);
      return new Blob([`frame ${atUs}`]);
    }),
    decodeAudio: vi.fn(async () => {
      calls.push("decode");
      return { samples: new Float32Array([0, 0, 1, 1]), sampleRate: 200 };
    }),
    probe: vi.fn(async (blob: Blob, kind: "image" | "video" | "audio") => {
      calls.push(`probe ${kind}`);
      // Test files are "WxH" or "WxH@seconds" (videos) or "@seconds" (sounds).
      const [size, seconds] = (await blob.text()).split("@") as [string, string | undefined];
      const [w, h] = size ? (size.split("x").map(Number) as [number, number]) : [null, null];
      if (kind !== "audio" && !(w && h)) throw new Error("not a picture");
      return { width: kind === "audio" ? null : w, height: kind === "audio" ? null : h, duration_us: seconds ? Number(seconds) * 1e6 : null };
    }),
  };
}

const ctx = (params: Record<string, unknown>): JobContext => ({
  jobId: "j",
  params,
  checkpoint: null,
  signal: new AbortController().signal,
  progress: () => undefined,
  saveCheckpoint: async () => undefined,
});

describe("web preview media", () => {
  it("names proxies and thumbnail heights like the engine", () => {
    expect(proxyName("media/wikimedia_12.tif", "jpg")).toMatch(/^proxies\/wikimedia_12-[0-9a-f]{8}\.jpg$/);
    expect(thumbHeight(36)).toBe(48);
    expect(thumbHeight(72)).toBe(72);
    expect(thumbHeight(500)).toBe(144);
  });

  it("caches thumbnails and waveforms in browser storage", async () => {
    const store = new MemoryStore();
    const ops = fakeOps();
    await store.put("media", mediaKey("p", "media/a.jpg"), new Blob(["2000x1000"]));
    await store.put("media", mediaKey("p", "media/v.mp4"), new Blob(["video"]));
    await store.put("media", mediaKey("p", "voice/x.mp3"), new Blob(["audio"]));
    await thumbnail(store, ops, "p", "media/a.jpg", "image", 0, 60);
    await thumbnail(store, ops, "p", "media/a.jpg", "image", 0, 60);
    expect(await (await thumbnail(store, ops, "p", "media/v.mp4", "video", 1_700_000, 72)).text()).toBe("frame 1500000");
    const wave = await waveform(store, ops, "p", "voice/x.mp3");
    expect([...wave.peaks]).toEqual([0, 255]);
    expect([...(await waveform(store, ops, "p", "voice/x.mp3")).peaks]).toEqual([0, 255]);
    expect(ops.calls).toEqual(["resize 288x72", "frame 1500000 72", "decode"]);
    await expect(thumbnail(store, ops, "p", "../x.jpg", "image", 0, 60)).rejects.toThrow();
  });

  it("makes proxies of big or unusual pictures only", async () => {
    const store = new MemoryStore();
    const ops = fakeOps();
    await store.put("media", mediaKey("p", "media/big.jpg"), new Blob(["3000x2000"]));
    await store.put("media", mediaKey("p", "media/small.png"), new Blob(["800x600"]));
    await store.put("media", mediaKey("p", "media/scan.tif"), new Blob(["800x600"]));
    const handler = proxyHandler(store, ops, (d) => d);
    const result = (await handler(
      ctx({
        directory: "p",
        assets: [
          { id: "a", kind: "image", path: "media/big.jpg", width: 3000, height: 2000 },
          { id: "b", kind: "image", path: "media/small.png", width: 800, height: 600 },
          { id: "c", kind: "image", path: "media/scan.tif" },
          { id: "d", kind: "video", path: "media/v.mp4" },
          { id: "e", kind: "image", path: "media/missing.jpg" },
        ],
      }),
    )) as { proxies: Record<string, string | null>; errors: Record<string, string> };
    expect(result.proxies.a).toBe(proxyName("media/big.jpg", "jpg"));
    expect(result.proxies.b).toBeNull();
    expect(result.proxies.c).toBe(proxyName("media/scan.tif", "jpg"));
    expect(result.proxies.d).toBeNull();
    expect(Object.keys(result.errors)).toEqual(["e"]);
    expect(await (await store.get<Blob>("media", mediaKey("p", result.proxies.a!)))!.text()).toBe("jpeg 1280");
  });
});
