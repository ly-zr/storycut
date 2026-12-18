// StoryCut Cloudflare Worker (ADR 0072): free FLUX pictures from the user's own Cloudflare
// account for the web version and the desktop app.
//
// The pictures are made by the Workers AI binding (`env.AI`), so no Cloudflare API token is
// stored anywhere: the Worker runs inside the user's account. StoryCut sends the Worker's own
// secret (`STORYCUT_TOKEN`) as `Authorization: Bearer …`. CORS is open because the web version
// runs on another origin; without the secret nobody can spend the quota.
//
// Deploy: paste this file into a new Worker in the Cloudflare dashboard (or `npx wrangler
// deploy` with wrangler.toml), bind Workers AI as `AI` and add the secret `STORYCUT_TOKEN`.
// Step-by-step guide: docs/cloudflare-worker.md.
//
// API
//   GET  /health                      → {"ok":true,"models":[…],"version":1}
//   POST /image {prompt, model?, width?, height?, seed?, steps?}
//                                     → the picture (image/jpeg or image/png); FLUX.1-schnell
//                                       answers a square picture, the caller cuts the 16:9 band.
//   Text (ADR 0125), OpenAI-compatible, for the "Cloudflare Workers AI" text provider:
//   GET  /v1/models                   → {"data": [{"id": "@cf/…"}]}
//   POST /v1/chat/completions {model, messages, max_tokens?, temperature?}
//                                     → {"choices": [{"message": {"content": "…"}}]}
//   kie.ai (paid, ADR 0076): the kie.ai key is the Worker secret `KIE_API_KEY`, never on the page.
//   GET  /kie/credit                  → {"credits": 123.5}
//   POST /kie/task {model, input}     → {"taskId": "…"}
//   GET  /kie/task?id=…               → {"state": "waiting" | "success" | "fail", "urls": […], "error": "…"}
//   GET  /kie/file?url=https://…      → the result file (kie.ai's file hosts answer no CORS)
// Errors: {"error": "...", "kind": "auth" | "bad_request" | "quota" | "unavailable" | "no_key"}.

export const VERSION = 3;
export const KIE_API = "https://api.kie.ai/api/v1";
const MAX_FILE = 60 * 1024 * 1024;
export const SCHNELL = "@cf/black-forest-labs/flux-1-schnell";
export const KLEIN = "@cf/black-forest-labs/flux-2-klein-4b";
export const MODELS = [SCHNELL, KLEIN];
const MAX_PROMPT = 2048;
/** Text models the free daily quota covers (the engine has the same list). */
export const TEXT_MODELS = [
  "@cf/openai/gpt-oss-120b",
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
  "@cf/qwen/qwen3-30b-a3b-fp8",
  "@cf/openai/gpt-oss-20b",
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

/** @param {unknown} body @param {number} status */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

/** @param {string} kind @param {string} error @param {number} status */
function fail(kind, error, status) {
  return json({ error, kind }, status);
}

/** Constant-time comparison of two strings. @param {string} a @param {string} b */
function same(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** @param {unknown} value @param {number} low @param {number} high @param {number} fallback */
function int(value, low, high, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(high, Math.max(low, Math.round(n))) : fallback;
}

/** @param {string} encoded */
function decode(encoded) {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The picture's media type by its first bytes. @param {Uint8Array} bytes */
function mediaType(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return "image/webp";
  return "image/jpeg";
}

/** Workers AI error text → StoryCut error kind. @param {string} text */
function kindOf(text) {
  const lower = text.toLowerCase();
  if (lower.includes("neuron") || lower.includes("limit") || lower.includes("quota") || lower.includes("4006")) return "quota";
  if (lower.includes("nsfw") || lower.includes("invalid") || lower.includes("input")) return "bad_request";
  return "unavailable";
}

/**
 * One picture from Workers AI.
 * @param {{ run(model: string, input: unknown): Promise<unknown> }} ai
 * @param {Record<string, unknown>} body
 */
export async function makePicture(ai, body) {
  const prompt = String(body.prompt ?? "").trim().slice(0, MAX_PROMPT);
  if (!prompt) return fail("bad_request", "prompt is empty", 400);
  const model = String(body.model ?? "").trim() || SCHNELL;
  if (!MODELS.includes(model)) return fail("bad_request", `model must be one of ${MODELS.join(", ")}`, 400);
  const seed = int(body.seed, 0, 2 ** 31 - 1, Math.floor(Math.random() * 2 ** 31));
  /** @type {unknown} */
  let answer;
  try {
    if (model === KLEIN) {
      // FLUX.2 models take multipart input; the size is set directly (multiples of 16).
      const width = int(body.width, 256, 1920, 1344);
      const height = int(body.height, 256, 1920, 768);
      const form = new FormData();
      form.append("prompt", prompt);
      form.append("width", String(width - (width % 16)));
      form.append("height", String(height - (height % 16)));
      form.append("seed", String(seed));
      const packed = new Response(form);
      answer = await ai.run(model, {
        multipart: { body: packed.body, contentType: packed.headers.get("content-type") ?? "" },
      });
    } else {
      // FLUX.1-schnell takes only the prompt and the steps (no seed): a square picture.
      answer = await ai.run(model, { prompt, steps: int(body.steps, 1, 8, 6) });
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    const kind = kindOf(text);
    return fail(kind, text.slice(0, 300), kind === "quota" ? 429 : kind === "bad_request" ? 400 : 502);
  }
  const encoded = answer && typeof answer === "object" ? /** @type {{image?: unknown}} */ (answer).image : undefined;
  if (typeof encoded !== "string" || !encoded) return fail("unavailable", "no picture in the answer", 502);
  const bytes = decode(encoded);
  return new Response(bytes, {
    headers: {
      ...CORS,
      "Content-Type": mediaType(bytes),
      "Cache-Control": "no-store",
      "X-StoryCut-Model": model,
      "X-StoryCut-Seed": String(seed),
      "Access-Control-Expose-Headers": "X-StoryCut-Model, X-StoryCut-Seed",
    },
  });
}

/** The text of a Workers AI answer: OpenAI choices, `response`, or Responses-style `output`. @param {any} answer */
export function answerText(answer) {
  if (typeof answer === "string") return answer;
  const choice = answer?.choices?.[0];
  if (choice) return String(choice.message?.content ?? choice.text ?? "");
  if (typeof answer?.response === "string") return answer.response;
  if (answer?.response && typeof answer.response === "object") return JSON.stringify(answer.response);
  if (Array.isArray(answer?.output)) {
    return answer.output
      .filter((/** @type {any} */ item) => item?.type === "message")
      .flatMap((/** @type {any} */ item) => (Array.isArray(item.content) ? item.content : []))
      .map((/** @type {any} */ part) => String(part?.text ?? ""))
      .join("");
  }
  return "";
}

/** An OpenAI-style error, so the engine reads its kind from the HTTP status. @param {string} kind @param {string} message */
function chatFail(kind, message) {
  const status = kind === "quota" ? 429 : kind === "bad_request" ? 400 : 502;
  return json({ error: { message, type: kind }, kind }, status);
}

/**
 * One chat answer from a Workers AI text model.
 * @param {{ run(model: string, input: unknown): Promise<unknown> }} ai
 * @param {Record<string, unknown>} body
 */
export async function chat(ai, body) {
  const model = String(body.model ?? "").trim() || TEXT_MODELS[0];
  if (!/^@cf\/[A-Za-z0-9._\/-]{1,100}$/.test(model)) return chatFail("bad_request", "model must be a Workers AI text model (@cf/…)");
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (!messages.length) return chatFail("bad_request", "messages are empty");
  /** @type {Record<string, unknown>} */
  const input = { messages, max_tokens: int(body.max_tokens, 1, 32768, 8192) };
  if (typeof body.temperature === "number") input.temperature = body.temperature;
  if (model.includes("gpt-oss")) input.reasoning = { effort: "low" };
  /** @type {unknown} */
  let answer;
  try {
    answer = await ai.run(model, input);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    return chatFail(kindOf(text), text.slice(0, 300));
  }
  const content = answerText(answer);
  if (!content) return chatFail("unavailable", "empty answer");
  return json({ model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] });
}

/** kie.ai answer code → StoryCut error kind and HTTP status. @param {number} code */
function kieKind(code) {
  if (code === 401 || code === 403) return /** @type {const} */ (["auth", 401]);
  if (code === 402) return /** @type {const} */ (["quota", 402]); // not enough credits
  if (code === 429) return /** @type {const} */ (["quota", 429]);
  if (code === 400 || code === 404 || code === 422) return /** @type {const} */ (["bad_request", 400]);
  return /** @type {const} */ (["unavailable", 502]);
}

/**
 * One call to the kie.ai API with the Worker's key: its `data`, or an error Response.
 * @param {typeof fetch} fetchFn @param {string} key @param {string} path @param {RequestInit} [init]
 * @returns {Promise<{ data: any } | { error: Response }>}
 */
async function kieCall(fetchFn, key, path, init = {}) {
  let response;
  try {
    response = await fetchFn(`${KIE_API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${key}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
  } catch (error) {
    return { error: fail("unavailable", `no answer from kie.ai (${String(error)})`.slice(0, 300), 502) };
  }
  /** @type {any} */
  const body = await response.json().catch(() => null);
  const code = response.status !== 200 ? response.status : Number(body?.code ?? 200);
  if (code !== 200) {
    const [kind, status] = kieKind(code);
    return { error: fail(kind, `kie.ai ${code}: ${String(body?.msg ?? body?.message ?? "")}`.slice(0, 300), status) };
  }
  if (!body || typeof body !== "object") return { error: fail("unavailable", "kie.ai answered no JSON", 502) };
  return { data: body.data };
}

/** The result files of a finished kie.ai task. @param {any} info */
export function kieResultUrls(info) {
  let result = info?.resultJson ?? {};
  if (typeof result === "string") {
    try {
      result = JSON.parse(result || "{}");
    } catch {
      return [];
    }
  }
  const urls = result?.resultUrls;
  return Array.isArray(urls) ? urls.map(String) : [];
}

/**
 * The kie.ai routes: the key stays in the Worker.
 * @param {Request} request @param {string} path @param {string} key @param {typeof fetch} fetchFn
 */
export async function kieRoute(request, path, key, fetchFn) {
  const url = new URL(request.url);
  if (path === "/kie/credit" && request.method === "GET") {
    const answer = await kieCall(fetchFn, key, "/chat/credit");
    if ("error" in answer) return answer.error;
    const credits = Number(answer.data);
    return Number.isFinite(credits) ? json({ credits }) : fail("unavailable", "kie.ai gave no balance", 502);
  }
  if (path === "/kie/task" && request.method === "POST") {
    /** @type {any} */
    const body = await request.json().catch(() => null);
    const model = typeof body?.model === "string" ? body.model.trim() : "";
    if (!/^[A-Za-z0-9._\/-]{1,100}$/.test(model)) return fail("bad_request", "model is missing or invalid", 400);
    if (!body.input || typeof body.input !== "object") return fail("bad_request", "input must be an object", 400);
    const answer = await kieCall(fetchFn, key, "/jobs/createTask", { method: "POST", body: JSON.stringify({ model, input: body.input }) });
    if ("error" in answer) return answer.error;
    const taskId = String(answer.data?.taskId ?? "");
    return taskId ? json({ taskId }) : fail("unavailable", "kie.ai gave no task id", 502);
  }
  if (path === "/kie/task" && request.method === "GET") {
    const id = url.searchParams.get("id") ?? "";
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return fail("bad_request", "id is missing or invalid", 400);
    const answer = await kieCall(fetchFn, key, `/jobs/recordInfo?taskId=${encodeURIComponent(id)}`);
    if ("error" in answer) return answer.error;
    const state = String(answer.data?.state ?? "").toLowerCase();
    if (state === "success") return json({ state, urls: kieResultUrls(answer.data) });
    if (state === "fail") return json({ state, error: String(answer.data?.failMsg ?? answer.data?.failCode ?? "failed").slice(0, 300) });
    return json({ state: "waiting", detail: state });
  }
  if (path === "/kie/file" && request.method === "GET") {
    const target = url.searchParams.get("url") ?? "";
    if (!target.startsWith("https://")) return fail("bad_request", "url must start with https://", 400);
    let response;
    try {
      response = await fetchFn(target);
    } catch (error) {
      return fail("unavailable", `no file (${String(error)})`.slice(0, 300), 502);
    }
    if (response.status !== 200) return fail("unavailable", `file HTTP ${response.status}`, 502);
    const size = Number(response.headers.get("content-length") ?? 0);
    if (size > MAX_FILE) return fail("bad_request", "file too large", 400);
    return new Response(response.body, {
      headers: { ...CORS, "Content-Type": response.headers.get("content-type") ?? "application/octet-stream", "Cache-Control": "no-store" },
    });
  }
  return fail("bad_request", "unknown kie.ai path", 404);
}

/**
 * @param {Request} request
 * @param {{ AI?: { run(model: string, input: unknown): Promise<unknown> }, STORYCUT_TOKEN?: string, KIE_API_KEY?: string }} env
 * @param {typeof fetch} [fetchFn]
 */
export async function handle(request, env, fetchFn = fetch) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  if (!env.STORYCUT_TOKEN) return fail("auth", "the Worker has no STORYCUT_TOKEN secret: add it in Settings → Variables and Secrets", 500);
  const given = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!given || !same(given, env.STORYCUT_TOKEN)) return fail("auth", "wrong or missing token", 401);
  if (path === "/health" && request.method === "GET") {
    return json({ ok: true, models: env.AI ? MODELS : [], text: env.AI ? TEXT_MODELS : [], ai: !!env.AI, kie: !!env.KIE_API_KEY, version: VERSION });
  }
  if (path.startsWith("/kie/")) {
    if (!env.KIE_API_KEY) return fail("no_key", "the Worker has no KIE_API_KEY secret: add it in Settings → Variables and Secrets", 500);
    return kieRoute(request, path, env.KIE_API_KEY, fetchFn);
  }
  if (!env.AI) return fail("unavailable", "the Worker has no Workers AI binding named AI", 500);
  if (path === "/image" && request.method === "POST") {
    /** @type {unknown} */
    let body;
    try {
      body = await request.json();
    } catch {
      return fail("bad_request", "the body is not JSON", 400);
    }
    if (!body || typeof body !== "object") return fail("bad_request", "the body is not an object", 400);
    return makePicture(env.AI, /** @type {Record<string, unknown>} */ (body));
  }
  if (path === "/v1/models" && request.method === "GET") {
    return json({ object: "list", data: TEXT_MODELS.map((id) => ({ id, object: "model" })) });
  }
  if (path === "/v1/chat/completions" && request.method === "POST") {
    /** @type {unknown} */
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return chatFail("bad_request", "the body is not a JSON object");
    return chat(env.AI, /** @type {Record<string, unknown>} */ (body));
  }
  return fail("bad_request", "unknown path: use GET /health, POST /image, /v1/chat/completions or /kie/…", 404);
}

export default {
  /** @param {Request} request @param {any} env */
  fetch: (request, env) => handle(request, env, (input, init) => fetch(input, init)),
};
