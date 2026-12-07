// Texts of a new graphics clip, in the project's content language (en, ru, es, de). These are
// content, not interface strings: they end up in the video, so they follow the project.

import type { Language } from "../engine/types";
import { TEMPLATES } from "./graphics";

const TEXTS: Record<Language, Record<string, Record<string, string>>> = {
  en: {
    chapter_title: { kicker: "Chapter 1", title: "The fall of the city" },
    big_date: { date: "29 May 1453", caption: "The last day of Constantinople" },
    place_caption: { place: "Constantinople", year: "1453" },
  },
  ru: {
    chapter_title: { kicker: "Глава 1", title: "Падение города" },
    big_date: { date: "29 мая 1453", caption: "Последний день Константинополя" },
    place_caption: { place: "Константинополь", year: "1453" },
  },
  es: {
    chapter_title: { kicker: "Capítulo 1", title: "La caída de la ciudad" },
    big_date: { date: "29 de mayo de 1453", caption: "El último día de Constantinopla" },
    place_caption: { place: "Constantinopla", year: "1453" },
  },
  de: {
    chapter_title: { kicker: "Kapitel 1", title: "Der Fall der Stadt" },
    big_date: { date: "29. Mai 1453", caption: "Der letzte Tag von Konstantinopel" },
    place_caption: { place: "Konstantinopel", year: "1453" },
  },
};

/** Texts of a new clip of a template. */
export function defaultParams(templateId: string, lang: Language): Record<string, string> {
  const texts = TEXTS[lang]?.[templateId] ?? TEXTS.en[templateId] ?? {};
  return Object.fromEntries((TEMPLATES[templateId]?.params ?? []).map((p) => [p.key, texts[p.key] ?? ""]));
}
