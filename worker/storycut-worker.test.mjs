// Tests of the StoryCut Worker without Cloudflare: `node --test worker/`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerText, handle, KLEIN, SCHNELL, TEXT_MODELS } from "./storycut-worker.js";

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

function fakeKie(answers) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const answer = answers.shift();
    if (answer instanceof Response) return answer;
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { calls, fetchFn };
}

test("kie.ai: the key stays in the Worker", async () => {
  const env = { STORYCUT_TOKEN: "secret" };
  const none = await handle(call("/kie/credit"), env, fakeKie([]).fetchFn);
  assert.equal(none.status, 500);
  assert.equal((await none.json()).kind, "no_key");
  const health = await (await handle(call("/health"), { ...env, KIE_API_KEY: "k" })).json();
  assert.equal(health.kie, true);
  assert.equal(health.ai, false);
});

test("kie.ai: balance, task, result and file", async () => {
  const env = { STORYCUT_TOKEN: "secret", KIE_API_KEY: "kie-key" };
  const kie = fakeKie([
    { code: 200, data: 812.5 },
    { code: 200, data: { taskId: "t1" } },
    { code: 200, data: { state: "generating" } },
    { code: 200, data: { state: "success", resultJson: JSON.stringify({ resultUrls: ["https://files.example/a.png"] }) } },
    new Response(new Uint8Array([0x89, 0x50]), { status: 200, headers: { "Content-Type": "image/png" } }),
  ]);
  assert.deepEqual(await (await handle(call("/kie/credit"), env, kie.fetchFn)).json(), { credits: 812.5 });
  assert.equal(kie.calls[0].init.headers.Authorization, "Bearer kie-key");
  const body = JSON.stringify({ model: "google/nano-banana", input: { prompt: "A ship" } });
  assert.deepEqual(await (await handle(call("/kie/task", { method: "POST", body }), env, kie.fetchFn)).json(), { taskId: "t1" });
  assert.equal(kie.calls[1].url, "https://api.kie.ai/api/v1/jobs/createTask");
  assert.deepEqual(JSON.parse(kie.calls[1].init.body), { model: "google/nano-banana", input: { prompt: "A ship" } });
  assert.equal((await (await handle(call("/kie/task?id=t1"), env, kie.fetchFn)).json()).state, "waiting");
  assert.deepEqual(await (await handle(call("/kie/task?id=t1"), env, kie.fetchFn)).json(), { state: "success", urls: ["https://files.example/a.png"] });
  const file = await handle(call(`/kie/file?url=${encodeURIComponent("https://files.example/a.png")}`), env, kie.fetchFn);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("Content-Type"), "image/png");
  assert.equal(file.headers.get("Access-Control-Allow-Origin"), "*");
});

test("kie.ai: errors keep their kind", async () => {
  const env = { STORYCUT_TOKEN: "secret", KIE_API_KEY: "kie-key" };
  const poor = await handle(call("/kie/credit"), env, fakeKie([{ code: 402, msg: "Insufficient credits" }]).fetchFn);
  assert.equal(poor.status, 402);
  assert.equal((await poor.json()).kind, "quota");
  const bad = await handle(call("/kie/task", { method: "POST", body: JSON.stringify({ model: "a b" }) }), env, fakeKie([]).fetchFn);
  assert.equal(bad.status, 400);
  const failed = await handle(call("/kie/task?id=t1"), env, fakeKie([{ code: 200, data: { state: "fail", failMsg: "nsfw" } }]).fetchFn);
  assert.deepEqual(await failed.json(), { state: "fail", error: "nsfw" });
  const http = await handle(call("/kie/file?url=http://x"), env, fakeKie([]).fetchFn);
  assert.equal(http.status, 400);
});

test("text: OpenAI-compatible chat through the AI binding", async () => {
  const ai = fakeAi({ response: "Once upon a time" });
  const env = { AI: ai, STORYCUT_TOKEN: "secret" };
  const models = await (await handle(call("/v1/models"), env)).json();
  assert.deepEqual(models.data.map((m) => m.id), TEXT_MODELS);
  const body = { model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast", messages: [{ role: "user", content: "hi" }], max_tokens: 100, temperature: 0.5 };
  const answer = await handle(call("/v1/chat/completions", { method: "POST", body: JSON.stringify(body) }), env);
  assert.equal(answer.status, 200);
  assert.equal((await answer.json()).choices[0].message.content, "Once upon a time");
  assert.deepEqual(ai.calls[0], { model: body.model, input: { messages: body.messages, max_tokens: 100, temperature: 0.5 } });
  const bad = await handle(call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "gpt-4", messages: [] }) }), env);
  assert.equal(bad.status, 400);
  const quota = await handle(
    call("/v1/chat/completions", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }) }),
    { AI: fakeAi(new Error("4006: daily free allocation of neurons used up")), STORYCUT_TOKEN: "secret" },
  );
  assert.equal(quota.status, 429);
});

test("text: answers in every Workers AI shape", () => {
  assert.equal(answerText({ choices: [{ message: { content: "a" } }] }), "a");
  assert.equal(answerText({ response: "b" }), "b");
  assert.equal(answerText({ output: [{ type: "reasoning", content: [{ text: "think" }] }, { type: "message", content: [{ type: "output_text", text: "c" }] }] }), "c");
  assert.equal(answerText(null), "");
});
