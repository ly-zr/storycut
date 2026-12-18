// Step 7 of the web engine: pictures generated for scenes (image.generate, ADR 0044).
// Mirrors engine/storycut_engine/pipeline/images.py: same params and results. The picture is
// stored in the "media" collection like a downloaded one; references are not supported online.

import { LIMITS, reportWorker, workerLabel } from "../providers/limits";
import type { MediaCandidate } from "../../engine/types";
import { CancelledError, type JobHandler } from "../jobQueue";
import { ProviderError } from "../providers/llm";
import type { GeneratedPicture, ImageOptions, ImageProvider } from "../providers/image";
import type { KeyValueStore } from "../storage";
import { fileStem, MEDIA_DIR, mediaKey } from "./media";

const MAX_PROMPT = 1500;
const MAX_SCENES = 50;
/** The look every generated scene shares when the project's style bible gives none (ADR 0046). */
export const STYLE_TAIL = "documentary film still, highly detailed, natural light, wide 16:9 composition";
export const STYLE_TAIL_TALL = "documentary film still, highly detailed, natural light, tall 9:16 composition";
export const LICENSE = "Generated";

/** The usable image generator of the user's settings: the first enabled one. */
export interface ImageGeneratorList {
  active(): [ImageProvider, ImageOptions] | null;
  /** The named generator for one job (ADR 0071), or the active one when the name is empty. */
  pick?(providerId: string, model: string): [ImageProvider, ImageOptions] | null;
  /** Every enabled generator in order: a scene goes to the next when one cannot make it. */
  chain?(): [ImageProvider, ImageOptions][];
}

/** Errors that mean "this generator cannot work now", so the scene goes to the next one. */
const FALL_THROUGH = new Set(["quota", "unavailable", "auth", "no_key"]);

function generatorChain(generators: ImageGeneratorList, providerId: string, model: string): [ImageProvider, ImageOptions][] {
  if (providerId && generators.pick) {
    const picked = generators.pick(providerId, model);
    return picked ? [picked] : [];
  }
  if (generators.chain) return generators.chain();
  const active = generators.active();
  return active ? [active] : [];
}

interface SceneImage {
  id: string;
  prompt: string;
  seed: number | null;
}

/**
 * The scene's prompt and the shared look, without repeating a trailing comma. `negative`: the
 * style bible's rules (ADR 0046), added as "without ..." (online generators take no negative prompt).
 */
export function fullPrompt(prompt: string, style: string, negative = ""): string {
  const head = prompt.split(/\s+/).filter(Boolean).join(" ").replace(/[ ,.]+$/, "");
  const tail = (style || STYLE_TAIL).split(/\s+/).filter(Boolean).join(" ").replace(/^[ ,]+|[ ,]+$/g, "");
  const text = tail ? `${head}, ${tail}` : head;
  const rules = negative.split(/\s+/).filter(Boolean).join(" ").replace(/^[ ,.]+|[ ,.]+$/g, "");
  return rules ? `${text}, without ${rules}` : text;
}

function toScene(value: unknown): SceneImage {
  const s = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const id = String(s.id ?? "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("scene id: invalid");
  const prompt = String(s.prompt ?? "");
  if (!prompt.trim() || prompt.length > MAX_PROMPT) throw new Error(`scene prompt: 1–${MAX_PROMPT} characters`);
  const seed = Number.isInteger(s.seed) && (s.seed as number) >= 0 ? (s.seed as number) : null;
  return { id, prompt, seed };
}

export function generatedCandidate(picture: GeneratedPicture, providerId: string): MediaCandidate {
  const id = `${providerId}:${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  return {
    id,
    provider: providerId,
    kind: "image",
    title: `${picture.model} · ${picture.seed}`,
    page_url: "",
    thumb_url: "",
    download_url: picture.url,
    width: picture.width,
    height: picture.height,
    duration_us: null,
    author: "",
    license: LICENSE,
    license_url: null,
    attribution: "",
    rank: 0,
    tags: [],
    prompt: picture.prompt,
    seed: picture.seed,
    model: picture.model,
  } as MediaCandidate;
}

/**
 * What a paid generator spends in a job (ADR 0071): the balance before and after each picture
 * where the service tells it, otherwise the price list. Mirrors SpendMeter in pipeline/images.py.
 */
export class SpendMeter {
  readonly price: number;
  readonly paidFor: boolean;
  spent = 0;
  private last: number | null = null;

  constructor(
    private readonly provider: ImageProvider,
    private readonly options: ImageOptions,
    private readonly budget: number | null,
  ) {
    const prices = provider.info.prices ?? {};
    const values = Object.values(prices);
    const model = options.model || provider.info.default_model || "";
    this.price = prices[model] ?? (values.length ? Math.max(...values) : 0);
    this.paidFor = values.length > 0;
  }

  private async balance(signal?: AbortSignal): Promise<number | null> {
    if (!this.provider.balanceUsd) return null;
    try {
      return await this.provider.balanceUsd(this.options, signal);
    } catch (error) {
      if (error instanceof ProviderError) return null;
      throw error;
    }
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.paidFor) this.last = await this.balance(signal);
  }

  overBudget(): string | null {
    if (!this.paidFor || this.budget === null) return null;
    if (this.spent + this.price > this.budget + 1e-9) {
      return `budget: $${this.spent.toFixed(2)} of $${this.budget.toFixed(2)} spent, the next picture costs about $${this.price.toFixed(3)}`;
    }
    return null;
  }

  /** The cost of the picture just made. */
  async paid(signal?: AbortSignal): Promise<number | null> {
    if (!this.paidFor) return null;
    const now = this.last !== null ? await this.balance(signal) : null;
    let cost = now !== null && this.last !== null ? Math.max(0, this.last - now) : this.price;
    if (now !== null) this.last = now;
    cost = Math.round(cost * 10_000) / 10_000;
    this.spent = Math.round((this.spent + cost) * 10_000) / 10_000;
    return cost;
  }
}

interface SceneResult {
  id: string;
  candidates: MediaCandidate[];
  chosen: Record<string, unknown> | null;
  error: string | null;
}

export function imageHandlers(
  generators: ImageGeneratorList,
  store: KeyValueStore,
  projectIdOf: (directory: string) => string,
  random: () => number = Math.random,
): Record<string, JobHandler> {
  const generate: JobHandler = async (ctx) => {
    const projectId = projectIdOf(String(ctx.params.directory ?? ""));
    const raw = Array.isArray(ctx.params.scenes) ? ctx.params.scenes : [];
    if (raw.length < 1 || raw.length > MAX_SCENES) throw new Error(`scenes: 1–${MAX_SCENES} expected`);
    const scenes = raw.map(toScene);
    const vertical = ctx.params.vertical === true;
    // A Short's pictures are made 9:16 (ADR 0087).
    const style = (typeof ctx.params.style === "string" ? ctx.params.style.slice(0, 500) : "") || (vertical ? STYLE_TAIL_TALL : "");
    const negative = typeof ctx.params.negative === "string" ? ctx.params.negative.slice(0, 500) : "";
    const providerId = typeof ctx.params.provider === "string" ? ctx.params.provider : "";
    const model = typeof ctx.params.model === "string" ? ctx.params.model.slice(0, 200) : "";
    const chain = generatorChain(generators, providerId, model);
    if (!chain.length) throw new Error("no image generator is enabled — open Settings → AI providers → Image generation");
    const budget = typeof ctx.params.budget_usd === "number" && ctx.params.budget_usd >= 0 ? Math.min(1000, ctx.params.budget_usd) : null;
    const passed: ProviderError[] = [];
    let current = 0;
    let spent = 0;
    let meter: SpendMeter | null = null;
    let options: ImageOptions = {};
    /** Moves to the next generator that is not resting after a used-up limit. */
    const switchTo = async (index: number): Promise<void> => {
      meter = null;
      for (; index < chain.length; index++) {
        const [provider, chosen] = chain[index]!;
        const remembered = LIMITS.blocked(provider.info.id);
        if (remembered) {
          passed.push(new ProviderError(provider.info.id, "quota", remembered));
          continue;
        }
        current = index;
        options = vertical ? { ...chosen, tall: true } : chosen;
        meter = new SpendMeter(provider, options, budget);
        meter.spent = spent;
        await meter.start(ctx.signal);
        reportWorker(ctx.signal, workerLabel(provider.info.name, options.model || provider.info.default_model || ""), passed);
        return;
      }
      current = chain.length;
    };
    const limitsText = () => passed.map((e) => `${e.provider}: ${e.kind}: ${e.detail}`).join("; ").slice(0, 500) || "no image generator is available";
    await switchTo(0);
    const done: Record<string, SceneResult> = { ...((ctx.checkpoint?.done as Record<string, SceneResult>) ?? {}) };
    const total = scenes.length;
    let down: string | null = meter ? null : limitsText();
    for (const [index, scene] of scenes.entries()) {
      if (scene.id in done) continue;
      const item: SceneResult = { id: scene.id, candidates: [], chosen: null, error: null };
      const seed = scene.seed ?? Math.floor(random() * 2 ** 31);
      for (;;) {
        const active = meter as SpendMeter | null;
        if (down || !active) {
          item.error = down;
          break;
        }
        const over = active.overBudget();
        if (over) {
          // Not saved in the checkpoint: a resumed job with more budget makes it.
          item.error = over;
          break;
        }
        const [provider] = chain[current]!;
        try {
          const picture = await provider.generate(fullPrompt(scene.prompt, style, negative), seed, options, ctx.signal, (message) =>
            ctx.progress((index + 0.3) / total, `${index + 1}/${total} · ${message}`),
          );
          const candidate = generatedCandidate(picture, provider.info.id);
          const cost = await active.paid(ctx.signal);
          spent = active.spent;
          if (cost !== null) candidate.cost_usd = cost;
          const path = `${MEDIA_DIR}/${fileStem(candidate.id)}.${picture.extension}`;
          await store.put("media", mediaKey(projectId, path), picture.blob);
          candidate.path = path;
          item.candidates = [candidate];
          item.chosen = { candidate_id: candidate.id, path, kind: "image", width: picture.width, height: picture.height, duration_us: null };
          break;
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          item.error = `${error.provider}: ${error.kind}: ${error.detail}`.slice(0, 500);
          // Otherwise this scene's prompt is the problem, not the generator.
          if (!FALL_THROUGH.has(error.kind)) break;
          LIMITS.note(error);
          passed.push(error);
          await switchTo(current + 1);
          if (!meter) {
            down = item.error = limitsText();
            break;
          }
          item.error = null;
        }
      }
      if (ctx.signal.aborted) throw new CancelledError();
      done[scene.id] = item;
      await ctx.saveCheckpoint({ done });
    }
    if (down && !Object.values(done).some((d) => d.chosen)) throw new Error(down);
    ctx.progress(1, `${total} scene(s)`);
    return { items: scenes.filter((s) => s.id in done).map((s) => done[s.id]!) };
  };
  return { "image.generate": generate };
}
