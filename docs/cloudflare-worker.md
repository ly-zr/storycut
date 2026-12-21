# Свой Cloudflare Worker для бесплатных картинок FLUX

StoryCut умеет рисовать картинки моделями FLUX через **Cloudflare Workers AI** — бесплатно,
10 000 «нейронов» в день (≈250 картинок FLUX.1-schnell или ≈60 FLUX.2-klein-4B). Обе модели
под Apache 2.0, картинки можно использовать в монетизируемых роликах.

Браузер не может обращаться к API Cloudflare напрямую (CORS), а API-токен нельзя отдавать
странице. Поэтому для **веб-версии** нужен свой маленький сервер — **StoryCut Worker** — в
вашем же аккаунте Cloudflare. Десктопу он не обязателен (там работает ключ
`ACCOUNT_ID:TOKEN`), но тоже может им пользоваться: один Worker на обе версии.

Код Worker: [`worker/storycut-worker.js`](../worker/storycut-worker.js) (решение —
[ADR 0072](decisions/0072-cloudflare-worker.md)).

## Что нужно
- Бесплатный аккаунт Cloudflare: <https://dash.cloudflare.com/sign-up>. Карта не нужна.
- 5 минут.

## Способ 1. Через панель Cloudflare (без установки программ)

1. Откройте **Workers & Pages** → **Create** → **Create Worker** (шаблон «Hello World»).
2. Имя: `storycut-flux` → **Deploy**.
3. **Edit code**: удалите всё содержимое `worker.js`, вставьте целиком файл
   `worker/storycut-worker.js` из репозитория StoryCut → **Deploy**.
4. Вкладка **Bindings** → **Add binding** → **Workers AI** → имя переменной **`AI`** → **Add**.
5. **Settings** → **Variables and Secrets** → **Add** → тип **Secret**, имя
   **`STORYCUT_TOKEN`**, значение — длинный случайный пароль (например, из менеджера паролей,
   от 32 символов) → **Deploy**. Этот пароль защищает вашу дневную квоту от чужих.
6. Скопируйте адрес Worker: `https://storycut-flux.<ваш-поддомен>.workers.dev`.

## Способ 2. Через командную строку (wrangler)

```powershell
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put STORYCUT_TOKEN
```

`wrangler.toml` уже содержит привязку Workers AI под именем `AI`.

## Настройка StoryCut (веб и десктоп одинаково)

1. **Настройки → ИИ-провайдеры → Генерация изображений → Cloudflare Workers AI → Подробнее.**
2. **Адрес StoryCut Worker** — адрес из шага 6.
3. **Ключ** — значение `STORYCUT_TOKEN` → **Сохранить ключ**.
4. **Проверить** → «Работает: Worker · …». Включите галочку провайдера, если он должен
   срабатывать при пакетной генерации, или выбирайте его в окне «Заменить кадр → Сгенерировать».

Модель по умолчанию — `@cf/black-forest-labs/flux-1-schnell` (быстрее и дешевле по квоте).
Для лучшего качества впишите в поле «Модель» `@cf/black-forest-labs/flux-2-klein-4b`.

В десктопе, если адрес Worker пуст, используется прямой доступ по ключу `ACCOUNT_ID:TOKEN`.

## kie.ai через тот же Worker (платно, по желанию)

Веб-версия обращается к kie.ai только через Worker ([ADR 0076](decisions/0076-kie-web-worker.md)):
ключ kie.ai остаётся в вашем аккаунте Cloudflare.

1. Ключ kie.ai — на https://kie.ai/api-key.
2. В Worker: **Settings → Variables and Secrets → Add → Secret**, имя `KIE_API_KEY`, значение —
   ключ kie.ai (или `npx wrangler secret put KIE_API_KEY`). Код Worker обновите до версии 2.
3. В StoryCut: **Генерация изображений → kie.ai → Проверить** — покажет баланс. Отдельно
   вписывать адрес и токен не нужно: берутся из настроек Cloudflare.

В десктопе kie.ai работает напрямую по ключу kie.ai, Worker ему не нужен.

## Текстовые модели через тот же Worker (бесплатно)

С версии 3 Worker отвечает и на запросы текста в формате OpenAI (`/v1/chat/completions`,
`/v1/models`, [ADR 0125](decisions/0125-nvidia-workers-ai-text.md)): провайдер
**Cloudflare Workers AI** в разделе «Текстовые ИИ» пишет сценарии моделями gpt-oss-120b,
Llama 3.3 70B, Mistral Small 3.1 и Qwen3. Квота общая с картинками: 10 000 «нейронов» в день.

1. Обновите код Worker до версии 3 (вставьте новый `storycut-worker.js` или `npx wrangler deploy`).
2. В StoryCut включите **Текстовые ИИ → Cloudflare Workers AI** и нажмите «Проверить». Адрес и
   ключ берутся из настроек Cloudflare FLUX.

В десктопе Worker не обязателен: ключ `ACCOUNT_ID:TOKEN` работает напрямую с API Cloudflare.

## Проверка вручную

```powershell
curl.exe -H "Authorization: Bearer ВАШ_STORYCUT_TOKEN" https://storycut-flux.<поддомен>.workers.dev/health
```

Ответ `{"ok":true,...}` — всё настроено.

## Ошибки

| Сообщение | Причина и что делать |
|---|---|
| `auth: … wrong or missing token` | Ключ в StoryCut не совпадает с секретом `STORYCUT_TOKEN`. |
| `auth: the Worker has no STORYCUT_TOKEN secret` | Не добавлен секрет (шаг 5). |
| `unavailable: … no Workers AI binding named AI` | Не добавлена привязка Workers AI или у неё другое имя (шаг 4). |
| `quota: …` | Дневные 10 000 нейронов закончились; сброс в 00:00 UTC (03:00 МСК). |
| `bad_request: the Worker address must start with https://` | Адрес Worker вписан без `https://`. |
| `no_key: the Worker has no KIE_API_KEY secret` | Для kie.ai не добавлен секрет `KIE_API_KEY`. |
| `quota: kie.ai 402: …` | На kie.ai закончились кредиты. |

## Безопасность и расходы
- Worker работает только с вашим секретом; без него он отвечает 401 и ничего не тратит.
- На бесплатном тарифе Workers при исчерпании квоты Workers AI просто возвращает ошибку —
  денег не списывается. Если вы перешли на платный тариф Workers, лимит не ограничен
  бесплатной квотой: следите за расходами в панели Cloudflare.
- Секрет хранится: в десктопе — в Windows Credential Manager, в веб-версии — в IndexedDB
  браузера (как и остальные ключи веб-версии, [ADR 0003](decisions/0003-web-key-storage.md)).
