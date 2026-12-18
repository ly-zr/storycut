import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ProvidersCard } from "../components/providers/ProvidersCard";
import { IpAdapterCard } from "../components/IpAdapterCard";
import { SfxPackCard } from "../components/SfxPackCard";
import { SystemCheckCard } from "../components/SystemCheck";
import { UpdateSettings } from "../components/UpdateBanner";
import type { SystemInfo } from "../engine/types";
import { setUiLanguage, UI_LANGUAGES, type UiLanguage } from "../i18n";
import { appLogDir, isTauri, revealPath } from "../lib/platform";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { favoriteId, useFavoriteVoices } from "../lib/voicePreview";
import { Star, X } from "lucide-react";

export function SettingsScreen() {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    void import("@tauri-apps/api/app").then(({ getVersion }) => getVersion().then(setAppVersion, () => undefined));
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const directory = useProject((s) => s.directory);

  const load = useCallback(() => {
    setError(null);
    requireClient()
      .system()
      .then(setInfo)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  useEffect(load, [load]);

  const makeReport = async () => {
    setBusy(true);
    try {
      const result = await requireClient().diagnosticsReport(
        directory ?? undefined,
        await appLogDir(),
      );
      setReport(result.path);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const gpu = info?.gpus[0];
  const browser = info?.browser;
  const gb = (mb: number) => t("common.gb", { value: (mb / 1024).toFixed(1) });

  return (
    <div className="settings">
      <div className="settings-inner">
        <h1>{t("settings.title")}</h1>

        <section className="card">
          <h3>{t("settings.interface")}</h3>
          <label className="field" style={{ maxWidth: 260 }}>
            <span>{t("settings.uiLanguage")}</span>
            <select
              className="select"
              value={i18n.language}
              onChange={(e) => setUiLanguage(e.target.value as UiLanguage)}
            >
              {UI_LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {code === "ru" ? "Русский" : "English"}
                </option>
              ))}
            </select>
          </label>
        </section>

        {isTauri() && (
          <section className="card">
            <h3>{t("update.title")}</h3>
            <UpdateSettings version={appVersion} />
          </section>
        )}

        <SystemCheckCard />

        <ProvidersCard />

        <FavoriteVoicesCard />

        <SfxPackCard />

        <IpAdapterCard />

        <section className="card">
          <div className="row">
            <h3 className="grow">{t("settings.system")}</h3>
            <button className="btn" onClick={load}>
              {t("common.refresh")}
            </button>
          </div>
          {error && <p className="error-text">{error}</p>}
          {!info && !error && <p className="muted">{t("common.loading")}</p>}
          {info && (
            <>
              {browser && <p className="note">{t("web.settingsNote")}</p>}
              {!gpu && !browser && <p className="note warn">{t("settings.noGpu")}</p>}
              {browser ? (
                <dl className="kv">
                  <dt>{t("settings.engineVersion")}</dt>
                  <dd>{info.engine_version}</dd>
                  <dt>{t("web.browser")}</dt>
                  <dd className="mono">{browser.user_agent}</dd>
                  <dt>{t("web.cpuThreads")}</dt>
                  <dd>{info.cpu_threads ?? "?"}</dd>
                  {info.ram_total_mb > 0 && (
                    <>
                      <dt>{t("settings.ram")}</dt>
                      <dd>{t("web.atLeast", { value: gb(info.ram_total_mb) })}</dd>
                    </>
                  )}
                  <dt>WebGPU</dt>
                  <dd>{browser.webgpu ?? t("common.no")}</dd>
                  <dt>{t("web.storage")}</dt>
                  <dd>
                    {browser.storage_usage_mb !== null && browser.storage_quota_mb !== null
                      ? `${t("common.mb", { value: browser.storage_usage_mb })} / ${gb(browser.storage_quota_mb)}`
                      : "?"}
                    {" · "}
                    {browser.storage_persisted ? t("web.persisted") : t("web.notPersisted")}
                  </dd>
                </dl>
              ) : (
              <dl className="kv">
                <dt>{t("settings.engineVersion")}</dt>
                <dd>{info.engine_version} (Python {info.python})</dd>
                <dt>{t("settings.os")}</dt>
                <dd>{info.os}</dd>
                <dt>{t("settings.cpu")}</dt>
                <dd>
                  {info.cpu} · {info.cpu_cores ?? "?"}/{info.cpu_threads ?? "?"}
                </dd>
                <dt>{t("settings.ram")}</dt>
                <dd>
                  {gb(info.ram_available_mb)} / {gb(info.ram_total_mb)}
                </dd>
                {gpu && (
                  <>
                    <dt>{t("settings.gpu")}</dt>
                    <dd>
                      {gpu.name} · {gb(gpu.vram_total_mb)} · driver {gpu.driver}
                    </dd>
                    <dt>{t("settings.vramBudget")}</dt>
                    <dd>{gb(info.vram_budget_mb)}</dd>
                  </>
                )}
                <dt>{t("settings.ffmpeg")}</dt>
                <dd>
                  {info.ffmpeg.found
                    ? (info.ffmpeg.version ?? info.ffmpeg.path)
                    : t("settings.ffmpegMissing")}
                </dd>
                <dt>{t("settings.nvenc")}</dt>
                <dd>
                  {info.ffmpeg.nvenc_encoders?.length
                    ? info.ffmpeg.nvenc_encoders.join(", ")
                    : t("common.no")}
                </dd>
                <dt>{t("settings.dataDir")}</dt>
                <dd className="mono">{info.data_dir}</dd>
              </dl>
              )}
            </>
          )}
        </section>

        <section className="card">
          <h3>{t("settings.diagnostics")}</h3>
          <p className="muted">{t(info?.browser ? "web.reportHint" : "settings.reportHint")}</p>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => void makeReport()}>
              {t("settings.report")}
            </button>
          </div>
          {report && (
            <div className="row">
              <span className="grow mono">{t("settings.reportReady", { path: report })}</span>
              {isTauri() && (
                <button className="btn" onClick={() => void revealPath(report)}>
                  {t("settings.showInFolder")}
                </button>
              )}
            </div>
          )}
        </section>

        <section className="card">
          <h3>{t("settings.testJobs")}</h3>
          <div className="row">
            <button
              className="btn"
              onClick={() =>
                void requireClient().submitJob("debug.countdown", { steps: 20, step_s: 0.25 })
              }
            >
              {t("settings.runTestCpu")}
            </button>
            <button
              className="btn"
              onClick={() =>
                void requireClient().submitJob("debug.gpu_countdown", { steps: 20, step_s: 0.25 })
              }
            >
              {t("settings.runTestGpu")}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

/** The favourite voices of every project (step 5 stars them). */
function FavoriteVoicesCard() {
  const { t } = useTranslation();
  const favorites = useFavoriteVoices((s) => s.favorites);
  const remove = useFavoriteVoices((s) => s.remove);
  return (
    <section className="card">
      <h3>{t("voice.favorites.settings")}</h3>
      <p className="muted small">{t("voice.favorites.settingsHint")}</p>
      {favorites.length === 0 && <p className="faint small">{t("voice.favorites.empty")}</p>}
      {favorites.map((f) => (
        <div className="row" key={favoriteId(f)}>
          <Star size={13} className="accent" fill="currentColor" />
          <span className="grow">
            {f.name}{" "}
            <span className="faint small">
              · {t(`voice.providers.${f.provider}`, { defaultValue: f.provider })} · {t(`languages.${f.language}`)}
            </span>
          </span>
          <button className="btn ghost icon small" title={t("voice.favorites.remove")} onClick={() => remove(favoriteId(f))}>
            <X size={13} />
          </button>
        </div>
      ))}
    </section>
  );
}
