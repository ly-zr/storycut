# Формат проекта

Файл `project.storycut.json` — единственный источник правды. В формате есть поле
`schema_version`; при обновлении схемы движок выполняет миграцию (`engine/storycut_engine/project/migrations/`).

Время хранится в **микросекундах (int)**, чтобы избежать ошибок округления float
на часовых таймлайнах. Пути указываются относительно папки проекта.

## Верхний уровень

```jsonc
{
  "schema_version": 1,
  "id": "uuid",
  "title": "Падение Константинополя",
  "language": "ru",
  "settings": {
    "resolution": [1920, 1080],   // шортс: [1080, 1920] (ADR 0087)
    "fps": 30,
    "sample_rate": 48000
  },
  "brief": { /* шаги 1–3: тема, параметры повествования, выбранная концепция */ },
  "style_bible": { /* technique, era, palette, negative, characters[]: id, name, aliases,
                     appearance, reference, seed — ADR 0046 */ },
  "script": { "chapters": [ /* Chapter */ ],
              "ambience": { "<kind>": AmbienceSound },     // записи атмосферы (ADR 0036)
              "spot_sounds": { "<kind>": AmbienceSound },  // записи точечных эффектов (ADR 0037)
              "sfx_density": "moderate" },                 // minimal | moderate | cinematic
  "facts": [ /* FactClaim — проверенные утверждения сценария (ADR 0056) */ ],
  "pronunciation": { "ru": { "Константин XI": "Константи́н Оди́ннадцатый" } },
  "stress": { "ru": {                    // авторасстановка ударений (ADR 0041), только слова сценария
    "auto": true,                        // голос читает слова с этими ударениями
    "words": { "москва": "москва́", "черный": "чёрный" },
    "homographs": { "замок": ["за́мок", "замо́к"] },   // ударение по смыслу: решают голос или словарь
    "missing": ["абырвалг"],             // нет в словаре — читаются как написаны
    "source": "ruaccent@b78ae5e" } },
  "voices": { "narrator": { "provider": "piper", "voice": "ru_RU-denis-medium", "speed": 1.0 },
              "quote":    { "provider": "chatterbox", "voice": "…" } },
  "scenes": [ /* Scene */ ],
  "assets": { "<asset_id>": { /* Asset */ } },
  "timeline": { /* Timeline */ },
  "variants": { "en": LanguageVersion },   // версии на других языках (ADR 0063)
  "translation": { "from": "ru",           // открытая версия переведена с этого языка
                   "glossary": [ { "source": "Мехмед II", "target": "Mehmed II" } ],
                   "title_done": true, "texts_job_id": null, "texts_error": null,
                   "graphics_job_id": null, "graphics_ids": [],  // перевод текстов графики
                   "graphics_error": null } | null,                // (ADR 0064)
  "publish": { "render": RenderState,       // последний экспорт (ADR 0008; stems — ADR 0067)
               "youtube": YoutubePackage },  // пакет для YouTube (ADR 0065)
  "shorts": ShortsState                     // шортсы из этого видео (ADR 0088)
}
```

```jsonc
YoutubePackage {                    // своё у каждой языковой версии
  "job_id": null, "error": null,    // задача publish.youtube
  "titles": ["5 вариантов от ИИ"], "title": "выбранный или свой заголовок",
  "description": "слова описания (главы, источники и атрибуции добавляются при выводе)",
  "tags": ["…"], "thumbnail_texts": ["3 текста для превью"],
  "thumbnails": [ { "text": "свой текст", "layout": "left|bottom|center",  // правки автора
                   "asset_id": "кадр" } ],                                  // (ADR 0066)
  "saved": { "folder": "renders/youtube-ru", "absolute_path", "at" } | null
}
```

## Шортсы из длинного видео

```jsonc
ShortsState {                     // ADR 0088
  "items": [ { "id", "title", "description", "hashtags": ["история"],
               "start_us", "end_us",          // кусок таймлайна длинного видео
               "timeline": Timeline,          // свой монтаж 9:16 (у открытого — в проекте)
               "publish": { "render": RenderState }, "created_at" } ],
  "open": { "id", "timeline", "resolution", "publish" } | null,  // части длинного видео,
                                                                // пока открыт шортс
  "job_id": null, "error": null,  // задача shorts.pick
  "count": 3, "max_s": 60         // что спросили в последний раз
}
```

Клип с `params.fit = "blur"` показывает картинку целиком во всю ширину кадра на её же
размытом и затемнённом фоне (шортсы из длинного видео).

## Языковые версии

```jsonc
LanguageVersion {                 // ADR 0063: только то, что принадлежит языку
  "title",
  "chapters": { "<chapter_id>": { "title", "paragraphs": [Paragraph], "job_id", "error",
                                  "facts_job_id", "facts_error", "facts_checked", "spots",
                                  "translated" } },
  "scenes":   { "<scene_id>": { "text", "first_word", "word_count", "paragraph_ids",
                                "start_us", "end_us", "overlays", "overlays_checked", … } },
  "voices", "facts", "timeline", "publish", "translation"
}
```

Открытая версия лежит в проекте как обычно; переключение языка меняет эти части местами.
У переведённой версии главы получают `translated` (false, пока идёт `script.translate` в
`job_id`), а абзацы — `pieces`: число слов в частях, на которые абзац источника режется
границами сцен. По ним сцены перевода получают свои слова.

## Бриф (шаги 1–3)

```jsonc
brief {
  "query": "что-то про средневековье",
  "topics": [Topic],                       // предложенные темы
  "topic": Topic | null,                   // выбранная (или своя) тема
  "narration": { "genre": "documentary", "style": "dramatic", "mood": "epic",
                 "pace": "slow|medium|fast", "audience": "general", "duration_min": 20,
                 "shot_length": "short|medium|long" },  // сцены 5–8 / 8–12 / 10–15 с (ADR 0062)
  "concepts": [Concept],                   // предложенные концепции
  "concept": Concept | null,               // выбранная и отредактированная концепция
  "series": { "id", "name",               // пресет серии, из которого создан проект (ADR 0059)
              "transitions": { "soft": { "fade": 3, "cut": 2 }, "chapter": { … } } | null,
              "look": [Filter] },            // переходы и цвет кадра для автосборки
  "bookends": { "intro": { "asset_id", "duration_us" } | null,   // интро и аутро (ADR 0060):
                "outro": { "asset_id", "duration_us" } | null }, // видео или картинка медиатеки
  "jobs":   { "topics"?: "job_id", "concepts"?: "job_id", "concept"?: "job_id" },
  "errors": { "topics"?: "текст ошибки", … }
}
Topic   { "title", "summary", "hook", "visual_richness": 1..5 }
Concept { "title", "logline", "angle", "chapters": [ { "title", "beats": ["…"] } ] }
```

`jobs` — задачи, результат которых ещё не записан в проект. Задачи сами проект не меняют:
результат применяет интерфейс ([ADR 0003](decisions/0003-text-ai-providers.md)).

## Сценарий

```jsonc
Chapter   { "id", "title", "beats": ["…"], "paragraphs": [Paragraph],
            "job_id": "задача script.chapter, пишущая главу" | null, "error": null,
            "music": ChapterMusic,          // музыка главы (ADR 0033–0035)
            "ambience": { "beds": [ { "from_scene_id", "to_scene_id", "kind": "rain" } ],
                          "checked": false, "job_id": null, "error": null },  // ADR 0036
            "spots": { "cues": [ { "scene_id", "anchor": "ударили пушки", "kind": "cannon",
                                   "strength": 1 | 2 | 3 } ],
                       "checked": false, "job_id": null, "error": null },  // ADR 0037
            "facts_job_id": "задача facts.check" | null, "facts_error": null,
            "facts_checked": false }                                // ADR 0056
AmbienceSound { "candidates": [MediaCandidate], "asset_id", "candidate_id",
                "loudness_lufs": -30.5 | null, "job_id": null, "error": null }
Paragraph { "id", "text", "stale": false,
            "pending": { "job_id", "original": "переписываемый фрагмент" } | null, "error": null,
            "audio": ParagraphAudio | null,
            "pronunciation": { "замок": "за́мок" } }   // словарь абзаца, необязательно (ADR 0040)
FactClaim { "id", "chapter_id", "paragraph_id",
            "quote": "слова сценария, где сказано утверждение",
            "claim": "утверждение одной фразой по-английски",
            "status": "confirmed | not_found | contradicts",
            "found": "что говорит источник (для contradicts), на языке проекта",
            "sources": [ { "kind": "wikipedia | wikidata", "title", "url" } ],
            "dismissed": false }   // скрыто автором; источник остаётся в списке (ADR 0056)
```

Список источников проекта не хранится отдельно: это источники всех утверждений в порядке
глав, каждый один раз. Новая проверка главы заменяет её утверждения.

## Озвучка (шаг 5)

```jsonc
voices.narrator { "provider": "edge|piper|chatterbox", "voice": "ru-RU-DmitryNeural", "speed": 1.0,
                  "split": "paragraph|sentence",
                  "exaggeration": 0.5, "cfg_weight": 0.5 }   // последние два — только Chatterbox (ADR 0038)
voices.<роль> { "provider", "voice" }   // голос роли из разметки [[voice:роль]]; темп и
                                        // выразительность — как у рассказчика (ADR 0039)
ParagraphAudio {
  "source_text": "текст абзаца на момент озвучки",
  "voice_key": "edge|ru-RU-DmitryNeural|1|paragraph",   // другой текст или голос → «устарело»;
                     // у абзаца с ролями через «||» добавлены ключи их голосов (ADR 0039)
  "segments": [ { "id", "text", "asset_id", "duration_us", "pause_after_us",
                  "role": "quote" | null, "emotion": "tense" | "1.4" | null,   // из разметки
                  "spoken": "текст, отправленный голосу: словари и ударения применены",  // ADR 0040
                  "job_id": null, "error": null,
                  "words": [ { "text": "Город", "start_us": 0, "end_us": 400000 } ] | null,
                  "words_match": 0.95 } ],   // доля слов, распознанных как в тексте
  "job_id": "задача voice.synthesize для всего абзаца" | null, "error": null,
  "align_job_id": "задача voice.align" | null, "align_error": null
}
```

Каждый фрагмент — ассет `kind: "audio"` с `origin.type: "generated"`, `provider`, `model`
(голос) и `prompt` (текст). Файлы лежат в `generated/voice/`. Подробности → [ADR 0004](decisions/0004-voice-over.md).

`words` — тайминги каждого слова текста фрагмента от начала его аудио. Слова берутся из
сценария, время — из распознавания речи; при новой озвучке фрагмента тайминги сбрасываются
→ [ADR 0005](decisions/0005-word-timings.md).

## Сцена (шаги 6–7)

```jsonc
Scene {
  "id", "chapter_id", "paragraph_ids": [],
  "first_word": { "paragraph_id", "index" }, "word_count",  // какие слова сценария
  "text": "слова сцены, как в сценарии",
  "start_us", "end_us",                     // на шкале озвучки; сцены идут без дыр
  "visual_description", "search_queries": [], "image_prompt",
  "shot_type": "archive_photo|painting|footage|map|generated|graphic",
  "motion": { "type": "ken_burns|parallax|static", "params": {} },
  "candidates": [MediaCandidate],          // найденное, лучшее первым (файлы не скачаны)
  "chosen": "asset_id" | null, "chosen_candidate": "wikimedia:123" | null,
  "overlays": [OverlaySuggestion],         // графика, предложенная по тексту сцены (не больше одной)
  "overlays_checked": true,                // текст сцены прочитан (пустой список — ничего не нашлось)
  "overlays_job_id", "overlays_error",     // overlays.suggest (ADR 0031)
  "describe_job_id", "describe_error",     // storyboard.describe
  "media_job_id", "media_error"            // media.search / media.download
}
OverlaySuggestion { "id", "kind": "date|quote|number|comparison|list|term|person|place|route|kinship|cause",
                    "template_id", "anchor": "слова сцены", "params": { "текст шаблона": "…" } }
Клип графики, поставленный из предложения, хранит в params.suggestion { "id", "kind", "anchor",
"pending" }; pending — ещё не принят. Интервал расстановки — params.auto_gap_s дорожки графики.
MediaCandidate { "id", "provider", "kind": "image|video", "title", "page_url", "thumb_url",
                 "download_url", "width", "height", "duration_us", "author",
                 "license": "PD|CC0|CC-BY-4.0|CC-BY-SA-3.0|Pexels|Pixabay|Generated", "license_url",
                 "attribution", "rank",
                 "prompt", "seed", "model", "path" }   // последние — у сгенерированных (ADR 0042)
```

Сгенерированная картинка (`image.generate`, ComfyUI) сразу лежит в `media/`: у кандидата пустой
`thumb_url`, а `path` — её файл в проекте (по нему строится миниатюра). Ассет получает
`origin.type: "generated"`, `license: "Generated"`, промпт, seed и модель.

Шкала озвучки: абзацы друг за другом с паузой 0,3 с, главы — 1 с. Выбранная картинка —
ассет `image`/`video` в `media/` с `origin.type: "archive"` (Wikimedia) или `"stock"`.
Подробности → [ADR 0006](decisions/0006-storyboard-and-media-search.md).

## Ассет

```jsonc
Asset {
  "id", "kind": "image|video|audio",
  "path": "media/…", "proxy_path": "proxies/…",   // прокси для превью (ADR 0010) или null
  "width", "height", "duration_us",
  "origin": {
    "type": "archive|stock|generated|user|manual_ai",
    "provider": "wikimedia", "url": "…", "author": "…",
    "license": "CC-BY-SA-4.0", "attribution": "готовая строка для описания",
    "prompt": "…", "seed": 123, "model": "sdxl-lightning"   // для generated (картинки ComfyUI, музыка ACE-Step)
  }
}
```

Свои файлы пользователя копируются в `media/own_<имя>.<расш>` задачей `media.import` и
получают `origin.type: "user"` с `license: null` (за права отвечает пользователь)
→ [ADR 0015](decisions/0015-media-library-replace.md).

## Таймлайн

```jsonc
Timeline {
  "duration_us",
  "tracks": [ Track ],          // порядок = порядок отрисовки
  "markers": [ { "at_us", "label", "kind": "chapter|note" } ]
}
Track {
  "id", "kind": "graphics|overlay_video|main_video|voice|music|sfx|subtitles",
  "muted": false, "locked": false, "volume_db": 0,
  "params": {},                 // у дорожки субтитров: { "style": SubtitleStyle } (ADR 0016);
                                // у дорожки графики: { "theme": "cinematic" } — или staff,
                                // analytic, noir, science, legend (ADR 0018, 0019);
                                // дорожка эффектов «Атмосфера»: { "ambience": true } (ADR 0036);
                                // графическая «Атмосфера кадра» (слои пыли, тумана…):
                                // { "atmosphere": true } (ADR 0103);
                                // дорожка «Эффекты» (точечные звуки): { "spots": true } (ADR 0037);
                                // у основного видео: { "scene_times": { "<scene_id>": [start_us,
                                // end_us] } } — время сцен (от начала речи), под которое лежат
                                // графика, доп. видео, музыка и эффекты (ADR 0064)
  "clips": [ Clip ]
}
Clip {
  "id", "asset_id" | "template_id",
  "start_us",                   // позиция на таймлайне
  "in_us", "out_us",            // фрагмент исходника; у картинки — сколько её держать,
                                // у видео out_us дальше конца исходника = держать последний кадр
  "speed": 1.0,
  "transform": { "scale", "x", "y", "rotation", "crop": [l,t,r,b] },
                                // масштаб 0.05..8 вокруг центра; x, y — сдвиг в долях кадра;
                                // rotation — градусы по часовой; crop — доли исходника 0..0.45
                                // → timeline.md#трансформация-клипа
  "motion": MotionKenBurns | null,  // Кен Бёрнс; параллакс — этап 4
  "opacity": 1.0, "fade_in_us", "fade_out_us",
  "filters": [ { "type": "blur|lut|eq|color|vignette|grain", "params": {} } ],
                                // параметры → timeline.md#фильтры-набор-этапа-2; у lut
                                // params.path — файл в luts/ проекта
  "transition_in": { "type": "xfade:fade", "duration_us" } | null,  // перекрытие с предыдущим клипом
  "audio": { "volume_db", "fade_in_us", "fade_out_us", "ducking": true },  // ducking — тише под
                                // голосом на глубину дорожки (params.duck = {on, depth_db}
                                // у «Музыки» и «Эффектов», ADR 0032); envelope —
                                // ключевые точки громкости [{at_us, gain_db}] во времени
                                // исходного файла, линейно между ними, ≤ −60 дБ — тишина
                                // (нарастания и паузы музыки, ADR 0034); у дорожки «Музыка»
                                // params.accents = false выключает нарастания и паузы,
                                // params.generate = true — музыка глав генерируется (ADR 0035)
  "params": {}                  // параметры шаблона графики; автосборка пишет сюда
                                // scene_ids (основное видео) и paragraph_id (озвучка);
                                // у субтитра (template_id "subtitle"): text (строки через
                                // \n) и words [{text, start_us, end_us}] от начала клипа;
                                // у графики (template_id шаблона, ADR 0018): тексты шаблона,
                                // например { "date": "29 мая 1453", "caption": "…" };
                                // translate_from: "ru" — тексты графики ещё на языке
                                // источника и ждут перевода (ADR 0064);
                                // клип-видео из картинки помнит её: parallax { source, motion,
                                // pattern, strength } (ADR 0053) или animate { source, motion,
                                // prompt, seed, model, size, boomerang? } (ADR 0061, 0062)
                                // или cinemagraph { source, motion, kind, strength } (ADR 0105)
}
MotionKenBurns {
  "type": "ken_burns",
  "pattern": "zoom_in|zoom_out|pan_left|pan_right|pan_up|pan_down|diagonal|pan_zoom|drift|custom",
  "from": { "zoom": 1.0, "cx": 0.5, "cy": 0.5 },   // окно 16:9; zoom 1 = cover, центр в долях картинки
  "to":   { "zoom": 1.18, "cx": 0.38, "cy": 0.4 },
  "easing": "linear|ease",                         // ease — плавный разгон и торможение (ADR 0102)
  "strength"?: 1.5, "focus"?: { "cx": 0.3, "cy": 0.6 }  // заданы вручную в инспекторе
  "handheld"?: 0.5                                 // покачивание «с рук», 0..1
}
```

SubtitleStyle: `preset`, `font` (`sans|serif`), `size` (доля высоты кадра), `color`,
`outline` (доля размера шрифта), `outline_color`, `box`, `box_color`, `box_opacity`,
`position` (`bottom|middle|top`), `margin`, `highlight`, `highlight_color`, `uppercase`,
`max_chars` → [ADR 0016](decisions/0016-subtitles.md).

Автосборка (шаг 10) заполняет дорожки «Основное видео» и «Озвучка» и маркеры глав: озвучка
начинается через 0,5 с, после неё картинка держится 2 с; переход центрирован на стыке сцен
(клипы перекрываются на `duration_us`). Подробности → [ADR 0007](decisions/0007-ken-burns-transitions-assembly.md).

## Служебные папки проекта

- `luts/` — LUT-таблицы `.cube`, которые пользователь загрузил для фильтров (это часть
  проекта, не кэш);
- `maps/` — снимки исторических границ для карт с датой (OpenHistoricalMap, CC0; задача
  `maps.borders`, [ADR 0025](decisions/0025-historical-borders.md)). Часть проекта: рендер берёт
  границы отсюда; удалённый снимок скачается заново;
- `proxies/` — лёгкие копии для превью (картинки 1280 px, видео 540p all-intra);
- `cache/thumbs/`, `cache/waves/` — миниатюры и волны таймлайна, `cache/render/` — части
  экспорта, `cache/graphics/` — кадры графики, нарисованные интерфейсом для рендера
  ([ADR 0018](decisions/0018-motion-graphics-engine.md)). Всё это можно удалить: оно создаётся заново ([ADR 0010](decisions/0010-timeline-proxies-cache.md)).

## Сохранение

- Автосохранение раз в 30 с и после каждой значимой операции. Запись атомарная:
  временный файл, затем rename.
- Снимки версий хранятся в `.storycut/history/`: `<время>.json` — копия проекта,
  `<время>.meta` — вид (вручную, авто раз в 10 минут правки, перед операцией ИИ, перед
  восстановлением, перед импортом), название, сводка и хэш. Одинаковые состояния не
  дублируются, старые автоматические снимки прореживаются, сохранённые вручную и названные
  хранятся. В интерфейсе есть экран «История версий» со сравнением и восстановлением
  ([ADR 0017](decisions/0017-version-history.md)).
- История отмены (undo/redo) живёт в памяти фронтенда и в файл не пишется. См.
  [timeline.md](timeline.md#отмена-и-повтор).
