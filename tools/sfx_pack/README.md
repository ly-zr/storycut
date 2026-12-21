# Пак звуковых эффектов StoryCut (ADR 0091)

Сборщик пака CC0-звуков. Пак публикуется в GitHub Releases репозитория под тегом
`sfx-pack-v1` (пререлиз, чтобы не мешать автообновлению): `manifest.json` и по архиву на
категорию (`battle.zip`, `nature.zip`…) с SHA-256. Приложение скачивает категории в
Настройках → «Пак звуковых эффектов».

Сборка в CI: Actions → **SFX pack** → Run workflow. Нужен секрет репозитория
`FREESOUND_API_KEY` (бесплатный ключ: https://freesound.org/apiv2/apply). Берутся только
записи с лицензией CC0 (превью высокого качества в Ogg).

Дополнительные CC0-архивы (например, аудиопаки Kenney) перечисляются в
`extra_sources.json`: ссылка на zip, маска файлов и вид звука.

Локально:

```powershell
$env:FREESOUND_API_KEY = "..."
uv run --project engine python tools/sfx_pack/build.py --out dist-sfx
```
