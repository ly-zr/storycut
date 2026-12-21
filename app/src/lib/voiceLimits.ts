// How much text each voice can speak for free, and whether the project's script fits.
// Local voices (Piper, Chatterbox, Kokoro) and Edge TTS have no limit; Gemini TTS's free tier
// allows only a few requests a day (each up to 1500 characters), so a long script may take
// several days. Google no longer publishes the free numbers: the estimate is conservative and
// the key's real quota is shown in AI Studio.

import type { Project } from "../engine/types";
import { scriptOf } from "./wizard";

export type VoiceLimit = { kind: "unlimited" } | { kind: "daily"; chars: number };

/** Gemini TTS free tier: about 10 requests a day × 1500 characters per request. */
export const GEMINI_TTS_DAILY_CHARS = 15_000;

const LIMITS: Record<string, VoiceLimit> = {
  gemini_tts: { kind: "daily", chars: GEMINI_TTS_DAILY_CHARS },
};

export const voiceLimit = (provider: string): VoiceLimit => LIMITS[provider] ?? { kind: "unlimited" };

/** Characters of the whole script (what the voice has to read). */
export const scriptChars = (project: Project): number =>
  scriptOf(project).chapters.reduce((sum, c) => sum + c.paragraphs.reduce((s, p) => s + p.text.trim().length, 0), 0);

export interface LimitCheck {
  fits: boolean;
  /** Days of free quota the script needs (1 when it fits). */
  days: number;
}

/** Does a script of `chars` characters fit the voice's free limit in one go? */
export function checkLimit(limit: VoiceLimit, chars: number): LimitCheck {
  if (limit.kind === "unlimited" || chars <= limit.chars) return { fits: true, days: 1 };
  return { fits: false, days: Math.ceil(chars / limit.chars) };
}
