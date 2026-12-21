import { describe, expect, it } from "vitest";
import { KieWorkerProvider } from "./image";
import { SpendMeter } from "../pipeline/images";

const options = { base_url: "https://w.example.workers.dev/", key: "token" };

function fakeWorker(answers: (Record<string, unknown> | Response)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers.shift()!;
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

describe("KieWorkerProvider", () => {
  it("creates a task, waits for it and downloads the picture through the Worker", async () => {
    const worker = fakeWorker([
      { taskId: "t1" },
      { state: "waiting", detail: "generating" },
      { state: "success", urls: ["https://files.example/a.png"] },
      new Response(new Uint8Array([0x89, 0x50, 1]), { status: 200, headers: { "Content-Type": "image/png" } }),
    ]);
    const waits: number[] = [];
    const kie = new KieWorkerProvider(worker.fetchFn, async (ms) => void waits.push(ms));
    const picture = await kie.generate("A ship", 7, { ...options, model: "bytedance/seedream-v4-text-to-image" });
    expect(worker.calls[0]!.url).toBe("https://w.example.workers.dev/kie/task");
    expect(JSON.parse(String(worker.calls[0]!.init.body))).toEqual({
      model: "bytedance/seedream-v4-text-to-image",
      input: { prompt: "A ship", image_size: "landscape_16_9", image_resolution: "1K", max_images: 1, seed: 7 },
    });
    expect((worker.calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer token");
    expect(worker.calls[3]!.url).toBe(`https://w.example.workers.dev/kie/file?url=${encodeURIComponent("https://files.example/a.png")}`);
    expect(waits).toEqual([4000]);
    expect(picture.extension).toBe("png");
    expect(picture.url).toBe("https://files.example/a.png");
  });

  it("reports a failed task and a missing key in the Worker", async () => {
    const failed = new KieWorkerProvider(fakeWorker([{ taskId: "t1" }, { state: "fail", error: "nsfw" }]).fetchFn);
    await expect(failed.generate("A", 1, options)).rejects.toMatchObject({ provider: "kie_image", kind: "bad_response" });
    const noKey = new KieWorkerProvider(
      fakeWorker([new Response(JSON.stringify({ kind: "no_key", error: "no KIE_API_KEY" }), { status: 500 })]).fetchFn,
    );
    await expect(noKey.balanceUsd(options)).rejects.toMatchObject({ provider: "kie_image", kind: "no_key" });
  });

  it("measures the spend by the balance and keeps to the budget", async () => {
    const kie = new KieWorkerProvider(fakeWorker([{ credits: 1000 }, { credits: 996 }]).fetchFn);
    const meter = new SpendMeter(kie, options, 0.03);
    await meter.start();
    expect(meter.overBudget()).toBeNull();
    expect(await meter.paid()).toBe(0.02);
    expect(meter.overBudget()).toMatch(/budget/);
  });
});
