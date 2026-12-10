// Tests of the StoryCut Worker without Cloudflare: `node --test worker/`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { handle, KLEIN, SCHNELL } from "./storycut-worker.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");

function fakeAi(answer = { image: JPEG }) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

const call = (path, init = {}, token = "secret") =>
  new Request(`https://w.example.workers.dev${path}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
  });

test("asks for the token and answers CORS preflight", async () => {
  const env = { AI: fakeAi(), STORYCUT_TOKEN: "secret" };
  const pre = await handle(new Request("https://w/image", { method: "OPTIONS" }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal((await handle(call("/health", {}, ""), env)).status, 401);
  assert.equal((await handle(call("/health", {}, "wrong"), env)).status, 401);
  const health = await handle(call("/health"), env);
  assert.equal(health.status, 200);
  assert.deepEqual((await health.json()).models, [SCHNELL, KLEIN]);
  const unset = await handle(call("/health"), { AI: fakeAi() });
  assert.equal(unset.status, 500);
});

test("makes a FLUX.1-schnell picture", async () => {
  const ai = fakeAi();
  const response = await handle(call("/image", { method: "POST", body: JSON.stringify({ prompt: " A ship " }) }), { AI: ai, STORYCUT_TOKEN: "secret" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/jpeg");
  assert.equal(response.headers.get("X-StoryCut-Model"), SCHNELL);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()).slice(0, 2), new Uint8Array([0xff, 0xd8]));
  assert.deepEqual(ai.calls[0], { model: SCHNELL, input: { prompt: "A ship", steps: 6 } });
});

test("sends FLUX.2-klein multipart with the size", async () => {
  const ai = fakeAi();
  const body = JSON.stringify({ prompt: "A ship", model: KLEIN, width: 1350, height: 770, seed: 7 });
  const response = await handle(call("/image", { method: "POST", body }), { AI: ai, STORYCUT_TOKEN: "secret" });
  assert.equal(response.status, 200);
  const { multipart } = ai.calls[0].input;
  assert.match(multipart.contentType, /multipart\/form-data/);
  const text = await new Response(multipart.body).text();
  assert.match(text, /name="width"\r\n\r\n1344/);
  assert.match(text, /name="height"\r\n\r\n768/);
  assert.match(text, /name="seed"\r\n\r\n7/);
});

test("refuses bad input and reports the quota", async () => {
  const env = { AI: fakeAi(), STORYCUT_TOKEN: "secret" };
  assert.equal((await handle(call("/image", { method: "POST", body: "{}" }), env)).status, 400);
  assert.equal((await handle(call("/image", { method: "POST", body: JSON.stringify({ prompt: "x", model: "other" }) }), env)).status, 400);
  assert.equal((await handle(call("/image", { method: "POST", body: "not json" }), env)).status, 400);
  assert.equal((await handle(call("/nothing"), env)).status, 404);
  const tired = { AI: fakeAi(new Error("4006: you have used up your daily free allocation of 10,000 neurons")), STORYCUT_TOKEN: "secret" };
  const quota = await handle(call("/image", { method: "POST", body: JSON.stringify({ prompt: "x" }) }), tired);
  assert.equal(quota.status, 429);
  assert.equal((await quota.json()).kind, "quota");
});
