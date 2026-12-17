import type { TFunction } from "i18next";
import type { Job } from "../engine/types";

/**
 * Job titles and progress messages in the interface language. Both engines report progress in
 * plain English (it also goes to the logs), so the queue translates the known phrases here and
 * leaves unknown ones (provider names, error texts) as they are.
 */

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function chapterTotal(params: Record<string, unknown>): number | null {
  const concept = params.concept as { chapters?: unknown[] } | undefined;
  return Array.isArray(concept?.chapters) ? concept.chapters.length : null;
}

/** "Глава сценария 2 из 3" for a chapter job, the kind's own name otherwise. */
export function jobTitle(job: Pick<Job, "kind" | "params">, t: TFunction): string {
  const params = job.params ?? {};
  const key = `jobs.kind.${job.kind.replace(/\./g, "_")}`;
  if (job.kind === "script.chapter") {
    const index = num(params.chapter_index);
    const total = chapterTotal(params);
    if (index !== null && total) return t("jobs.kind.script_chapter_of", { n: index + 1, total });
    if (index !== null) return t("jobs.kind.script_chapter_n", { n: index + 1 });
  }
  return t(key, { defaultValue: job.kind });
}

interface Pattern {
  re: RegExp;
  key: string;
  args: (m: RegExpMatchArray) => Record<string, string | number>;
}

const whole = (source: string) => new RegExp(`^${source}$`, "i");

const PATTERNS: Pattern[] = [
  { re: whole("ready"), key: "ready", args: () => ({}) },
  { re: whole("asking the text model"), key: "askingModel", args: () => ({}) },
  { re: whole("download"), key: "download", args: () => ({}) },
  { re: whole("decoding"), key: "decoding", args: () => ({}) },
  { re: whole("reading"), key: "reading", args: () => ({}) },
  { re: whole("writing"), key: "writing", args: () => ({}) },
  { re: whole("simplifying"), key: "simplifying", args: () => ({}) },
  { re: whole("writing ~(\\d+) words"), key: "writingWords", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("reading (\\d+) scene\\(s\\)"), key: "readingScenes", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("reading (\\d+) chapter\\(s\\)"), key: "readingChapters", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("planning (\\d+) scene\\(s\\)"), key: "planningScenes", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("translating (\\d+) item\\(s\\)"), key: "translating", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("checking (\\d+) claim\\(s\\)"), key: "checkingClaims", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("finding claims in (\\d+) paragraph\\(s\\)"), key: "findingClaims", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("looking up claim (\\d+)"), key: "lookingUpClaim", args: (m) => ({ n: Number(m[1]) }) },
  { re: whole("(\\d+) scene\\(s\\)"), key: "scenes", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) fragment\\(s\\)"), key: "fragments", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) paragraph\\(s\\)"), key: "paragraphs", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) chapter\\(s\\)"), key: "chapters", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) file\\(s\\)"), key: "files", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) word\\(s\\)"), key: "words", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) kind\\(s\\)"), key: "kinds", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("(\\d+) state\\(s\\)"), key: "states", args: (m) => ({ count: Number(m[1]) }) },
  { re: whole("scene (\\d+)/(\\d+)"), key: "sceneOf", args: (m) => ({ n: Number(m[1]), total: Number(m[2]) }) },
  { re: whole("chapter (\\d+)/(\\d+)"), key: "chapterOf", args: (m) => ({ n: Number(m[1]), total: Number(m[2]) }) },
  {
    re: whole("fragment (\\d+)/(\\d+) · ([\\d.]+)x real time · ~(\\d+) min left"),
    key: "fragmentSpeed",
    args: (m) => ({ n: Number(m[1]), total: Number(m[2]), speed: m[3]!, minutes: Number(m[4]) }),
  },
  { re: whole("fragment (\\d+)/(\\d+)"), key: "fragmentOf", args: (m) => ({ n: Number(m[1]), total: Number(m[2]) }) },
  { re: whole("step (\\d+)/(\\d+)"), key: "stepOf", args: (m) => ({ n: Number(m[1]), total: Number(m[2]) }) },
];

/** Translates one progress message; "2/5 · chapter 1/3" style prefixes are kept and the rest translated. */
export function jobMessage(message: string, t: TFunction): string {
  const text = message.trim();
  if (!text) return "";
  const prefix = /^(\d+\/\d+) · (.+)$/.exec(text);
  if (prefix) return `${prefix[1]} · ${jobMessage(prefix[2]!, t)}`;
  const colon = /^([^:]{1,40}): (.+)$/.exec(text);
  if (colon) {
    const tail = jobMessage(colon[2]!, t);
    if (tail !== colon[2]) return `${colon[1]}: ${tail}`;
  }
  for (const p of PATTERNS) {
    const m = text.match(p.re);
    if (m) return t(`jobs.message.${p.key}`, p.args(m));
  }
  return text;
}

const PROVIDER_NAMES: Record<string, string> = {
  gemini: "Gemini",
  groq: "Groq",
  mistral: "Mistral",
  cerebras: "Cerebras",
  nvidia: "NVIDIA NIM",
  workers_ai: "Cloudflare Workers AI",
  openrouter: "OpenRouter",
  ollama: "Ollama",
  anthropic: "Claude",
  comfyui: "ComfyUI",
  a1111: "A1111",
  pollinations: "Pollinations",
  cloudflare: "Cloudflare FLUX",
  kie_image: "kie.ai",
};
const FALLBACK_KINDS = ["quota", "unavailable", "auth", "billing", "no_key"];

/**
 * Who runs a job and who was passed over (ADR 0092):
 * "Gemini — лимит исчерпан · выполнил Groq · llama-3.3-70b". Empty when the engine did not say.
 */
export function workerText(job: Pick<Job, "worker" | "fallbacks">, t: TFunction): string {
  if (!job.worker) return "";
  const skipped = (job.fallbacks ?? []).map(({ provider, kind }) =>
    t(`jobs.fallback.${FALLBACK_KINDS.includes(kind) ? kind : "other"}`, { name: PROVIDER_NAMES[provider] ?? provider }),
  );
  const worker = t("jobs.worker", { worker: job.worker });
  return [...skipped, worker].join(" · ");
}

/** The real error text of every provider passed over, one per line: the tooltip of workerText. */
export function fallbackDetails(job: Pick<Job, "fallbacks">): string {
  return (job.fallbacks ?? [])
    .filter((f) => f.message)
    .map((f) => `${PROVIDER_NAMES[f.provider] ?? f.provider}: ${f.message}`)
    .join("\n");
}
