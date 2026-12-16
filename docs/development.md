# Разработка

## Требования

- Node.js 22+, Rust (stable), [uv](https://docs.astral.sh/uv/)
- Windows: WebView2 (есть в Windows 11), Visual Studio Build Tools (C++)
- Linux: `libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev`

## Первый запуск

```bash
cd engine && uv sync           # Python 3.12 и зависимости движка
cd ../app && npm install
```

Tauri требует бинарник `uv` как sidecar (`app/src-tauri/binaries/uv-<target-triple>`).
Для разработки достаточно скопировать свой:

```bash
cp "$(which uv)" "app/src-tauri/binaries/uv-$(rustc -vV | sed -n 's/host: //p')"
```

(в PowerShell: `Copy-Item (Get-Command uv).Source app\src-tauri\binaries\uv-x86_64-pc-windows-msvc.exe`)

## Запуск

| Что | Команда | Где |
|---|---|---|
| Приложение целиком (окно + движок) | `npm run tauri dev` | `app/` |
| Только движок | `uv run python -m storycut_engine --port 8765` | `engine/` |
| Только интерфейс в браузере | `npm run dev` + `.env.local` по образцу `.env.example` | `app/` |
| Веб-версия (браузерный движок) | `npm run dev:web` → http://localhost:1430 | `app/` |

В режиме разработки оболочка запускает движок из `engine/` репозитория (путь можно
переопределить переменной `STORYCUT_ENGINE_DIR`). Если движок запущен без `STORYCUT_TOKEN`,
он печатает временный токен в лог. `STORYCUT_CONTACT` (URL или e-mail) заменяет в User-Agent
запросов к архивам контакт по умолчанию — страницу проекта на GitHub: Wikimedia Commons без контакта отвечает 403
([ADR 0006](decisions/0006-storyboard-and-media-search.md)).

## Проверки

```bash
cd engine && uv run ruff check . && uv run ruff format --check . && uv run pytest
cd app && npm run typecheck && npm test && npm run build
cd app/src-tauri && cargo fmt --check && cargo clippy -- -D warnings
cd worker && node --test   # StoryCut Worker для Cloudflare FLUX (ADR 0072)
```

Перед коммитом собирается и веб-версия: `cd app && npm run build:web`.

Промпты общие для двух движков. После правки промпта или `pipeline/writing.py` обновите
эталон и убедитесь, что веб-движок с ним совпадает:

```bash
cd engine && uv run python -m tests.prompt_cases && cd ../app && npx vitest run src/web/pipeline
```

Формулы Кена Бёрнса и переходов тоже общие (превью и рендер, [ADR 0008](decisions/0008-export.md)).
После правки `kenBurns.ts` или `transitions.ts` обновите эталон и прогоните тесты движка:

```bash
cd app && UPDATE_RENDER_PARITY=1 npx vitest run src/lib/renderParity.test.ts
cd ../engine && uv run pytest tests/test_render.py
```

Тесты рендера запускают настоящий FFmpeg (если его нет в PATH, они пропускаются).

Те же проверки выполняет CI (`.github/workflows/ci.yml`) на каждый push.

## Сборка установщика Windows

Установщик собирается автоматически на каждый push в `main` или рабочую ветку, если
изменились `app/` или `engine/`. Также его можно собрать вручную: GitHub → Actions →
**Windows build** → Run workflow. Готовый `StoryCut_x.y.z_x64-setup.exe` появится в
артефактах запуска. Push тега `vX.Y.Z` публикует релиз с установщиком и `latest.json` —
по нему установленные копии StoryCut обновляются сами ([ADR 0077](decisions/0077-auto-update.md)).

### Выпуск обновления
1. Один раз: в GitHub → Settings → Secrets and variables → Actions добавить секрет
   `TAURI_SIGNING_PRIVATE_KEY` — содержимое файла `%USERPROFILE%\.tauri\storycut-updater.key`
   (ключ без пароля; если когда-нибудь будет с паролем — ещё `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
   Файл ключа нельзя терять и класть в репозиторий: без него обновления не подписать, а
   публичный ключ уже вшит в `tauri.conf.json`.
2. Поднять версию в `app/src-tauri/tauri.conf.json`, `app/src-tauri/Cargo.toml` и
   `app/package.json` (например, `0.3.0`).
3. Закоммитить и отправить тег той же версии: `git tag v0.3.0`, `git push origin v0.3.0`.
4. Сборка проверит, что тег совпадает с версией и секрет задан, подпишет установщик и
   опубликует релиз. При следующем запуске StoryCut предложит «Обновить и перезапустить».

Версии до 0.2.0 не умеют обновляться: 0.2.0 один раз ставится вручную.

Сборка кладёт в установщик:
- оболочку и интерфейс;
- `uv.exe` (запускает движок, ставит Python и зависимости при первом старте);
- исходники движка, `pyproject.toml`, `uv.lock`;
- FFmpeg в установщик не входит ([ADR 0097](decisions/0097-ffmpeg-outside-installer.md)):
  установщик один раз скачивает `ffmpeg.exe`, `ffprobe.exe` в `%LOCALAPPDATA%\StoryCut\ffmpeg`
  (сборка BtbN ветки n8.1, GPL, с NVENC SDK 13.0 — работает с
  драйвером NVIDIA 570+; сборки master/9.x требуют 610+, см. [ADR 0008](decisions/0008-export.md)).
  После обновления драйвера до 610+ ничего менять не нужно: n8.1 работает и с ним. Переход на
  9.x откладывается, пока драйверы 610+ не станут обычными у пользователей.

## Веб-версия

Тот же код `app/`, собранный с `--mode web` (файл `app/.env.web` задаёт `VITE_TARGET=web`).
Python не нужен: движок на TypeScript работает в браузере, данные — в IndexedDB.
Устройство → [ADR 0002](decisions/0002-web-version.md), [architecture.md](architecture.md#веб-версия).

| Что | Команда (в `app/`) |
|---|---|
| Разработка | `npm run dev:web` (порт 1430) |
| Сборка | `npm run build:web` → `dist-web/` (статический сайт, относительные пути) |
| Проверить сборку | `npm run preview:web` |

Публикация: workflow **Web version** (`.github/workflows/web.yml`) собирает сайт при push в
`main` и выкладывает на GitHub Pages. Один раз включите: Settings → Pages → Source:
**GitHub Actions**. Подойдёт и любой другой статический хостинг: достаточно скопировать
`dist-web/`.

Код браузерного движка — `app/src/web/`:

| Файл | Назначение |
|---|---|
| `browserEngine.ts` | реализация `EngineApi`: проекты, снимки, импорт/экспорт, задачи, отчёт |
| `jobQueue.ts` | очередь задач (пулы gpu/cpu, чекпоинты, отмена, продолжение после перезагрузки) |
| `project.ts` | создание, миграции и проверка проекта (зеркало `engine/.../project/`) |
| `storage.ts` | хранилище ключ-значение: IndexedDB в браузере, память в тестах |
| `start.ts` | запуск: блокировка вкладки, `storage.persist()`, сведения о браузере |

В вебе «отчёт для разработчика» скачивается JSON-файлом. Данные сайта можно посмотреть в
DevTools → Application → IndexedDB → `storycut`.

## Где что лежит у пользователя (Windows)

| Путь | Содержимое |
|---|---|
| `%LOCALAPPDATA%\StoryCut\python` | Python, скачанный uv |
| `%LOCALAPPDATA%\StoryCut\venv` | Окружение движка |
| `%LOCALAPPDATA%\StoryCut\logs\engine.log` | Лог движка |
| `%LOCALAPPDATA%\com.storycut.app\logs\app.log` | Лог оболочки |
| `%LOCALAPPDATA%\StoryCut\jobs.db` | Очередь задач |
| `%LOCALAPPDATA%\StoryCut\models\piper` | Скачанные голоса Piper и их каталог |
| `%LOCALAPPDATA%\StoryCut\recent.json` | Недавние проекты |
| `%LOCALAPPDATA%\StoryCut\reports\` | Отчёты для разработчика |

## API движка

Все маршруты, кроме `GET /api/health`, требуют `Authorization: Bearer <token>`.
Документация OpenAPI доступна у запущенного движка по адресу `/docs`.

| Маршрут | Назначение |
|---|---|
| `GET /api/system` | ОС, CPU, RAM, GPU, FFmpeg, бюджет VRAM |
| `GET/POST /api/jobs`, `POST /api/jobs/{id}/cancel` | Очередь задач |
| `POST /api/projects/create`, `/open`, `PUT /save` | Проекты |
| `GET /api/projects/recent`, `/snapshots`; `POST /snapshots/restore` | Недавние, версии |
| `GET/POST /api/presets`, `DELETE /api/presets/{id}`, `POST /api/presets/{id}/files` | Пресеты серии (ADR 0059) |
| `GET /api/providers`, `PUT /api/providers/settings` | Провайдеры ИИ: цепочка, модели, есть ли ключ |
| `PUT /api/providers/{id}/key`, `POST /api/providers/{id}/test` | Записать/удалить ключ, проверить связь |
| `GET /api/projects/media?directory=&path=` | Файл проекта (например, фрагмент озвучки) |
| `GET /api/tts/voices?language=`, `POST /api/tts/preview` | Голоса языка, образец голоса (аудио) |
| `POST /api/diagnostics/report` | Отчёт для разработчика |
| `WS /api/ws?token=…` | События (`job.updated`) |
