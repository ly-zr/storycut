// Texts of a new graphics clip, in the project's content language (en, ru, es, de). These are
// content, not interface strings: they end up in the video, so they follow the project.

import type { Language } from "../engine/types";
import { TEMPLATES } from "./graphics";

const TEXTS: Record<Language, Record<string, Record<string, string>>> = {
  en: {
    // Atmosphere layers have no texts, only an amount; other languages take these.
    atmo_dust: { amount: "60" },
    atmo_embers: { amount: "60" },
    atmo_smoke: { amount: "60" },
    atmo_glints: { amount: "60" },
    atmo_fog: { amount: "60" },
    atmo_snow: { amount: "60" },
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
    bullet_list: { title: "Why the empire fell", items: "An empty treasury\nCivil wars\nThe loss of Anatolia\nA new kind of artillery", style: "bullets", times: "" },
    versus: { title: "Two ways to win", label_a: "Rome", points_a: "Heavy infantry\nRoads and forts\nCitizen soldiers", label_b: "Carthage", points_b: "Mercenaries\nWar elephants\nA great fleet" },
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
    army_compare: { title: "Battle of Cannae, 216 BC", forces: "Romans — 86,000\nCarthaginians — 50,000", arm: "infantry", era: "auto" },
    stat_counter: { value: "50,000", caption: "people were left in the city when the siege began" },
    family_tree: {
      title: "The last Palaiologoi",
      people:
        "Manuel II — 1350–1425\n  John VIII — 1392–1448\n  Theodore II — 1396–1448\n  * Constantine XI — 1405–1453\n  Thomas — 1409–1465\n    Andreas — 1453–1502\n    Sophia Palaiologina — wife of Ivan III",
    },
    hierarchy: {
      title: "The Ottoman army at Constantinople, 1453",
      outline:
        "Sultan Mehmed II\n  Grand vizier — Çandarlı Halil Pasha\n  Janissaries — the sultan's guard\n  Rumelian army — Karaca Pasha\n  Anatolian army — Ishak Pasha\n  Fleet — Baltaoğlu Süleyman",
    },
    cause_effect: {
      title: "Why Constantinople fell",
      steps: "The Ottomans close the Bosporus\nUrban's great cannon + No help from the West\nThe city falls — 29 May 1453\nThe end of Byzantium",
    },
    detail_outline: { area: "40 30 20 30", label: "The chain across the Golden Horn" },
    magnifier: { area: "55 30 16 28", label: "The sultan's tughra" },
    pointer: { point: "30 62", label: "The Theodosian Walls" },
    document_frame: { area: "32 12 36 60", caption: "Mehmed II's charter to Galata", source: "1 June 1453" },
    map_region: { title: "The Balkans and Asia Minor", caption: "Present-day borders", regions: "Greece\nBulgaria\nTurkey" },
    map_places: { title: "The Ottoman capitals", places: "Bursa\nEdirne\nConstantinople — Istanbul" },
    map_zoom: { target: "Istanbul", label: "Constantinople", caption: "1453" },
    map_borders: { title: "Europe under Napoleon", date_before: "1801", date_after: "1812", regions: "France" },
    map_route: { title: "The Fourth Crusade", caption: "1202–1204", routes: "Crusaders: Venice ~ Zara — Zadar ~ Corfu — 39.62, 19.92 ~ Constantinople — Istanbul" },
    battle_scheme: {
      title: "Battle of Cannae",
      caption: "216 BC",
      battlefield: "Cannae — 41.306, 16.132",
      units: "Rome | infantry | Legions | -4 1.6 > -4 0.9 > -4 0.6\nRome | cavalry | Roman horse | -7 1.6 > . > -7.6 3.2 ×\nRome | cavalry | Allied horse | -1 1.6 > . > -0.4 3.2 ×\nCarthage | infantry | Hannibal | -4 -0.8 > -4 -0.3 > -4 -0.6\nCarthage | cavalry | Hasdrubal | -7 -0.8 > -7 0.6 > -7 1.9 > -5 1.9\nCarthage | cavalry | Numidians | -1 -0.8 > -1 0.6 > -1 1.9 > -3 1.9",
      era: "auto",
    },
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
    bullet_list: { title: "Почему пала империя", items: "Пустая казна\nГражданские войны\nПотеря Анатолии\nНовая артиллерия", style: "bullets", times: "" },
    versus: { title: "Два способа победить", label_a: "Рим", points_a: "Тяжёлая пехота\nДороги и крепости\nГраждане-солдаты", label_b: "Карфаген", points_b: "Наёмники\nБоевые слоны\nСильный флот" },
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
    army_compare: { title: "Битва при Каннах, 216 до н. э.", forces: "Римляне — 86 000\nКарфагеняне — 50 000", arm: "infantry", era: "auto" },
    stat_counter: { value: "50 000", caption: "жителей оставалось в городе к началу осады" },
    family_tree: {
      title: "Последние Палеологи",
      people:
        "Мануил II — 1350–1425\n  Иоанн VIII — 1392–1448\n  Феодор II — 1396–1448\n  * Константин XI — 1405–1453\n  Фома — 1409–1465\n    Андрей — 1453–1502\n    Софья Палеолог — жена Ивана III",
    },
    hierarchy: {
      title: "Османская армия под Константинополем, 1453",
      outline:
        "Султан Мехмед II\n  Великий визирь — Чандарлы Халил-паша\n  Янычары — гвардия султана\n  Румелийское войско — Караджа-паша\n  Анатолийское войско — Исхак-паша\n  Флот — Балтаоглу Сулейман",
    },
    cause_effect: {
      title: "Почему пал Константинополь",
      steps: "Османы перекрывают Босфор\nПушки Урбана + Запад не прислал помощи\nГород пал — 29 мая 1453\nКонец Византии",
    },
    detail_outline: { area: "40 30 20 30", label: "Цепь через Золотой Рог" },
    magnifier: { area: "55 30 16 28", label: "Тугра султана" },
    pointer: { point: "30 62", label: "Феодосиевы стены" },
    document_frame: { area: "32 12 36 60", caption: "Грамота Мехмеда II генуэзцам Галаты", source: "1 июня 1453" },
    map_region: { title: "Балканы и Малая Азия", caption: "Современные границы", regions: "Греция\nБолгария\nТурция" },
    map_places: { title: "Столицы османов", places: "Бурса\nЭдирне\nКонстантинополь — Стамбул" },
    map_zoom: { target: "Стамбул", label: "Константинополь", caption: "1453" },
    map_borders: { title: "Европа при Наполеоне", date_before: "1801", date_after: "1812", regions: "Франция" },
    map_route: { title: "Четвёртый крестовый поход", caption: "1202–1204", routes: "Крестоносцы: Венеция ~ Зара — Задар ~ Корфу — 39.62, 19.92 ~ Константинополь — Стамбул" },
    battle_scheme: {
      title: "Битва при Каннах",
      caption: "216 до н. э.",
      battlefield: "Канны — 41.306, 16.132",
      units: "Рим | пехота | Легионы | -4 1.6 > -4 0.9 > -4 0.6\nРим | конница | Римские всадники | -7 1.6 > . > -7.6 3.2 ×\nРим | конница | Союзники | -1 1.6 > . > -0.4 3.2 ×\nКарфаген | пехота | Ганнибал | -4 -0.8 > -4 -0.3 > -4 -0.6\nКарфаген | конница | Гасдрубал | -7 -0.8 > -7 0.6 > -7 1.9 > -5 1.9\nКарфаген | конница | Нумидийцы | -1 -0.8 > -1 0.6 > -1 1.9 > -3 1.9",
      era: "auto",
    },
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
    bullet_list: { title: "Por qué cayó el imperio", items: "Un tesoro vacío\nGuerras civiles\nLa pérdida de Anatolia\nUna nueva artillería", style: "bullets", times: "" },
    versus: { title: "Dos formas de vencer", label_a: "Roma", points_a: "Infantería pesada\nCalzadas y fuertes\nCiudadanos soldados", label_b: "Cartago", points_b: "Mercenarios\nElefantes de guerra\nUna gran flota" },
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
    army_compare: { title: "Batalla de Cannas, 216 a. C.", forces: "Romanos — 86 000\nCartagineses — 50 000", arm: "infantry", era: "auto" },
    stat_counter: { value: "50 000", caption: "habitantes quedaban en la ciudad al comenzar el asedio" },
    family_tree: {
      title: "Los últimos Paleólogos",
      people:
        "Manuel II — 1350–1425\n  Juan VIII — 1392–1448\n  Teodoro II — 1396–1448\n  * Constantino XI — 1405–1453\n  Tomás — 1409–1465\n    Andrés — 1453–1502\n    Sofía Paleóloga — esposa de Iván III",
    },
    hierarchy: {
      title: "El ejército otomano ante Constantinopla, 1453",
      outline:
        "Sultán Mehmed II\n  Gran visir — Çandarlı Halil Pachá\n  Jenízaros — la guardia del sultán\n  Ejército de Rumelia — Karaca Pachá\n  Ejército de Anatolia — Ishak Pachá\n  Flota — Baltaoğlu Süleyman",
    },
    cause_effect: {
      title: "Por qué cayó Constantinopla",
      steps: "Los otomanos cierran el Bósforo\nLos cañones de Urbano + Occidente no envía ayuda\nCae la ciudad — 29 de mayo de 1453\nEl fin de Bizancio",
    },
    detail_outline: { area: "40 30 20 30", label: "La cadena del Cuerno de Oro" },
    magnifier: { area: "55 30 16 28", label: "La tughra del sultán" },
    pointer: { point: "30 62", label: "Las murallas de Teodosio" },
    document_frame: { area: "32 12 36 60", caption: "La carta de Mehmed II a Gálata", source: "1 de junio de 1453" },
    map_region: { title: "Los Balcanes y Asia Menor", caption: "Fronteras actuales", regions: "Grecia\nBulgaria\nTurquía" },
    map_places: { title: "Las capitales otomanas", places: "Bursa\nEdirne\nConstantinopla — Estambul" },
    map_zoom: { target: "Estambul", label: "Constantinopla", caption: "1453" },
    map_borders: { title: "Europa bajo Napoleón", date_before: "1801", date_after: "1812", regions: "Francia" },
    map_route: { title: "La Cuarta Cruzada", caption: "1202–1204", routes: "Cruzados: Venecia ~ Zara — Zadar ~ Corfú — 39.62, 19.92 ~ Constantinopla — Estambul" },
    battle_scheme: {
      title: "Batalla de Cannas",
      caption: "216 a. C.",
      battlefield: "Cannas — 41.306, 16.132",
      units: "Roma | infantería | Legiones | -4 1.6 > -4 0.9 > -4 0.6\nRoma | caballería | Jinetes romanos | -7 1.6 > . > -7.6 3.2 ×\nRoma | caballería | Aliados | -1 1.6 > . > -0.4 3.2 ×\nCartago | infantería | Aníbal | -4 -0.8 > -4 -0.3 > -4 -0.6\nCartago | caballería | Asdrúbal | -7 -0.8 > -7 0.6 > -7 1.9 > -5 1.9\nCartago | caballería | Númidas | -1 -0.8 > -1 0.6 > -1 1.9 > -3 1.9",
      era: "auto",
    },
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
    bullet_list: { title: "Warum das Reich fiel", items: "Eine leere Staatskasse\nBürgerkriege\nDer Verlust Anatoliens\nEine neue Artillerie", style: "bullets", times: "" },
    versus: { title: "Zwei Wege zum Sieg", label_a: "Rom", points_a: "Schwere Infanterie\nStraßen und Festungen\nBürgersoldaten", label_b: "Karthago", points_b: "Söldner\nKriegselefanten\nEine große Flotte" },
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
    army_compare: { title: "Schlacht bei Cannae, 216 v. Chr.", forces: "Römer — 86.000\nKarthager — 50.000", arm: "infantry", era: "auto" },
    stat_counter: { value: "50.000", caption: "Einwohner waren zu Beginn der Belagerung noch in der Stadt" },
    family_tree: {
      title: "Die letzten Palaiologen",
      people:
        "Manuel II. — 1350–1425\n  Johannes VIII. — 1392–1448\n  Theodor II. — 1396–1448\n  * Konstantin XI. — 1405–1453\n  Thomas — 1409–1465\n    Andreas — 1453–1502\n    Sophia Palaiologina — Ehefrau Iwans III.",
    },
    hierarchy: {
      title: "Das osmanische Heer vor Konstantinopel, 1453",
      outline:
        "Sultan Mehmed II.\n  Großwesir — Çandarlı Halil Pascha\n  Janitscharen — Garde des Sultans\n  Rumelisches Heer — Karaca Pascha\n  Anatolisches Heer — İshak Pascha\n  Flotte — Baltaoğlu Süleyman",
    },
    cause_effect: {
      title: "Warum Konstantinopel fiel",
      steps: "Die Osmanen sperren den Bosporus\nUrbans Kanonen + Keine Hilfe aus dem Westen\nDie Stadt fällt — 29. Mai 1453\nDas Ende von Byzanz",
    },
    detail_outline: { area: "40 30 20 30", label: "Die Kette über dem Goldenen Horn" },
    magnifier: { area: "55 30 16 28", label: "Die Tughra des Sultans" },
    pointer: { point: "30 62", label: "Die Theodosianische Mauer" },
    document_frame: { area: "32 12 36 60", caption: "Mehmeds II. Schutzbrief für Galata", source: "1. Juni 1453" },
    map_region: { title: "Der Balkan und Kleinasien", caption: "Heutige Grenzen", regions: "Griechenland\nBulgarien\nTürkei" },
    map_places: { title: "Die osmanischen Hauptstädte", places: "Bursa\nEdirne\nKonstantinopel — Istanbul" },
    map_zoom: { target: "Istanbul", label: "Konstantinopel", caption: "1453" },
    map_borders: { title: "Europa unter Napoleon", date_before: "1801", date_after: "1812", regions: "Frankreich" },
    map_route: { title: "Der Vierte Kreuzzug", caption: "1202–1204", routes: "Kreuzfahrer: Venedig ~ Zara — Zadar ~ Korfu — 39.62, 19.92 ~ Konstantinopel — Istanbul" },
    battle_scheme: {
      title: "Schlacht bei Cannae",
      caption: "216 v. Chr.",
      battlefield: "Cannae — 41.306, 16.132",
      units: "Rom | Infanterie | Legionen | -4 1.6 > -4 0.9 > -4 0.6\nRom | Reiterei | Römische Reiter | -7 1.6 > . > -7.6 3.2 ×\nRom | Reiterei | Verbündete | -1 1.6 > . > -0.4 3.2 ×\nKarthago | Infanterie | Hannibal | -4 -0.8 > -4 -0.3 > -4 -0.6\nKarthago | Reiterei | Hasdrubal | -7 -0.8 > -7 0.6 > -7 1.9 > -5 1.9\nKarthago | Reiterei | Numider | -1 -0.8 > -1 0.6 > -1 1.9 > -3 1.9",
      era: "auto",
    },
  },
};

/** Texts of a new clip of a template. */
export function defaultParams(templateId: string, lang: Language): Record<string, string> {
  const texts = TEXTS[lang]?.[templateId] ?? TEXTS.en[templateId] ?? {};
  return Object.fromEntries((TEMPLATES[templateId]?.params ?? []).map((p) => [p.key, texts[p.key] ?? p.options?.[0] ?? (p.range ? String(p.range[0]) : "")]));
}
