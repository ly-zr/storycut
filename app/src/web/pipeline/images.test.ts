import { describe, expect, it } from "vitest";
import type { JobContext } from "../jobQueue";
import { ProviderError } from "../providers/llm";
import { PollinationsProvider, pictureUrl } from "../providers/image";
import { MemoryStore } from "../storage";
import { fullPrompt, imageHandlers } from "./images";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function fakeFetch(busy = 0, urls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/models")) return new Response(JSON.stringify(["flux", "turbo"]), { status: 200 });
    urls.push(url);
    if (busy > 0) {
      busy -= 1;
      return new Response("busy", { status: 429 });
    }
    return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
  }) as typeof fetch;
}

function ctx(params: Record<string, unknown>): JobContext {
  return {
    jobId: "j",
    params,
    checkpoint: null,
    signal: new AbortController().signal,
    progress: () => undefined,
    saveCheckpoint: async () => undefined,
  };
}

describe("image generation (web)", () => {
  it("builds prompts and urls", () => {
    expect(fullPrompt(" A ship ,", "")).toBe("A ship, documentary film still, highly detailed, natural light, wide 16:9 composition");
    const url = new URL(pictureUrl("https://image.pollinations.ai", "A ship, at sea", 5, "flux"));
    expect(decodeURIComponent(url.pathname)).toBe("/prompt/A ship, at sea");
    expect(url.searchParams.get("seed")).toBe("5");
    expect(url.searchParams.get("private")).toBe("true");
  });

  it("waits out a busy service and refuses non-commercial models", async () => {
    const waits: number[] = [];
    const provider = new PollinationsProvider(fakeFetch(1), async (ms) => void waits.push(ms));
    expect((await provider.health({})).models).toEqual(["flux"]);
    const picture = await provider.generate("A ship", 3, {});
    expect(picture.extension).toBe("jpg");
    expect(waits).toHaveLength(1);
    await expect(provider.generate("x", 1, { model: "turbo" })).rejects.toBeInstanceOf(ProviderError);
  });

  it("stores the picture as the scene's chosen candidate", async () => {
    const store = new MemoryStore();
    const provider = new PollinationsProvider(fakeFetch());
    const handler = imageHandlers({ active: () => [provider, {}] }, store, () => "p1")["image.generate"]!;
    const result = (await handler(ctx({ directory: "browser://p1", scenes: [{ id: "s1", prompt: "A ship", seed: 9 }] }))) as {
      items: { candidates: { provider: string; seed: number; path: string }[]; chosen: { path: string } }[];
    };
    const item = result.items[0]!;
    expect(item.candidates[0]!.provider).toBe("pollinations");
    expect(item.candidates[0]!.seed).toBe(9);
    expect(item.chosen.path).toMatch(/^media\/pollinations_.*\.jpg$/);
    expect(await store.get("media", `p1/${item.chosen.path}`)).toBeInstanceOf(Blob);

    const none = imageHandlers({ active: () => null }, store, () => "p1")["image.generate"]!;
    await expect(none(ctx({ directory: "x", scenes: [{ id: "s1", prompt: "a" }] }))).rejects.toThrow(/Image generation/);
  });
});
