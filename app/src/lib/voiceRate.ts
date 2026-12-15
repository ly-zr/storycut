import type { Language, Project, VoiceSettings } from "../engine/types";
import { countWords, narrationOf, withBrief } from "./wizard";
import { stripMarkup, voiceSettingsOf } from "./voice";

/**
 * The narrator's real speech rate (words per minute), so the script is written to the length
 * that the chosen voice will actually read (no "pace" choice any more).
 *
 * Where the rate comes from, best first:
 * 1. the project's own voice-over made with the current voice (at least MIN_WORDS words);
 * 2. a rate measured before for this voice (voice previews and voice-overs of other projects),
 *    kept in the app's local storage at speed 1;
 * 3. a typical rate of narration in the project's language.
 * Rates of 2 and 3 are multiplied by the voice-over speed.
 */

export const LANGUAGE_RATE: Record<Language, number> = { en: 150, ru: 125, es: 150, de: 125 };
/** A voice-over shorter than this says little about the rate. */
export const MIN_WORDS = 40;
export const RATE_MIN = 60;
export const RATE_MAX = 260;

const STORAGE_KEY = "storycut.voiceRates";
const clampRate = (wpm: number) => Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, wpm)));

export const rateVoiceId = (s: Pick<VoiceSettings, "provider" | "voice">): string => `${s.provider}|${s.voice}`;

type Rates = Record<string, { wpm: number; words: number }>;

function loadRates(): Rates {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Rates) : {};
  } catch {
    return {};
  }
}

/** A rate measured before for a voice, at speed 1. */
export function rememberedRate(voice: Pick<VoiceSettings, "provider" | "voice">): number | null {
  const entry = loadRates()[rateVoiceId(voice)];
  return entry && Number.isFinite(entry.wpm) ? entry.wpm : null;
}

/**
 * Remembers a measured rate of a voice (at speed 1). A longer measurement outweighs a shorter
 * one: a preview phrase only refines the rate until a real voice-over is measured.
 */
export function rememberRate(voice: Pick<VoiceSettings, "provider" | "voice">, wpmAtSpeed1: number, words: number): void {
  if (!Number.isFinite(wpmAtSpeed1) || wpmAtSpeed1 <= 0 || words <= 0) return;
  const rates = loadRates();
  const id = rateVoiceId(voice);
  const before = rates[id];
  const total = Math.min(5000, (before?.words ?? 0) + words);
  const wpm = before ? (before.wpm * before.words + wpmAtSpeed1 * words) / ((before.words ?? 0) + words) : wpmAtSpeed1;
  rates[id] = { wpm: Math.round(wpm * 10) / 10, words: total };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rates));
  } catch {
    // Storage full or off: the rate is measured again next time.
  }
}

/** Words and seconds of speech of the project's voice-over made with the narrator's voice. */
export function measuredSpeech(project: Project): { words: number; seconds: number } {
  const settings = voiceSettingsOf(project);
  const prefix = `${settings.provider}|${settings.voice}|${settings.speed}|`;
  let words = 0;
  let us = 0;
  const chapters = (project.script as { chapters?: { paragraphs?: { audio?: { voice_key?: string; segments?: { text: string; duration_us: number; asset_id: string | null; role?: string | null }[] } | null }[] }[] }).chapters ?? [];
  for (const chapter of chapters)
    for (const paragraph of chapter.paragraphs ?? []) {
      const audio = paragraph.audio;
      if (!audio?.voice_key?.startsWith(prefix)) continue;
      for (const segment of audio.segments ?? []) {
        if (!segment.asset_id || segment.duration_us <= 0 || (segment.role && segment.role !== "narrator")) continue;
        words += countWords(stripMarkup(segment.text));
        us += segment.duration_us;
      }
    }
  return { words, seconds: us / 1_000_000 };
}

export type RateSource = "voiceover" | "voice" | "language";

/** The narrator's speech rate now, and where it comes from. */
export function voiceRate(project: Project): { wpm: number; source: RateSource } {
  const settings = voiceSettingsOf(project);
  const speech = measuredSpeech(project);
  if (speech.words >= MIN_WORDS && speech.seconds > 0) return { wpm: clampRate((speech.words / speech.seconds) * 60), source: "voiceover" };
  const speed = settings.speed > 0 ? settings.speed : 1;
  const remembered = rememberedRate(settings);
  if (remembered) return { wpm: clampRate(remembered * speed), source: "voice" };
  return { wpm: clampRate(LANGUAGE_RATE[project.language] * speed), source: "language" };
}

/** The project with the narration's rate set to the voice's rate; the same project if it is already so. */
export function withVoiceRate(project: Project): Project {
  const { wpm } = voiceRate(project);
  const narration = narrationOf(project);
  if (narration.words_per_minute === wpm) return project;
  return withBrief(project, (b) => ({ ...b, narration: { ...narration, words_per_minute: wpm } }));
}

/** Learns the rate of a voice from its own voice-over in the project (called as fragments arrive). */
export function learnRate(project: Project): void {
  const settings = voiceSettingsOf(project);
  const speech = measuredSpeech(project);
  if (speech.words < MIN_WORDS || speech.seconds <= 0) return;
  const speed = settings.speed > 0 ? settings.speed : 1;
  const wpm = ((speech.words / speech.seconds) * 60) / speed;
  // Replace (not average) with the project's own measurement: it is the most reliable.
  const rates = loadRates();
  rates[rateVoiceId(settings)] = { wpm: Math.round(wpm * 10) / 10, words: Math.min(5000, speech.words) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rates));
  } catch {
    // Not kept: measured again from the voice-over.
  }
}

/** A preview of a voice: words of the phrase and the audio's length give a first rate. */
export function learnPreviewRate(voice: Pick<VoiceSettings, "provider" | "voice" | "speed">, text: string, seconds: number): void {
  const words = countWords(stripMarkup(text));
  if (!words || seconds <= 0.5) return;
  const speed = voice.speed > 0 ? voice.speed : 1;
  // Leading and trailing silence of a short phrase: about 0.3 s.
  const speech = Math.max(0.5, seconds - 0.3);
  rememberRate(voice, ((words / speech) * 60) / speed, words);
}
