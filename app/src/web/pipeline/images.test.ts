import { describe, expect, it } from "vitest";
import type { JobContext } from "../jobQueue";
import { ProviderError } from "../providers/llm";
import { CF_KLEIN, CloudflareWorkerProvider, PollinationsProvider, pictureUrl } from "../providers/image";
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

  it("makes pictures through the user's StoryCut Worker", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const worker = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), init });
      const auth = new Headers(init.headers).get("Authorization");
      if (auth !== "Bearer secret") return new Response(JSON.stringify({ kind: "auth", error: "wrong or missing token" }), { status: 401 });
      if (String(input).endsWith("/health")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (JSON.parse(String(init.body)).prompt === "spent") return new Response(JSON.stringify({ kind: "quota", error: "neurons" }), { status: 429 });
      return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
    }) as typeof fetch;
    const cuts: number[][] = [];
    const provider = new CloudflareWorkerProvider(worker, async (blob, w, h) => {
      cuts.push([blob.size, w, h]);
      return new Blob([blob], { type: "image/png" });
    });
    const options = { base_url: "https://storycut-flux.me.workers.dev/", key: "secret" };
    expect((await provider.health(options)).ok).toBe(true);
    const picture = await provider.generate("A ship", 4, { ...options, model: CF_KLEIN });
    expect(calls.at(-1)!.url).toBe("https://storycut-flux.me.workers.dev/image");
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toMatchObject({ model: CF_KLEIN, seed: 4, width: 1344, height: 768 });
    expect(picture).toMatchObject({ extension: "png", model: "flux-2-klein-4b", width: 1344 });
    expect(cuts).toEqual([[JPEG.length, 1344, 768]]);
    await expect(provider.generate("spent", 1, options)).rejects.toMatchObject({ kind: "quota" });
    await expect(provider.health({ ...options, key: "nope" })).rejects.toMatchObject({ kind: "auth" });
    await expect(provider.health({ key: "secret" })).rejects.toMatchObject({ kind: "bad_request" });
    await expect(provider.health({ base_url: "http://w.example", key: "secret" })).rejects.toMatchObject({ kind: "bad_request" });
  });

  it("uses the generator a job names", async () => {
    const store = new MemoryStore();
    const provider = new PollinationsProvider(fakeFetch());
    const picked: string[] = [];
    const handler = imageHandlers(
      { active: () => null, pick: (id, model) => (picked.push(`${id}/${model}`), [provider, { model }]) },
      store,
      () => "p1",
    )["image.generate"]!;
    await handler(ctx({ directory: "browser://p1", scenes: [{ id: "s1", prompt: "A ship" }], provider: "pollinations", model: "flux" }));
    expect(picked).toEqual(["pollinations/flux"]);
  });
});
