// Texts of a new graphics clip, in the project's content language (en, ru, es, de). These are
// content, not interface strings: they end up in the video, so they follow the project.

import type { Language } from "../engine/types";
import { TEMPLATES } from "./graphics";

const TEXTS: Record<Language, Record<string, Record<string, string>>> = {
  en: {
    chapter_title: { kicker: "Chapter 1", title: "The fall of the city" },
    big_date: { date: "29 May 1453", caption: "The last day of Constantinople" },
    place_caption: { place: "Constantinople", year: "1453" },
    years_later: { text: "Twenty years later", caption: "1473" },
    year_counter: { from: "1453", to: "1922", caption: "The Ottoman centuries" },
    timeline_events: {
      title: "The fall of Byzantium",
      events: "1204 — Crusaders sack Constantinople\n1261 — The empire is restored\n1453 — The city falls",
    },
    quote: { quote: "I came, I saw, I conquered.", author: "Julius Caesar" },
    key_term: { term: "Theme", definition: "A military province of the Byzantine Empire, governed by a general." },
    lower_third: { name: "Constantine XI Palaiologos", role: "The last Byzantine emperor" },
  },
  ru: {
    chapter_title: { kicker: "Глава 1", title: "Падение города" },
    big_date: { date: "29 мая 1453", caption: "Последний день Константинополя" },
    place_caption: { place: "Константинополь", year: "1453" },
    years_later: { text: "Двадцать лет спустя", caption: "1473" },
    year_counter: { from: "1453", to: "1922", caption: "Османские века" },
    timeline_events: {
      title: "Закат Византии",
      events: "1204 — Крестоносцы берут Константинополь\n1261 — Империя восстановлена\n1453 — Падение города",
    },
    quote: { quote: "Пришёл, увидел, победил.", author: "Юлий Цезарь" },
    key_term: { term: "Фема", definition: "Военно-административный округ Византии во главе со стратегом." },
    lower_third: { name: "Константин XI Палеолог", role: "Последний император Византии" },
  },
  es: {
    chapter_title: { kicker: "Capítulo 1", title: "La caída de la ciudad" },
    big_date: { date: "29 de mayo de 1453", caption: "El último día de Constantinopla" },
    place_caption: { place: "Constantinopla", year: "1453" },
    years_later: { text: "Veinte años después", caption: "1473" },
    year_counter: { from: "1453", to: "1922", caption: "Los siglos otomanos" },
    timeline_events: {
      title: "El ocaso de Bizancio",
      events: "1204 — Los cruzados saquean Constantinopla\n1261 — El imperio se restaura\n1453 — Cae la ciudad",
    },
    quote: { quote: "Llegué, vi, vencí.", author: "Julio César" },
    key_term: { term: "Tema", definition: "Provincia militar del Imperio bizantino, gobernada por un general." },
    lower_third: { name: "Constantino XI Paleólogo", role: "El último emperador bizantino" },
  },
  de: {
    chapter_title: { kicker: "Kapitel 1", title: "Der Fall der Stadt" },
    big_date: { date: "29. Mai 1453", caption: "Der letzte Tag von Konstantinopel" },
    place_caption: { place: "Konstantinopel", year: "1453" },
    years_later: { text: "Zwanzig Jahre später", caption: "1473" },
    year_counter: { from: "1453", to: "1922", caption: "Die osmanischen Jahrhunderte" },
    timeline_events: {
      title: "Der Untergang von Byzanz",
      events: "1204 — Kreuzfahrer plündern Konstantinopel\n1261 — Das Reich wird wiederhergestellt\n1453 — Die Stadt fällt",
    },
    quote: { quote: "Ich kam, ich sah, ich siegte.", author: "Julius Caesar" },
    key_term: { term: "Thema", definition: "Militärprovinz des Byzantinischen Reiches unter einem Strategen." },
    lower_third: { name: "Konstantin XI. Palaiologos", role: "Der letzte byzantinische Kaiser" },
  },
};

/** Texts of a new clip of a template. */
export function defaultParams(templateId: string, lang: Language): Record<string, string> {
  const texts = TEXTS[lang]?.[templateId] ?? TEXTS.en[templateId] ?? {};
  return Object.fromEntries((TEMPLATES[templateId]?.params ?? []).map((p) => [p.key, texts[p.key] ?? ""]));
}
