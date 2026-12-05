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
    "resolution": [1920, 1080],
    "fps": 30,
    "sample_rate": 48000
  },
  "brief": { /* шаги 1–3: тема, параметры повествования, выбранная концепция */ },
  "style_bible": { /* эпоха, техника, палитра, lut, negative, characters[] */ },
  "script": { "chapters": [ /* Chapter */ ] },
  "facts": [ /* Claim: text, status, sources[] */ ],
  "pronunciation": { "ru": { "Константин XI": "Константи́н Оди́ннадцатый" } },
  "voices": { "narrator": { "provider": "piper", "voice": "ru_RU-denis-medium", "speed": 1.0 },
              "quote":    { "provider": "chatterbox", "voice": "…" } },
  "scenes": [ /* Scene */ ],
  "assets": { "<asset_id>": { /* Asset */ } },
  "timeline": { /* Timeline */ },
  "variants": { "en": { /* мультиязычная версия, см. localization.md */ } },
  "publish": { "chapters": [], "title": "", "description": "", "tags": [] }
}
```

## Сценарий

```jsonc
Chapter   { "id", "title", "paragraphs": [Paragraph] }
Paragraph { "id", "text", "markup": [...], "audio_segments": ["seg_id"], "stale": false }
```

## Сцена

```jsonc
Scene {
  "id", "paragraph_ids": [], "start_us", "end_us",
  "visual_description", "search_queries": [], "image_prompt",
  "shot_type": "archive_photo|painting|footage|map|generated|graphic",
  "motion": { "type": "ken_burns|parallax|static", "params": {} },
  "candidates": ["asset_id"], "chosen": "asset_id",
  "overlays": [ /* ссылки на клипы дорожки графики */ ]
}
```

## Ассет

```jsonc
Asset {
  "id", "kind": "image|video|audio",
  "path": "media/…", "proxy_path": "proxies/…",
  "width", "height", "duration_us",
  "origin": {
    "type": "archive|stock|generated|user|manual_ai",
    "provider": "wikimedia", "url": "…", "author": "…",
    "license": "CC-BY-SA-4.0", "attribution": "готовая строка для описания",
    "prompt": "…", "seed": 123, "model": "sdxl-turbo"   // для generated
  }
}
```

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
  "clips": [ Clip ]
}
Clip {
  "id", "asset_id" | "template_id",
  "start_us",                   // позиция на таймлайне
  "in_us", "out_us",            // фрагмент исходника
  "speed": 1.0,
  "transform": { "scale", "x", "y", "rotation", "crop": [l,t,r,b] },
  "motion": { … },              // Кен Бёрнс / параллакс
  "opacity": 1.0, "fade_in_us", "fade_out_us",
  "filters": [ { "type": "lut|eq|vignette|grain|…", "params": {} } ],
  "transition_in": { "type": "xfade:dissolve", "duration_us" },
  "audio": { "volume_db", "fade_in_us", "fade_out_us", "ducking": true },
  "params": {}                  // параметры шаблона графики
}
```

## Сохранение

- Автосохранение раз в 30 с и после каждой значимой операции. Запись атомарная:
  временный файл, затем rename.
- Снимки версий хранятся в `.storycut/history/` (по времени и перед каждой массовой операцией ИИ).
  В интерфейсе есть экран «История версий» с восстановлением.
- История отмены (undo/redo) живёт в памяти фронтенда и в файл не пишется. См.
  [timeline.md](timeline.md#отмена-и-повтор).
