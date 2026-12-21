# ИИ-провайдеры

## Общий интерфейс

Каждый провайдер — класс в `engine/storycut_engine/providers/<категория>/`:

```python
class Provider(Protocol):
    id: str                       # "piper", "pexels", "sd-local"…
    category: Literal["llm","tts","stt","image","video","music","media","sfx"]
    mode: Literal["local","free_api","user_key","manual"]
    license: str                  # ссылка на запись в docs/licenses.md
    vram_mb: int | None           # для локальных
    languages: set[str] | None    # для llm/tts
    def capabilities(self) -> dict: ...
    async def health(self) -> HealthStatus: ...   # установлен? ключ есть? квота?
```

Плюс методы категории (`generate_text`, `synthesize`, `generate_image`, `search`…).
В настройках для каждой категории задаётся **цепочка приоритетов с автоматическим
переключением**: если провайдер недоступен или исчерпал квоту, берётся следующий.

> Бесплатные тарифы онлайн-сервисов меняются. Список ниже — стартовый. Актуальность
> квот проверяется функцией `health()`, а не зашивается в код.

## Текст (LLM)

| Провайдер | Режим | Примечание |
|---|---|---|
| Ollama + Qwen 2.5/3 7–8B (Q4) | local | ~5 ГБ VRAM; хорошо знает все 4 языка; работает офлайн |
| Gemini (бесплатный тариф) | free_api | Большой контекст — удобно для длинных сценариев |
| Groq (бесплатный тариф) | free_api | Очень быстро; open-модели |
| Mistral (бесплатный тариф Experiment) | free_api | Хорошо пишет по-русски; большой контекст |
| Cerebras (бесплатный тариф) | free_api | Очень быстро; gpt-oss, Qwen, Llama |
| NVIDIA NIM (build.nvidia.com) | free_api | Бесплатный ключ; DeepSeek, Qwen, Llama, gpt-oss, Nemotron; только десктоп (нет CORS) ([ADR 0125](decisions/0125-nvidia-workers-ai-text.md)) |
| Cloudflare Workers AI | free_api | Квота 10 000 «нейронов»/день, общая с FLUX; ключ общий с Cloudflare FLUX; в вебе через StoryCut Worker ([ADR 0125](decisions/0125-nvidia-workers-ai-text.md)) |
| OpenRouter (бесплатные модели) | free_api | Резерв |
| Claude (Anthropic API) | user_key | Платно, свой ключ, выключен по умолчанию; Opus 5.5 / Sonnet 5.5 / Haiku 5.5 ([ADR 0081](decisions/0081-anthropic-api.md)) |
| Свои сервисы (OpenAI, DeepSeek, xAI, LM Studio…) | user_key / local | Любой OpenAI-совместимый API: адрес + ключ + модель ([ADR 0082](decisions/0082-custom-providers.md)) |
| Ручной режим (claude.ai, ChatGPT, Gemini, Grok, DeepSeek) | manual | Пользователь сам переносит запрос и ответ, [ADR 0070](decisions/0070-manual-text-mode.md) |

- Все промпты лежат в `engine/storycut_engine/prompts/` как шаблоны и версионируются.
  Веб-движок использует те же файлы ([ADR 0003](decisions/0003-text-ai-providers.md)).
- Реализация: `engine/storycut_engine/providers/llm/` и `app/src/web/providers/llm.ts`;
  цепочка и модели настраиваются в «Настройки → Нейросети для текста». Ключи хранятся в
  системном хранилище (десктоп) или в браузере (веб).
- Задачи шагов 1–4: `script.topics`, `script.concepts`, `script.refine_concept`,
  `script.merge_concepts`, `script.chapter`, `script.rewrite`
  (`pipeline/writing.py` ⇄ `app/src/web/pipeline/writing.ts`).
- Ответы запрашиваются в **JSON по схеме** и проходят валидацию (pydantic). При ошибке —
  повторный запрос с текстом ошибки, максимум 2 раза.
- Длинный сценарий генерируется по главам (см. [pipeline.md](pipeline.md#4-сценарий)).
- Перегруженный сервис (HTTP 500/502/503/504) спрашивается ещё дважды (через 3 и 8 с),
  затем запрос идёт к следующей доступной модели того же сервиса, если модель не выбрана
  пользователем. HTTP 402 — ошибка `billing` «не подключён тариф API» (Mistral без
  бесплатного тарифа Experiment: включить в console.mistral.ai → Billing). Проверка в
  настройках отправляет короткую настоящую генерацию, не только список моделей; настоящий
  текст ошибки пропущенного провайдера виден во всплывающей подсказке задачи
  ([ADR 0095](decisions/0095-llm-errors-and-chatterbox-speed.md)).

## Озвучка (TTS)

| Провайдер | Режим | Языки | Примечание |
|---|---|---|---|
| Piper | local (CPU) | en ru es de | Быстро, офлайн, стабильно — базовый вариант |
| Chatterbox Multilingual | local (GPU) | en ru es de (+др.) | Выразительный, эмоции, клонирование голоса; MIT |
| Kokoro-82M | local (GPU или CPU) | en es | Быстрый и естественный; Apache 2.0; отдельный сервер Kokoro-FastAPI ([ADR 0075](decisions/0075-kokoro.md)) |
| Edge TTS | free_api | en ru es de | Качественные нейроголоса; неофициальный доступ, может пропасть |
| Google Cloud TTS | user_key | en ru es de | Chirp 3 HD, Neural2, WaveNet, Standard по ключу пользователя; месячная бесплатная квота, сверх — платно ([ADR 0094](decisions/0094-google-cloud-tts.md)) |

Подробнее о голосе → [audio.md](audio.md).

- Реализованы Edge TTS и Piper: `engine/storycut_engine/providers/tts/`, задачи
  `voice.synthesize` и `voice.download` (`pipeline/voice.py`), каталог голосов
  `GET /api/tts/voices`, образец `POST /api/tts/preview` ([ADR 0004](decisions/0004-voice-over.md)).
- Голоса Piper берутся из каталога `rhasspy/piper-voices` и скачиваются в
  `%LOCALAPPDATA%\StoryCut\models\piper`.
- Голос выбирается для проекта, а не цепочкой: при сбое провайдер не подменяется молча,
  чтобы голос ролика не менялся посередине.
- Chatterbox Multilingual подключён через локальный сервер Chatterbox-TTS-Server
  (`providers/tts/chatterbox.py`, по умолчанию `http://127.0.0.1:8004`, цепочка настроек `tts`,
  выключен по умолчанию): эмоциональность и следование образцу, клонирование голоса по образцу
  (`POST /api/tts/chatterbox/clone`) → [ADR 0038](decisions/0038-chatterbox.md).

## Распознавание речи

faster-whisper (large-v3-turbo int8_float16 на GPU ≈ 1,8 ГБ VRAM или small int8 на CPU) —
тайминги слов, выравнивание озвучки и субтитры. Если локально он не запускается (нет CUDA-
библиотек → переход на CPU; модуль заблокирован Smart App Control → следующий провайдер),
используется **Groq Whisper** (бесплатно, ключ Groq). Цепочка: `providers/stt/`, задача
`voice.align` (пул GPU) → [ADR 0005](decisions/0005-word-timings.md).

## Изображения

### Режимы

| Режим | Провайдеры |
|---|---|
| **Авто, бесплатно, локально** | ComfyUI — локальный сервер, который пользователь ставит сам ([ADR 0042](decisions/0042-comfyui-images.md)): SDXL-Lightning 4 шага (быстро), SDXL base (качество), FLUX.1-schnell в GGUF (медленнее, лучшие детали). SDXL-Turbo не используется — лицензия некоммерческая. IP-Adapter Plus (SDXL) рисует картинку, похожую на опорную ([ADR 0043](decisions/0043-ip-adapter.md)). Stable Diffusion WebUI (A1111 / Forge) с флагом `--api` — свой чекпойнт ([ADR 0082](decisions/0082-custom-providers.md)) |
| **Авто, бесплатно, онлайн** | Pollinations — без ключа, FLUX.1-schnell, и в веб-версии ([ADR 0044](decisions/0044-online-images.md)); Cloudflare Workers AI — FLUX.1-schnell и FLUX.2-klein-4B, 10 000 «нейронов» в день бесплатно, ключ `ACCOUNT_ID:TOKEN` ([ADR 0071](decisions/0071-paid-and-free-generators.md)); в вебе и по желанию в десктопе — через свой StoryCut Worker ([ADR 0072](decisions/0072-cloudflare-worker.md), [инструкция](cloudflare-worker.md)) |
| **Свой ключ, платно** | kie.ai — Nano Banana, Seedream, Ideogram; цена видна до запуска, лимит расходов на задачу ([ADR 0071](decisions/0071-paid-and-free-generators.md)); в вебе — через StoryCut Worker ([ADR 0076](decisions/0076-kie-web-worker.md)) |
| **Ручной режим** | Любая веб-нейросеть: ChatGPT, Grok, Gemini, Copilot, Midjourney… |

### Ручной режим

Бесплатные **веб-версии** ChatGPT, Grok и других не дают API. Автоматизировать их сайты
запрещено правилами сервисов и ненадёжно. Поэтому сделан честный полуавтомат:

1. Пользователь выбирает сцену (или пачку сцен) → «Сгенерировать в… [ChatGPT ▾]».
2. Программа копирует готовый промпт (с библией стиля и требованием 16:9) в буфер обмена
   и открывает сайт в браузере.
3. Пользователь генерирует картинку и перетаскивает её (или вставляет `Ctrl+V`) в
   карточку сцены. Окно «Входящие» ждёт результат.
4. Ассет получает `origin.type = "manual_ai"` и имя сервиса.

Сделано во вкладке «Веб-нейросеть» диалога «Заменить» ([ADR 0045](decisions/0045-manual-web-images.md)).
Пакетный вариант (позже): программа показывает очередь промптов «1 из 20», а вставленные
картинки раскладывает по сценам по порядку.

> Claude генерирует не картинки, а векторную графику (SVG): схемы, диаграммы,
> инфографику. Он подключается как провайдер для **моушен-дизайна**, а не для иллюстраций.

### Требования к сгенерированным изображениям

- Минимум 1344×768 (16:9). Иначе апскейл через Real-ESRGAN.
- Промпт, seed и модель сохраняются в ассете для воспроизводимости.
- Только модели, чьи картинки можно использовать в монетизируемых роликах (OpenRAIL++, Apache 2.0).

## Видео

- Этапы 1–3: футажи из стоков и архивов (см. [media-sources.md](media-sources.md)).
  Картинки «оживляются» эффектами Кена Бёрнса и параллакса.
- Этап 4 (экспериментально): короткие генеративные клипы **image-to-video** из уже выбранной
  картинки сцены. На 6 ГБ это медленно, генерация идёт в очереди задач.

| Провайдер | Режим | Примечание |
|---|---|---|
| ComfyUI · Wan 2.2 TI2V-5B | local (свой сервер) | Apache 2.0; GGUF Q4_K_M влезает в 6 ГБ, fp16 — с выгрузкой в ОЗУ; до 5 с при 24 fps, 720p или 480p → [ADR 0061](decisions/0061-image-to-video.md) |
| kie.ai · Wan, Kling, Seedance, Hailuo | user_key (платно) | 5 или 10 с, 720p; цена за секунду видна до запуска, у каждого клипа свой лимит → [ADR 0071](decisions/0071-paid-and-free-generators.md) |

LTX-Video пресетом не берётся: лицензия весов меняется от версии к версии.

## Музыка

| Провайдер | Режим | Примечание |
|---|---|---|
| Бесплатные библиотеки | media | Commons (PD-записи) и Incompetech (CC BY), подбор по настроению главы → [ADR 0033](decisions/0033-music-by-chapters.md) |
| ACE-Step 1.5 | local (свой сервер) | MIT; 2B turbo на ≤6 ГБ без 5Hz-LM; трек на главу по её настроению → [ADR 0035](decisions/0035-ace-step-music.md) |
| Stable Audio Open | local | Community-лицензия Stability |
| MusicGen (small/medium) | local | Веса CC-BY-NC — только некоммерческое использование |

Длинная музыка собирается из сегментов с кроссфейдами (см. [audio.md](audio.md#музыка)).

## Ранжирование найденного

| Провайдер | Режим | Что делает |
|---|---|---|
| CLIP ViT-B/32 (ONNX, 8 бит) | local, CPU | Сравнивает превью кандидатов с английским промптом сцены и поднимает подходящие ([ADR 0050](decisions/0050-clip-ranking.md)) |

Цепочка `ranking` в настройках провайдеров; включена по умолчанию, VRAM не занимает.

## Обработка изображений

| Задача | Модель |
|---|---|
| Карта глубины для параллакса | Depth Anything V2 Small (ONNX fp16, CPU, 49 МБ, без VRAM; категория `depth`, [ADR 0053](decisions/0053-parallax.md)) |
| Апскейл | Real-ESRGAN General x4v3 (ONNX от Qualcomm AI Hub, CPU, 4,5 МБ, без VRAM; категория `upscale`, [ADR 0054](decisions/0054-upscale.md)) |
| Колоризация ч/б | DDColor (ONNX от Qualcomm AI Hub, CPU, 206 МБ, без VRAM; категория `colorize`, [ADR 0055](decisions/0055-colorize.md)) |
| Удаление фона (вырезка персонажа для слоёв) | BiRefNet / RMBG (проверить лицензию) |

Лицензии всех моделей и сервисов → [licenses.md](licenses.md).
