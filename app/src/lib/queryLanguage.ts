import type { Language } from "../engine/types";

/**
 * The language of a search query the user typed (ADR 0091): media sources understand English
 * best, so a query in another language is translated before the search. Cyrillic is Russian;
 * German and Spanish are told by their letters; anything else is taken as English.
 */
export function queryLanguage(query: string): Language {
  if (/[Ѐ-ӿ]/.test(query)) return "ru";
  if (/[äöüß]/i.test(query)) return "de";
  if (/[ñ¿¡áéíóú]/i.test(query)) return "es";
  return "en";
}
