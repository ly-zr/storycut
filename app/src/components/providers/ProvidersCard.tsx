import { ArrowDown, ArrowUp, CheckCircle2, ExternalLink, KeyRound, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChainEntry, HealthStatus, ProvidersState, ProviderStatus } from "../../engine/types";
import { openUrl } from "../../lib/platform";
import { requireClient } from "../../state/engineStore";

/** Settings → AI providers: the text-model chain, API keys and connection tests. */
export function ProvidersCard() {
  const { t } = useTranslation();
  const [state, setState] = useState<ProvidersState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const web = requireClient().kind === "browser";

  const run = useCallback(async (action: () => Promise<ProvidersState>) => {
    setError(null);
    try {
      setState(await action());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void run(() => requireClient().providers());
  }, [run]);

  if (!state) {
    return (
      <section className="card">
        <h3>{t("providers.title")}</h3>
        {error ? <p className="error-text">{error}</p> : <p className="muted">{t("common.loading")}</p>}
      </section>
    );
  }

  const chainList = (field: "llm" | "media" | "music" | "tts" | "image" | "ranking" | "video") => {
    const chain = state.settings[field] ?? [];
    const save = (entries: ChainEntry[]) =>
      run(() => requireClient().saveProviderSettings({ ...state.settings, [field]: entries }));
    const move = (index: number, delta: number) => {
      const next = [...chain];
      const [entry] = next.splice(index, 1);
      next.splice(index + delta, 0, entry!);
      void save(next);
    };
    const patch = (id: string, change: Partial<ChainEntry>) =>
      void save(chain.map((e) => (e.id === id ? { ...e, ...change } : e)));
    return (
      <div className="provider-list">
        {chain.map((entry, index) => {
          const info = state.providers.find((p) => p.id === entry.id);
          if (!info) return null;
          return (
            <ProviderRow
              key={entry.id}
              entry={entry}
              info={info}
              web={web}
              first={index === 0}
              last={index === chain.length - 1}
              onMove={(delta) => move(index, delta)}
              onPatch={(change) => patch(entry.id, change)}
              onKey={(key) => run(() => requireClient().setProviderKey(entry.id, key))}
            />
          );
        })}
      </div>
    );
  };
  const hasMedia = state.providers.some((p) => p.category === "media");
  const hasMusic = state.providers.some((p) => p.category === "music");
  const hasImage = (state.settings.image ?? []).some((e) => state.providers.some((p) => p.id === e.id));
  const hasTts = (state.settings.tts ?? []).some((e) => state.providers.some((p) => p.id === e.id));
  const hasVideo = (state.settings.video ?? []).some((e) => state.providers.some((p) => p.id === e.id));
  const hasRanking = (state.settings.ranking ?? []).some((e) => state.providers.some((p) => p.id === e.id));

  return (
    <>
      <section className="card">
        <h3>{t("providers.title")}</h3>
        <p className="muted">{t("providers.llmHint")}</p>
        <p className="note">
          {web ? t("providers.keysWeb") : state.keys_persistent ? t("providers.keysSystem") : t("providers.keysMemory")}
        </p>
        {error && <p className="error-text">{error}</p>}
        {chainList("llm")}
      </section>
      {hasMedia && (
        <section className="card">
          <h3>{t("providers.mediaTitle")}</h3>
          <p className="muted">{t("providers.mediaHint")}</p>
          {chainList("media")}
        </section>
      )}
      {hasRanking && (
        <section className="card">
          <h3>{t("providers.rankingTitle")}</h3>
          <p className="muted">{t("providers.rankingHint")}</p>
          {chainList("ranking")}
        </section>
      )}
      {hasMusic && (
        <section className="card">
          <h3>{t("providers.musicTitle")}</h3>
          <p className="muted">{t("providers.musicHint")}</p>
          {chainList("music")}
        </section>
      )}
      {hasImage && (
        <section className="card">
          <h3>{t("providers.imageTitle")}</h3>
          <p className="muted">{t("providers.imageHint")}</p>
          {chainList("image")}
        </section>
      )}
      {hasVideo && (
        <section className="card">
          <h3>{t("providers.videoTitle")}</h3>
          <p className="muted">{t("providers.videoHint")}</p>
          {chainList("video")}
        </section>
      )}
      {hasTts && (
        <section className="card">
          <h3>{t("providers.ttsTitle")}</h3>
          <p className="muted">{t("providers.ttsHint")}</p>
          {chainList("tts")}
        </section>
      )}
    </>
  );
}

/** Default addresses of local servers (the placeholder of the address field). */
const LOCAL_URLS: Record<string, string> = {
  ace_step: "http://127.0.0.1:8001",
  chatterbox: "http://127.0.0.1:8004",
  kokoro: "http://127.0.0.1:8880",
  comfyui: "http://127.0.0.1:8188",
  comfyui_video: "http://127.0.0.1:8188",
};

/** Local servers StoryCut starts in the background while they are enabled (desktop only). */
const AUTOSTART = new Set(["ace_step", "chatterbox", "kokoro", "comfyui"]);

/** How to get a local voice server running: the archive to download and the script to start. */
interface ServerSetupInfo {
  archive: string;
  script: string;
  scriptUrl: string;
  /** i18n key of an extra step (a tool the script needs). */
  extra?: string;
  extraUrl?: string;
}

const SERVER_SETUP: Record<string, ServerSetupInfo> = {
  chatterbox: {
    archive: "https://github.com/devnen/Chatterbox-TTS-Server/archive/refs/heads/main.zip",
    script: "start.bat",
    scriptUrl: "https://github.com/devnen/Chatterbox-TTS-Server/blob/main/start.bat",
  },
  kokoro: {
    archive: "https://github.com/remsky/Kokoro-FastAPI/archive/refs/heads/master.zip",
    script: "start-gpu.ps1",
    scriptUrl: "https://github.com/remsky/Kokoro-FastAPI/blob/master/start-gpu.ps1",
    extra: "providers.setupUv",
    extraUrl: "https://docs.astral.sh/uv/getting-started/installation/",
  },
};

function ServerSetup({ setup, web }: { setup: ServerSetupInfo; web: boolean }) {
  const { t } = useTranslation();
  const link = (url: string, text: string) => (
    <button className="btn ghost link" onClick={() => void openUrl(url)}>
      <ExternalLink size={13} />
      {text}
    </button>
  );
  return (
    <div className="muted small">
      <p>{t("providers.setupTitle")}</p>
      <ol>
        <li>
          {t("providers.setupDownload")} {link(setup.archive, t("providers.setupArchive"))}
        </li>
        {setup.extra && setup.extraUrl && (
          <li>
            {t(setup.extra)} {link(setup.extraUrl, "uv")}
          </li>
        )}
        <li>
          {t(setup.script.endsWith(".ps1") ? "providers.setupRunPs1" : "providers.setupRun", { script: setup.script })}{" "}
          {link(setup.scriptUrl, setup.script)}
        </li>
        <li>{t(web ? "providers.setupWeb" : "providers.setupDesktop")}</li>
      </ol>
    </div>
  );
}

interface RowProps {
  entry: ChainEntry;
  info: ProviderStatus;
  web: boolean;
  first: boolean;
  last: boolean;
  onMove: (delta: number) => void;
  onPatch: (change: Partial<ChainEntry>) => void;
  onKey: (key: string | null) => Promise<void>;
}

function ProviderRow({ entry, info, web, first, last, onMove, onPatch, onKey }: RowProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [model, setModel] = useState(entry.model);
  const [baseUrl, setBaseUrl] = useState(entry.base_url);
  const [serverDir, setServerDir] = useState(entry.server_dir ?? "");
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => setModel(entry.model), [entry.model]);
  useEffect(() => setBaseUrl(entry.base_url), [entry.base_url]);
  useEffect(() => setServerDir(entry.server_dir ?? ""), [entry.server_dir]);

  const test = async () => {
    setTesting(true);
    setHealth(null);
    try {
      setHealth(await requireClient().testProvider(info.id));
    } catch (e) {
      setHealth({ ok: false, message: e instanceof Error ? e.message : String(e), models: [] });
    } finally {
      setTesting(false);
    }
  };

  const ready = info.needs_key ? info.has_key : true;
  return (
    <div className={`provider ${entry.enabled ? "" : "disabled"}`}>
      <div className="provider-top">
        <div className="provider-order">
          <button className="btn ghost icon small" disabled={first} onClick={() => onMove(-1)} title={t("providers.up")}>
            <ArrowUp size={13} />
          </button>
          <button className="btn ghost icon small" disabled={last} onClick={() => onMove(1)} title={t("providers.down")}>
            <ArrowDown size={13} />
          </button>
        </div>
        <label className="check">
          <input type="checkbox" checked={entry.enabled} onChange={(e) => onPatch({ enabled: e.target.checked })} />
          <strong>{info.name}</strong>
        </label>
        <span className="tag">{t(`providers.mode.${info.mode}`)}</span>
        <span className={`provider-key ${ready ? "ok" : ""}`}>
          {info.needs_key ? (info.has_key ? t("providers.keySet") : t("providers.noKey")) : t("providers.noKeyNeeded")}
        </span>
        <span className="grow" />
        <button className="btn" disabled={testing} onClick={() => void test()}>
          {testing ? t("providers.testing") : t("providers.test")}
        </button>
        <button className="btn ghost" onClick={() => setOpen((o) => !o)}>
          {open ? t("providers.less") : t("providers.more")}
        </button>
      </div>
      {health && (
        <div className={`provider-health ${health.ok ? "ok" : "bad"}`}>
          {health.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          <span>{health.ok ? t("providers.works", { model: health.message }) : health.message}</span>
        </div>
      )}
      {open && (
        <div className="provider-details">
          {info.needs_key && (
            <div className="row">
              <KeyRound size={14} className="faint" />
              <input
                className="input grow"
                type="password"
                autoComplete="off"
                placeholder={info.has_key ? t("providers.replaceKey") : t("providers.pasteKey")}
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <button
                className="btn primary"
                disabled={!key.trim()}
                onClick={() => void onKey(key).then(() => setKey(""))}
              >
                {t("providers.saveKey")}
              </button>
              {info.has_key && (
                <button className="btn" onClick={() => void onKey(null)}>
                  {t("providers.removeKey")}
                </button>
              )}
            </div>
          )}
          {info.key_url && (
            <button className="btn ghost link" onClick={() => void openUrl(info.key_url!)}>
              <ExternalLink size={13} />
              {info.needs_key ? t("providers.getKey") : info.mode === "local" ? t("providers.install") : t("providers.site")}
            </button>
          )}
          {(info.category === "llm" || info.category === "music" || info.category === "image" || info.category === "video") && (
          <label className="field">
            <span>{t("providers.model")}</span>
            <input
              className="input"
              list={`models-${info.id}`}
              placeholder={info.default_model ?? ""}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              onBlur={() => model !== entry.model && onPatch({ model: model.trim() })}
            />
            <datalist id={`models-${info.id}`}>
              {health?.models.map((m) => <option key={m} value={m} />)}
            </datalist>
          </label>
          )}
          {info.id === "cloudflare" && (
            <label className="field">
              <span>{t("providers.workerUrl")}</span>
              <input
                className="input"
                placeholder="https://storycut-flux.<you>.workers.dev"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                onBlur={() => baseUrl !== entry.base_url && onPatch({ base_url: baseUrl.trim() })}
              />
            </label>
          )}
          {info.mode === "local" && info.category !== "ranking" && (
            <label className="field">
              <span>{t("providers.serverUrl")}</span>
              <input
                className="input"
                placeholder={LOCAL_URLS[info.id] ?? "http://127.0.0.1:11434"}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                onBlur={() => baseUrl !== entry.base_url && onPatch({ base_url: baseUrl.trim() })}
              />
            </label>
          )}
          {info.id === "ollama" && <p className="muted small">{web ? t("providers.ollamaWeb") : t("providers.ollamaHint")}</p>}
          {AUTOSTART.has(info.id) && !web && (
            <label className="field">
              <span>{t("providers.serverFolder")}</span>
              <input
                className="input"
                placeholder={t("providers.serverFolderAuto")}
                value={serverDir}
                onChange={(e) => setServerDir(e.target.value)}
                onBlur={() => serverDir !== (entry.server_dir ?? "") && onPatch({ server_dir: serverDir.trim() })}
              />
              <span className="faint small">{t("providers.autostartHint")}</span>
            </label>
          )}
          {info.id === "ace_step" && <p className="muted small">{t("providers.aceStepHint")}</p>}
          {SERVER_SETUP[info.id] && <ServerSetup setup={SERVER_SETUP[info.id]!} web={web} />}
          {info.id === "chatterbox" && <p className="muted small">{t("providers.chatterboxHint")}</p>}
          {info.id === "kokoro" && <p className="muted small">{t("providers.kokoroHint")}</p>}
          {info.id === "comfyui" && <p className="muted small pre">{t("providers.comfyuiHint")}</p>}
          {info.id === "comfyui_video" && <p className="muted small pre">{t("providers.comfyuiVideoHint")}</p>}
          {info.id === "pollinations" && <p className="muted small">{t("providers.pollinationsHint")}</p>}
          {info.id === "cloudflare" && <p className="muted small pre">{t(web ? "providers.cloudflareWebHint" : "providers.cloudflareHint")}</p>}
          {info.key_name === "kie" && <p className="muted small pre">{t("providers.kieHint")}</p>}
          {info.vram_mb && <p className="faint small">{t("providers.vram", { gb: (info.vram_mb / 1024).toFixed(1) })}</p>}
        </div>
      )}
    </div>
  );
}
