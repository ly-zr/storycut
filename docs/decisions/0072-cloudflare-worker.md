# 0072. Свой Cloudflare Worker для FLUX в вебе и десктопе

Дата: 2026-12-10 · Статус: принято

## Контекст
Cloudflare Workers AI даёт бесплатные картинки FLUX (10 000 «нейронов» в день), но его
REST API не отвечает браузеру (CORS), а API-токен аккаунта нельзя держать на странице. По
[ADR 0071](0071-paid-and-free-generators.md) Cloudflare был только в десктопе.

## Решение
- **StoryCut Worker** (`worker/storycut-worker.js`) — один файл без зависимостей, который
  пользователь разворачивает в своём аккаунте (вставкой в панель или `wrangler deploy`).
  Картинки делает привязка Workers AI `env.AI`, поэтому API-токен Cloudflare не нужен вовсе.
- Доступ — по секрету Worker `STORYCUT_TOKEN` (`Authorization: Bearer`), сравнение за
  постоянное время. CORS открыт (`*`): веб-версия живёт на другом домене, а без секрета
  Worker отвечает 401.
- API: `GET /health`, `POST /image {prompt, model, width, height, seed}` → байты картинки.
  Ошибки — JSON `{error, kind}` с теми же видами, что у провайдеров (`auth`, `quota`,
  `bad_request`, `unavailable`). FLUX.1-schnell отдаёт квадрат — центральную полосу 16:9
  вырезает клиент (Pillow в движке, `OffscreenCanvas` в браузере), как и при прямом доступе.
- Провайдер `cloudflare` один на оба режима: если в настройках цепочки задан адрес
  (`base_url`), запросы идут в Worker, а ключ — его секрет; иначе десктоп использует
  `ACCOUNT_ID:TOKEN` напрямую. В вебе адрес Worker обязателен.
- Веб-движок теперь принимает `provider` и `model` задачи `image.generate`, как Python-движок.
- Проверки: `node --test worker/` (без Cloudflare, с поддельной `env.AI`) — в CI.

## Последствия
- Cloudflare FLUX доступен в веб-версии; один Worker обслуживает обе версии.
- Входные поля Workers AI (multipart у FLUX.2, только `prompt`/`steps` у FLUX.1-schnell)
  записаны по документации и не проверены на настоящем аккаунте — первая проверка у
  пользователя по [docs/cloudflare-worker.md](../cloudflare-worker.md).
- kie.ai в вебе по-прежнему нет: его можно добавить в тот же Worker позже (ключ kie.ai —
  секрет Worker), если понадобится.
