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
// Errors: {"error": "...", "kind": "auth" | "bad_request" | "quota" | "unavailable"}.

export const VERSION = 1;
export const SCHNELL = "@cf/black-forest-labs/flux-1-schnell";
export const KLEIN = "@cf/black-forest-labs/flux-2-klein-4b";
export const MODELS = [SCHNELL, KLEIN];
const MAX_PROMPT = 2048;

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

/**
 * @param {Request} request
 * @param {{ AI?: { run(model: string, input: unknown): Promise<unknown> }, STORYCUT_TOKEN?: string }} env
 */
export async function handle(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  if (!env.STORYCUT_TOKEN) return fail("auth", "the Worker has no STORYCUT_TOKEN secret: add it in Settings → Variables and Secrets", 500);
  const given = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!given || !same(given, env.STORYCUT_TOKEN)) return fail("auth", "wrong or missing token", 401);
  if (!env.AI) return fail("unavailable", "the Worker has no Workers AI binding named AI", 500);
  if (path === "/health" && request.method === "GET") return json({ ok: true, models: MODELS, version: VERSION });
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
  return fail("bad_request", "unknown path: use GET /health or POST /image", 404);
}

export default {
  /** @param {Request} request @param {any} env */
  fetch: (request, env) => handle(request, env),
};
