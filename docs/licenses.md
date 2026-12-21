# Лицензии компонентов

Проект для **личного некоммерческого** использования. Компоненты с ограничениями
помечены. Перед распространением или монетизацией нужно пересмотреть таблицу:
лицензии моделей меняются, поэтому при подключении проверяется актуальный текст.

| Компонент | Лицензия | Ограничения |
|---|---|---|
| Tauri, React, Vite | MIT / Apache 2.0 | — |
| FFmpeg | LGPL / GPL (зависит от сборки) | Сборка с NVENC и x264 — GPL; при распространении приложить исходники и лицензию |
| Python, FastAPI, PyTorch, diffusers | PSF / MIT / BSD / Apache | — |
| Ollama | MIT | Лицензия выбранной модели (Qwen — Apache 2.0 / Qwen License) |
| Google Gemini API (бесплатный тариф) | Условия Gemini API | Бесплатный тариф: Google может использовать запросы для улучшения моделей; лимиты меняются |
| Groq API (бесплатный тариф) | Условия Groq | Лимиты запросов и токенов в минуту/день |
| Mistral API (бесплатный тариф Experiment) | Условия Mistral AI | Бесплатный тариф: запросы могут использоваться для обучения; низкие лимиты в минуту |
| Cerebras API (бесплатный тариф) | Условия Cerebras + лицензия модели | Лимиты токенов в минуту/день; Llama — Llama Community License |
| NVIDIA NIM API (build.nvidia.com) | Условия NVIDIA API Catalog + лицензия модели | Бесплатный доступ предназначен для пробы и разработки; перед коммерческим использованием пользователь проверяет условия NVIDIA. Llama — Llama Community License ([ADR 0125](decisions/0125-nvidia-workers-ai-text.md)) |
| Cloudflare Workers AI (текст) | Условия Cloudflare + лицензия модели | 10 000 «нейронов» в день бесплатно, общая квота с FLUX; gpt-oss — Apache 2.0, Mistral Small 3.1 — Apache 2.0, Qwen3 — Apache 2.0, Llama 3.3 — Llama Community License |
| OpenRouter (бесплатные модели `:free`) | Условия OpenRouter + лицензия модели | Дневной лимит запросов; Llama — Llama Community License |
| Anthropic API (Claude) | Условия Anthropic (коммерческие) | Платно, ключ пользователя, выключен по умолчанию ([ADR 0081](decisions/0081-anthropic-api.md)); текст ответов принадлежит пользователю по условиям Anthropic |
| Свои сервисы текста (OpenAI-совместимые) | Условия выбранного сервиса | Добавляет пользователь ([ADR 0082](decisions/0082-custom-providers.md)); условия и права на текст проверяет он сам |
| keyring (Python) | MIT | — |
| Send2Trash (Python) | BSD-3-Clause | Удаление проекта в Корзину |
| Wikidata (данные) | CC0 | Поиск изображения P18 и категории Commons для именованных объектов сцены ([ADR 0093](decisions/0093-entity-image-search.md)); сами картинки — по лицензии файла Commons |
| Pillow, numpy | MIT-CMU (HPND) / BSD-3-Clause | Рендер кадров и сведение звука |
| Хэш lowbias32 (C. Wellons, hash-prospector) | Unlicense (общественное достояние) | Константы хэша зерна плёнки в `lib/filters.ts`, шейдере и `render/filters.py` |
| LUT `.cube`, загруженные пользователем | Лицензия автора LUT | Файл лежит в проекте; за право использовать его отвечает пользователь. Встроенные пресеты — свои формулы, без файлов |
| Piper (`piper-tts` ≥ 1.3, piper1-gpl) | GPL-3.0 (код); голоса — своя лицензия у каждого | ⚠️ GPL: движок ставится из PyPI отдельным процессом; при распространении — исходники. Лицензию голоса показывает ссылка «Лицензия голоса» (MODEL_CARD) |
| edge-tts (Python) | LGPL-3.0 | Библиотека неофициального доступа к Edge TTS. Вычисление токена Sec-MS-GEC v2 перенесено в веб-версию (`app/src/web/providers/edgeToken.ts`, LGPL-3.0, исходник открыт) |
| Словари ударений RUAccent (`ruaccent/accentuator`, ревизия `b78ae5e`, Den4ikAI) | MIT | Авторасстановка ударений и «ё» для русского ([ADR 0041](decisions/0041-auto-stress.md)); 22 МБ скачиваются с Hugging Face один раз, в проект попадают только слова сценария. Нейросети RUAccent не используются |
| onnxruntime | MIT | Запуск моделей Piper и CLIP на CPU |
| CLIP ViT-B/32 (OpenAI; ONNX 8 бит `Xenova/clip-vit-base-patch32`, ревизия `6b7c523`) | MIT | Сравнение превью найденных картинок с промптом сцены ([ADR 0050](decisions/0050-clip-ranking.md)); 145 МБ скачиваются с Hugging Face один раз, работает на CPU (VRAM не нужна), в вебе — через onnxruntime-web |
| piper-tts-web (`@mintplex-labs/piper-tts-web`), onnxruntime-web | MIT | Piper в веб-версии (WebAssembly). Фонемизатор espeak-ng (GPL-3.0) загружается браузером с jsDelivr, голоса — с Hugging Face (зеркало `diffusionstudio/piper-voices`). Двоичный файл onnxruntime-web (1.31.1, точная версия) отдаётся вместе с сайтом |
| mp4-muxer | MIT | Сборка MP4 при экспорте в веб-версии |
| Шрифты PT Sans, PT Serif (ParaType) | SIL Open Font License 1.1 | Шрифты субтитров; файлы и текст лицензии лежат в `app/src/assets/fonts/` и `engine/storycut_engine/render/fonts/`; продавать сами шрифты отдельно нельзя |
| Шрифты субтитров Montserrat, Noto Sans, Open Sans (Bold) | SIL Open Font License 1.1 | Авторы: The Montserrat Project Authors, The Noto Project Authors, The Open Sans Project Authors; файлы рядом с PT Sans; продавать сами шрифты отдельно нельзя |
| Шрифт субтитров Roboto Bold (Google) | Apache License 2.0 | Текст лицензии — `Roboto-LICENSE.txt` рядом со шрифтом |
| Шрифты Oswald, Inter (Google Fonts, `github.com/google/fonts`) | SIL Open Font License 1.1 | Шрифты темы графики «Кинематограф» (переменные, с кириллицей); файлы в `app/src/assets/fonts/`, движку не нужны: кадры графики рисует интерфейс ([ADR 0018](decisions/0018-motion-graphics-engine.md)) |
| Шрифты Old Standard TT, PT Mono, Playfair Display, IBM Plex Mono, Exo 2, JetBrains Mono, Cormorant (Google Fonts) | SIL Open Font License 1.1 | Шрифты остальных пяти тем графики (все с кириллицей); файлы в `app/src/assets/fonts/`, движку не нужны |
| Chatterbox | MIT | Модель Multilingual 0.5B (~4 ГБ VRAM); ставится пользователем отдельно вместе с Chatterbox-TTS-Server (MIT, `devnen/Chatterbox-TTS-Server`), [ADR 0038](decisions/0038-chatterbox.md). Клонировать можно только свой голос или голос, на который есть право |
| Kokoro-82M | Apache 2.0 | ~1 ГБ VRAM или CPU; ставится пользователем вместе с Kokoro-FastAPI (Apache 2.0, `remsky/Kokoro-FastAPI`), [ADR 0075](decisions/0075-kokoro.md). XTTS v2 не используется: Coqui Public Model License — только некоммерческое |
| Gemini TTS (Google, `gemini-2.5-flash-preview-tts`) | Условия Gemini API | Онлайн, VRAM не нужна; тот же ключ, что у текстового Gemini. Бесплатный тариф с малым дневным лимитом запросов; озвучка принадлежит пользователю по условиям Google. Работает и в веб-версии (CORS открыт) |
| Google Cloud Text-to-Speech (`google_tts`) | Условия Google Cloud | Онлайн, VRAM не нужна; ключ пользователя (проект с биллингом). Месячная бесплатная квота по типам голосов (≈4 млн символов Standard/WaveNet, 1 млн Neural2/Chirp 3 HD), сверх — платно. Озвучка принадлежит пользователю. Работает и в веб-версии (ADR 0094) |
| Edge TTS | Неофициальный доступ к сервису Microsoft | ⚠️ Может перестать работать; условия сервиса. Веб-версия обращается к нему напрямую по WebSocket (протокол edge-tts) |
| faster-whisper / Whisper | MIT | — |
| CTranslate2, PyAV | MIT / BSD-3-Clause | Зависимости faster-whisper; PyAV также декодирует миниатюры и волны таймлайна (колёса PyAV содержат FFmpeg под LGPL) |
| Groq Whisper (whisper-large-v3-turbo) | Условия Groq; модель — MIT | Бесплатный тариф: лимит секунд аудио в час/день |
| ComfyUI | GPL-3.0 | Ставится пользователем отдельно и работает своим процессом, StoryCut говорит с ним по HTTP и не распространяет его ([ADR 0042](decisions/0042-comfyui-images.md)); узел ComfyUI-GGUF (city96) — Apache 2.0 |
| Stable Diffusion WebUI (AUTOMATIC1111, Forge) | AGPL-3.0 | Ставится и запускается пользователем отдельно (`--api`), StoryCut говорит с ним по HTTP и не распространяет его ([ADR 0082](decisions/0082-custom-providers.md)); лицензию чекпойнта проверяет пользователь; ~4,5 ГБ VRAM для SDXL |
| Stable Diffusion 1.5 / SDXL base 1.0 | CreativeML OpenRAIL(-M/++) | Правила допустимого использования; картинки можно использовать коммерчески. Пресет `sdxl` (~5 ГБ VRAM с выгрузкой ComfyUI) |
| IP-Adapter Plus SDXL (Tencent AI Lab) + CLIP ViT-H-14 (LAION) | Apache 2.0 / MIT | Опорная картинка для SDXL ([ADR 0043](decisions/0043-ip-adapter.md)), ~0,7 ГБ VRAM сверх SDXL; узел ComfyUI_IPAdapter_plus — GPL-3.0, не входит в StoryCut: скачивается с GitHub прямо в ComfyUI пользователя по кнопке в настройках ([ADR 0127](decisions/0127-ipadapter-install.md)) |
| Pollinations (FLUX.1-schnell) | Apache 2.0 (модель); условия сервиса pollinations.ai | Онлайн, без ключа, выключен по умолчанию ([ADR 0044](decisions/0044-online-images.md)). Модель `turbo` (SDXL-Turbo, некоммерческая) отклоняется |
| Cloudflare Workers AI (FLUX.1-schnell, FLUX.2-klein-4B) | Apache 2.0 (модели); условия Cloudflare | Свой бесплатный аккаунт, 10 000 «нейронов» в день; выключен по умолчанию ([ADR 0071](decisions/0071-paid-and-free-generators.md)) |
| kie.ai (картинки и видео) | Условия kie.ai + условия исходной модели (Google, ByteDance, Kuaishou, Alibaba, MiniMax, Ideogram) | Платно, ключ пользователя; перед монетизацией проверить коммерческие права в условиях kie.ai. Музыку kie.ai не подключаем, пока права не ясны |
| SDXL-Lightning (ByteDance) | CreativeML OpenRAIL++ | Пресет `sdxl-lightning`, 4 шага; правила допустимого использования |
| SDXL-Turbo | Stability AI Non-Commercial Research Community License | ⚠️ Только некоммерческое — в пресеты не входит |
| FLUX.1-schnell (GGUF Q4, city96), T5-XXL fp8, CLIP-L, VAE `ae` | Apache 2.0 / Apache 2.0 / MIT / Apache 2.0 | Пресет `flux-schnell`; FLUX.1-dev (некоммерческая) не используется |
| Wan 2.2 TI2V-5B (Alibaba; fp16 Comfy-Org, GGUF Q4_K_M QuantStack), UMT5-XXL fp8, VAE Wan 2.2 | Apache 2.0 | Пресеты `wan22-5b-gguf` (~5–6 ГБ VRAM) и `wan22-5b` (с выгрузкой в ОЗУ) оживления картинки в ComfyUI ([ADR 0061](decisions/0061-image-to-video.md)) |
| MusicGen | Код MIT, веса CC-BY-NC 4.0 | ⚠️ Только некоммерческое |
| Stable Audio Open | Stability AI Community License | Ограничения при крупной выручке |
| ACE-Step 1.5 | Код MIT; веса на Hugging Face помечены MIT | Ставится пользователем отдельно (свой API-сервер, [ADR 0035](decisions/0035-ace-step-music.md)); карточка модели разрешает коммерческое использование результата |
| Depth Anything V2 Small (ONNX fp16, onnx-community, ревизия `4472b73`) | Apache 2.0 | Карта глубины параллакса на CPU ([ADR 0053](decisions/0053-parallax.md)); Base/Large — CC-BY-NC, не используются |
| Real-ESRGAN General x4v3 (ONNX, Qualcomm AI Hub `v0.68.0`) | BSD-3 | Апскейл фото на CPU ([ADR 0054](decisions/0054-upscale.md)) |
| DDColor (ONNX, Qualcomm AI Hub `v0.68.0`) | Apache 2.0 | Колоризация ч/б фото на CPU ([ADR 0055](decisions/0055-colorize.md)) |
| Natural Earth (страны, озёра, реки 1:50m и 1:10m, населённые пункты; штаты и провинции, регионы, моря — ADR 0091) | Public Domain | Данные карт графики; собираются `app/scripts/build-maps.mjs` в `app/src/assets/maps/` ([ADR 0024](decisions/0024-maps-base.md)); атрибуция не требуется |
| Natural Earth Shaded Relief (SR_50M) | Public Domain | Рельеф под сушей карт; собирается `app/scripts/build-relief.py` в `app/src/assets/maps/relief.webp` ([ADR 0090](decisions/0090-map-relief-icons-flyover.md)); атрибуция не требуется |
| topojson-server, topojson-simplify, topojson-client | ISC | Только для сборки данных карт (devDependencies), в приложение не входят |
| OpenHistoricalMap (границы государств на дату, через Overpass API OHM) | CC0 1.0 | Исторические границы карт; снимки хранятся в проекте (`maps/`) ([ADR 0025](decisions/0025-historical-borders.md)); атрибуция не требуется, монетизация разрешена |
| OpenStreetMap | ODbL | Атрибуция обязательна |
| Wikimedia Commons API | Условия Wikimedia, лицензия каждого файла | Политика User-Agent; берутся только PD, CC0, CC BY, CC BY-SA |
| Wikipedia API (MediaWiki Action API) | Тексты CC BY-SA 4.0 | Только для проверки фактов: отрывки статей уходят в промпт, в ролик и проект не копируются, хранится лишь ссылка на статью ([ADR 0056](decisions/0056-fact-check.md)) |
| Wikidata API (`wbgetentities`) | CC0 1.0 | Даты и числа элементов для проверки фактов ([ADR 0056](decisions/0056-fact-check.md)) |
| Wikimedia Commons, аудио (записи Musopen и др.) | Лицензия каждого файла | Для музыки только PD, CC0, CC BY (без SA); скачивается MP3-копия Commons ([ADR 0033](decisions/0033-music-by-chapters.md)) |
| Incompetech (Kevin MacLeod), каталог `pieces.json` и MP3 | CC BY 4.0 | Атрибуция обязательна (строка «"Название" Kevin MacLeod (incompetech.com), Licensed under Creative Commons: By Attribution 4.0» попадает в описание); монетизация разрешена; заявки Content ID на его музыку оспариваются по инструкции сайта |
| The Met Collection API | Open Access, CC0 | Берутся только объекты `isPublicDomain`; размер картинки измеряется после загрузки ([ADR 0047](decisions/0047-met-and-nasa.md)) |
| Cleveland Museum of Art Open Access API | Open Access, CC0 | Берутся только объекты `share_license_status = CC0`; скачивается копия `print` (JPEG до ≈3400 px), TIFF не берётся ([ADR 0051](decisions/0051-cleveland.md)) |
| Smithsonian Open Access API (бесплатный ключ api.data.gov) | Open Access, CC0 | Берутся только картинки с `usage.access = CC0` (фильтр `media_usage:"CC0"` и проверка); скачивается копия до 2560 px по длинной стороне; атрибуция с музеем-владельцем ([ADR 0052](decisions/0052-smithsonian.md)) |
| NASA Image and Video Library API | Материалы NASA не охраняются авторским правом в США (NASA media usage guidelines) | Нельзя намекать на одобрение NASA и использовать эмблемы; атрибуция «NASA/центр» сохраняется ([ADR 0047](decisions/0047-met-and-nasa.md)) |
| Europeana Search API (бесплатный ключ) | Лицензия каждого элемента (`rights`) | Берутся только PD, CC0, CC BY, CC BY-SA (`reusability=open` и проверка ссылки); JPEG/PNG больше ≈1 Мп; атрибуция с учреждением-владельцем ([ADR 0049](decisions/0049-europeana.md)) |
| Internet Archive (advancedsearch и metadata API) | Лицензия каждого элемента (`licenseurl`) | Берутся только PD, CC0, CC BY, CC BY-SA по ссылке на лицензию; скачивается самый большой оригинальный JPEG/PNG, размер измеряется после загрузки ([ADR 0048](decisions/0048-internet-archive.md)) |
| Pexels / Pixabay | Собственные лицензии; API — бесплатный ключ | Нельзя продавать файлы как есть; Pexels — 200 запросов в час, Pixabay — кэш на 24 ч |
| Пак звуковых эффектов StoryCut (релиз `sfx-pack-v1`) | CC0 (каждый звук) | Собирается `tools/sfx_pack/build.py` только из CC0-звуков (Freesound и др.), манифест хранит источник и автора каждого звука; атрибуция не требуется ([ADR 0091](decisions/0091-feedback-2026-12-15.md)) |
| Freesound API | Условия API (бесплатный ключ); лицензия каждого звука | Берутся только CC0 и CC BY (без NC, SA и Sampling+), скачивается MP3-превью высокого качества; атрибуция CC BY попадает в описание ([ADR 0036](decisions/0036-ambience-beds.md), [ADR 0037](decisions/0037-spot-effects.md)) |

Медиаассеты проекта учитываются отдельно (см. [media-sources.md](media-sources.md#лицензии-и-атрибуция)).
