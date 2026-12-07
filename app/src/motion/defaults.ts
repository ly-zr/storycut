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
    bar_chart: {
      title: "Mobilised in the First World War",
      items: "Russia — 12\nGermany — 11\nBritish Empire — 8.9\nFrance — 8.4\nAustria-Hungary — 7.8\nItaly — 5.6",
      unit: "Millions of men",
    },
    line_chart: {
      title: "World population",
      points: "1800 — 1\n1900 — 1.6\n1950 — 2.5\n1975 — 4.1\n2000 — 6.1\n2020 — 7.8",
      unit: "Billions of people",
    },
    pie_chart: { title: "What the air is made of", items: "Nitrogen — 78\nOxygen — 21\nArgon and other gases — 1" },
    number_compare: { title: "The siege of Constantinople, 1453", label_a: "Ottoman army", value_a: "80,000", label_b: "Defenders of the city", value_b: "7,000" },
    stat_counter: { value: "50,000", caption: "people were left in the city when the siege began" },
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
    bar_chart: {
      title: "Мобилизовано в Первую мировую",
      items: "Россия — 12\nГермания — 11\nБританская империя — 8,9\nФранция — 8,4\nАвстро-Венгрия — 7,8\nИталия — 5,6",
      unit: "Миллионов человек",
    },
    line_chart: {
      title: "Население Земли",
      points: "1800 — 1\n1900 — 1,6\n1950 — 2,5\n1975 — 4,1\n2000 — 6,1\n2020 — 7,8",
      unit: "Миллиардов человек",
    },
    pie_chart: { title: "Из чего состоит воздух", items: "Азот — 78\nКислород — 21\nАргон и другие газы — 1" },
    number_compare: { title: "Осада Константинополя, 1453", label_a: "Османская армия", value_a: "80 000", label_b: "Защитники города", value_b: "7 000" },
    stat_counter: { value: "50 000", caption: "жителей оставалось в городе к началу осады" },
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
    bar_chart: {
      title: "Movilizados en la Primera Guerra Mundial",
      items: "Rusia — 12\nAlemania — 11\nImperio británico — 8,9\nFrancia — 8,4\nAustria-Hungría — 7,8\nItalia — 5,6",
      unit: "Millones de hombres",
    },
    line_chart: {
      title: "Población mundial",
      points: "1800 — 1\n1900 — 1,6\n1950 — 2,5\n1975 — 4,1\n2000 — 6,1\n2020 — 7,8",
      unit: "Miles de millones de personas",
    },
    pie_chart: { title: "De qué está hecho el aire", items: "Nitrógeno — 78\nOxígeno — 21\nArgón y otros gases — 1" },
    number_compare: { title: "El asedio de Constantinopla, 1453", label_a: "Ejército otomano", value_a: "80 000", label_b: "Defensores de la ciudad", value_b: "7000" },
    stat_counter: { value: "50 000", caption: "habitantes quedaban en la ciudad al comenzar el asedio" },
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
    bar_chart: {
      title: "Mobilisiert im Ersten Weltkrieg",
      items: "Russland — 12\nDeutschland — 11\nBritisches Weltreich — 8,9\nFrankreich — 8,4\nÖsterreich-Ungarn — 7,8\nItalien — 5,6",
      unit: "Millionen Mann",
    },
    line_chart: {
      title: "Weltbevölkerung",
      points: "1800 — 1\n1900 — 1,6\n1950 — 2,5\n1975 — 4,1\n2000 — 6,1\n2020 — 7,8",
      unit: "Milliarden Menschen",
    },
    pie_chart: { title: "Woraus die Luft besteht", items: "Stickstoff — 78\nSauerstoff — 21\nArgon und andere Gase — 1" },
    number_compare: { title: "Die Belagerung Konstantinopels, 1453", label_a: "Osmanisches Heer", value_a: "80.000", label_b: "Verteidiger der Stadt", value_b: "7.000" },
    stat_counter: { value: "50.000", caption: "Einwohner waren zu Beginn der Belagerung noch in der Stadt" },
  },
};

/** Texts of a new clip of a template. */
export function defaultParams(templateId: string, lang: Language): Record<string, string> {
  const texts = TEXTS[lang]?.[templateId] ?? TEXTS.en[templateId] ?? {};
  return Object.fromEntries((TEMPLATES[templateId]?.params ?? []).map((p) => [p.key, texts[p.key] ?? ""]));
}
