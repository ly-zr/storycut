// Who runs a job, and which providers have used up their limit: the web counterpart of
// engine/storycut_engine/providers/limits.py (ADR 0092).
//
// The browser has no context variables, so a job's reporter is found by its abort signal:
// every chain already receives the signal of the job it works for.

export interface Fallback {
  provider: string;
  kind: string;
  /** The real error text, for the job card's tooltip. */
  message?: string;
}

export type Reporter = (worker: string, fallbacks: Fallback[]) => void;

interface PassedError {
  provider: string;
  kind: string;
  detail: string;
}

const reporters = new WeakMap<AbortSignal, Reporter>();

export function setReporter(signal: AbortSignal, reporter: Reporter): void {
  reporters.set(signal, reporter);
}

export function workerLabel(name: string, model = ""): string {
  return model ? `${name} · ${model}` : name;
}

/** Records on the job of `signal` (if any) who did the work and who was passed over. */
export function reportWorker(signal: AbortSignal | undefined, label: string, passed: PassedError[] = []): void {
  const reporter = signal ? reporters.get(signal) : undefined;
  reporter?.(
    label,
    passed.map((e) => ({ provider: e.provider, kind: e.kind, message: e.detail.slice(0, 300) })),
  );
}

export const SHORT_COOLDOWN_S = 60;
const DAILY = /per.?day|daily|perday|\/day|\bday\b|RPD/i;
const RETRY = /retry(?:[ _-]?after|[ _-]?in|Delay)?\D{0,12}(\d+(?:\.\d+)?)\s*s/i;

/** Seconds until a limit named in a provider's error message resets. */
export function resetAfter(message: string, nowS = Date.now() / 1000): number {
  const retry = RETRY.exec(message);
  if (retry) return Math.max(1, Number(retry[1]));
  if (DAILY.test(message)) {
    const midnight = new Date(nowS * 1000);
    midnight.setUTCHours(24, 0, 0, 0);
    return midnight.getTime() / 1000 - nowS;
  }
  return SHORT_COOLDOWN_S;
}

export class LimitMemory {
  private readonly until = new Map<string, number>();

  constructor(private readonly clock: () => number = () => Date.now() / 1000) {}

  /** Remembers a provider whose limit ran out. */
  note(error: PassedError): void {
    if (error.kind !== "quota") return;
    const now = this.clock();
    this.until.set(error.provider, now + resetAfter(error.detail, now));
  }

  /** The reason a provider is skipped, while its remembered limit lasts. */
  blocked(provider: string): string | null {
    const until = this.until.get(provider);
    if (until === undefined) return null;
    const left = until - this.clock();
    if (left <= 0) {
      this.until.delete(provider);
      return null;
    }
    const wait = left >= 60 ? `${Math.floor(left / 60)} min` : `${Math.floor(left)} s`;
    return `limit reached earlier, skipped for ${wait}`;
  }

  clear(): void {
    this.until.clear();
  }
}

/** One memory for the whole engine: every chain shares what it learned. */
export const LIMITS = new LimitMemory();
