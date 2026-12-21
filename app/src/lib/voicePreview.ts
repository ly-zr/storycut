import { create } from "zustand";
import type { EngineApi } from "../engine/api";
import type { Language, VoiceProviderId, VoiceSettings } from "../engine/types";
import { learnPreviewRate } from "./voiceRate";

/**
 * Voice previews (step 5): a short phrase, so a preview starts quickly, and a cache of the
 * samples for the session, so going back to a voice plays at once.
 */

/** A short phrase of about a second and a half: enough to hear the voice. */
export const PREVIEW_TEXT: Record<Language, string> = {
  en: "In the spring of 1453, the city waited for the dawn.",
  ru: "Весной 1453 года город ждал рассвета.",
  es: "En la primavera de 1453, la ciudad esperaba el amanecer.",
  de: "Im Frühjahr 1453 wartete die Stadt auf den Morgen.",
};

export type PreviewSettings = Omit<VoiceSettings, "split">;

const samples = new Map<string, Promise<string>>();

export const previewKey = (s: PreviewSettings, language: Language, text: string): string =>
  [s.provider, s.voice, s.speed, s.exaggeration ?? "", s.cfg_weight ?? "", language, text].join("|");

/** Length of an audio file in seconds (0 when the browser cannot tell). */
function audioSeconds(url: string): Promise<number> {
  return new Promise((resolve) => {
    if (typeof Audio === "undefined") return resolve(0);
    const el = new Audio();
    el.preload = "metadata";
    el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => resolve(0);
    el.src = url;
  });
}

/**
 * Object URL of a voice sample; the same settings return the cached sample. A failed request
 * is not cached. The sample's length gives the voice a first speech rate (lib/voiceRate.ts).
 */
export function previewUrl(
  client: Pick<EngineApi, "ttsPreview">,
  settings: PreviewSettings,
  language: Language,
  text: string = PREVIEW_TEXT[language],
): Promise<string> {
  const key = previewKey(settings, language, text);
  let url = samples.get(key);
  if (!url) {
    url = (async () => {
      if (!client.ttsPreview) throw new Error("voice previews are not available");
      const made = URL.createObjectURL(await client.ttsPreview(settings, text, language));
      void audioSeconds(made).then((seconds) => learnPreviewRate(settings, text, seconds));
      return made;
    })();
    samples.set(key, url);
    url.catch(() => samples.delete(key));
  }
  return url;
}

// -- favourite voices: one list for every project, kept with the app's settings ------------

const FAVORITES_KEY = "storycut.favoriteVoices";

export interface FavoriteVoice {
  provider: VoiceProviderId;
  voice: string;
  /** The voice's name and language when it was starred, for the settings list. */
  name: string;
  language: Language;
}

export const favoriteId = (v: { provider: string; voice?: string; id?: string }): string => `${v.provider}|${v.voice ?? v.id ?? ""}`;

function loadFavorites(): FavoriteVoice[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(FAVORITES_KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((f): f is FavoriteVoice => !!f && typeof f === "object" && typeof (f as FavoriteVoice).voice === "string")
      : [];
  } catch {
    return [];
  }
}

interface FavoritesState {
  favorites: FavoriteVoice[];
  toggle: (voice: FavoriteVoice) => void;
  remove: (id: string) => void;
}

const persist = (favorites: FavoriteVoice[]) => {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  } catch {
    // Not kept between sessions.
  }
};

export const useFavoriteVoices = create<FavoritesState>((set, get) => ({
  favorites: loadFavorites(),
  toggle: (voice) => {
    const id = favoriteId(voice);
    const before = get().favorites;
    const favorites = before.some((f) => favoriteId(f) === id) ? before.filter((f) => favoriteId(f) !== id) : [...before, voice];
    persist(favorites);
    set({ favorites });
  },
  remove: (id) => {
    const favorites = get().favorites.filter((f) => favoriteId(f) !== id);
    persist(favorites);
    set({ favorites });
  },
}));

/** Favourite voices first (in the order they were starred), then the rest as they were. */
export function favoritesFirst<T extends { provider: string; id: string }>(voices: T[], favorites: FavoriteVoice[]): T[] {
  const order = new Map(favorites.map((f, i) => [favoriteId(f), i]));
  const starred = voices.filter((v) => order.has(favoriteId(v))).sort((a, b) => order.get(favoriteId(a))! - order.get(favoriteId(b))!);
  return [...starred, ...voices.filter((v) => !order.has(favoriteId(v)))];
}
