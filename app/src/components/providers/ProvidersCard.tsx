import { ArrowDown, ArrowUp, CheckCircle2, ExternalLink, GripVertical, KeyRound, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChainEntry, CustomLlm, HealthStatus, ProviderSettings, ProvidersState, ProviderStatus } from "../../engine/types";
import { openUrl } from "../../lib/platform";
import { healthHint } from "../../lib/healthHint";
import { requireClient } from "../../state/engineStore";

/** The event "Check everything" sends to open a provider's card: detail = `${chain}:${id}`. */
export const OPEN_PROVIDER_EVENT = "storycut:open-provider";

export function openProviderCard(chain: string, id: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_PROVIDER_EVENT, { detail: `${chain}:${id}` }));
}

/** Moves an item of a list from one place to another (the drag-and-drop of the chains). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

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
    const move = (from: number, to: number) => {
      const next = moveItem(chain, from, to);
      if (next !== chain) void save(next);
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
              chain={field}
              index={index}
              entry={entry}
              info={info}
              web={web}
              first={index === 0}
              last={index === chain.length - 1}
              onMove={(to) => move(index, to)}
              onDropFrom={(from) => move(from, index)}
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
        <CustomServices
          settings={state.settings}
          web={web}
          onSave={(settings) => run(() => requireClient().saveProviderSettings(settings))}
        />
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
  a1111: "http://127.0.0.1:7860",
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
  chain: string;
  index: number;
  entry: ChainEntry;
  info: ProviderStatus;
  web: boolean;
  first: boolean;
  last: boolean;
  /** Moves the row to the given place in the chain. */
  onMove: (to: number) => void;
  /** Another row of this chain was dropped onto this one. */
  onDropFrom: (from: number) => void;
  onPatch: (change: Partial<ChainEntry>) => void;
  onKey: (key: string | null) => Promise<void>;
}

/** Categories whose providers have a model to choose. */
const MODEL_CATEGORIES = new Set(["llm", "music", "image", "video", "tts"]);

/** The drag payload type: the chain and the index of the dragged row. */
const DRAG_TYPE = "application/x-storycut-provider";

function ProviderRow({ chain, index, entry, info, web, first, last, onMove, onDropFrom, onPatch, onKey }: RowProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [dropTarget, setDropTarget] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const fetchedModels = useRef(false);
  const [key, setKey] = useState("");
  const [model, setModel] = useState(entry.model);
  const [baseUrl, setBaseUrl] = useState(entry.base_url);
  const [serverDir, setServerDir] = useState(entry.server_dir ?? "");
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const hint = health && !health.ok ? healthHint(health.message, info.id, info.mode) : null;

  useEffect(() => setModel(entry.model), [entry.model]);
  useEffect(() => setBaseUrl(entry.base_url), [entry.base_url]);
  useEffect(() => setServerDir(entry.server_dir ?? ""), [entry.server_dir]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== `${chain}:${info.id}`) return;
      setOpen(true);
      rowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    window.addEventListener(OPEN_PROVIDER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PROVIDER_EVENT, onOpen);
  }, [chain, info.id]);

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
  const hasModel = MODEL_CATEGORIES.has(info.category) && (info.category !== "tts" || (health?.models.length ?? 0) > 0 || !!entry.model);

  // Opening the settings loads the live model list once (the check lists the models).
  useEffect(() => {
    if (!open || fetchedModels.current || health || testing || !ready || !MODEL_CATEGORIES.has(info.category)) return;
    fetchedModels.current = true;
    void test();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const models = health?.models ?? [];
  const quota = health?.quota ? Object.entries(health.quota) : [];
  return (
    <div
      ref={rowRef}
      id={`provider-${chain}-${info.id}`}
      className={`provider ${entry.enabled ? "" : "disabled"} ${dropTarget ? "drop-target" : ""}`}
      draggable={!open}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, `${chain}:${index}`);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDropTarget(true);
      }}
      onDragLeave={() => setDropTarget(false)}
      onDrop={(e) => {
        setDropTarget(false);
        const [fromChain, from] = e.dataTransfer.getData(DRAG_TYPE).split(":");
        if (fromChain !== chain || from === undefined) return;
        e.preventDefault();
        onDropFrom(Number(from));
      }}
    >
      <div className="provider-top">
        <div className="provider-title">
        {!open && (
          <span className="provider-grip faint" title={t("providers.drag")}>
            <GripVertical size={14} />
          </span>
        )}
        <div className="provider-order">
          <button className="btn ghost icon small" disabled={first} onClick={() => onMove(index - 1)} title={t("providers.up")}>
            <ArrowUp size={13} />
          </button>
          <button className="btn ghost icon small" disabled={last} onClick={() => onMove(index + 1)} title={t("providers.down")}>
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
        </div>
        <div className="provider-actions">
        <button className="btn" disabled={testing} onClick={() => void test()}>
          {testing ? t("providers.testing") : t("providers.test")}
        </button>
        <button className="btn ghost" onClick={() => setOpen((o) => !o)}>
          {open ? t("providers.less") : t("providers.more")}
        </button>
        </div>
      </div>
      <p className="faint small provider-limits">
        {t("providers.limitsLabel")}: {t(`providers.limits.${info.id}`, { defaultValue: t("providers.limitsUnknown") })}
      </p>
      {quota.length > 0 && (
        <p className="small provider-quota">
          {t("providers.quota.title")}:{" "}
          {quota.map(([name, value]) => t(`providers.quota.${name}`, { value: Math.round(value * 100) / 100, defaultValue: `${name}: ${value}` })).join(" · ")}
        </p>
      )}
      {health && (
        <div className={`provider-health ${health.ok ? "ok" : "bad"}`}>
          {health.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
          <span>{health.ok ? t("providers.works", { model: health.message }) : health.message}</span>
        </div>
      )}
      {health && !health.ok && hint && <p className="note warn small">{t(`providers.hint.${hint}`)}</p>}
      {health?.ok && health.warning === "cpu" && <p className="note warn small pre">{t("providers.cpuWarning")}</p>}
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
          {hasModel && (
            <div className="field">
              <span>{t("providers.model")}</span>
              {models.length > 0 && (
                <div className="row">
                  <select
                    className="select grow"
                    value={model === "" ? "" : models.includes(model) ? model : "__other"}
                    onChange={(e) => {
                      if (e.target.value === "__other") return setModel(model || " ");
                      setModel(e.target.value);
                      if (e.target.value !== entry.model) onPatch({ model: e.target.value });
                    }}
                  >
                    <option value="">
                      {t("providers.modelDefault")}
                      {info.default_model ? ` (${info.default_model})` : ""}
                    </option>
                    {models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    <option value="__other">{t("providers.modelOther")}</option>
                  </select>
                  <button className="btn ghost icon small" disabled={testing} title={t("providers.modelsReload")} onClick={() => void test()}>
                    <RefreshCw size={13} />
                  </button>
                </div>
              )}
              {testing && models.length === 0 && <span className="faint small">{t("providers.modelsLoading")}</span>}
              {(models.length === 0 || (model !== "" && !models.includes(model))) && (
                <input
                  className="input"
                  list={`models-${chain}-${info.id}`}
                  placeholder={info.default_model ?? ""}
                  value={model.trim() === "" && model !== "" ? "" : model}
                  onChange={(e) => setModel(e.target.value)}
                  onBlur={() => model.trim() !== entry.model && onPatch({ model: model.trim() })}
                />
              )}
              <datalist id={`models-${chain}-${info.id}`}>
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          )}
          {(info.id === "cloudflare" || info.id === "workers_ai") && (
            <label className="field">
              <span>{t("providers.workerUrl")}</span>
              <input
                className="input"
                placeholder={info.id === "workers_ai" ? t("providers.workerUrlShared") : "https://storycut-flux.<you>.workers.dev"}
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
          {info.id === "chatterbox" && <ChatterboxSpeed entry={entry} onPatch={onPatch} />}
          {info.id === "kokoro" && <p className="muted small">{t("providers.kokoroHint")}</p>}
          {info.id === "google_tts" && <p className="muted small pre">{t("providers.googleTtsHint")}</p>}
          {info.id === "comfyui" && <p className="muted small pre">{t("providers.comfyuiHint")}</p>}
          {info.id === "comfyui_video" && <p className="muted small pre">{t("providers.comfyuiVideoHint")}</p>}
          {info.id === "pollinations" && <p className="muted small">{t("providers.pollinationsHint")}</p>}
          {info.id === "cloudflare" && <p className="muted small pre">{t(web ? "providers.cloudflareWebHint" : "providers.cloudflareHint")}</p>}
          {info.id === "workers_ai" && <p className="muted small pre">{t(web ? "providers.workersAiWebHint" : "providers.workersAiHint")}</p>}
          {info.id === "nvidia" && <p className="muted small pre">{t("providers.nvidiaHint")}</p>}
          {info.key_name === "kie" && <p className="muted small pre">{t("providers.kieHint")}</p>}
          {info.vram_mb && <p className="faint small">{t("providers.vram", { gb: (info.vram_mb / 1024).toFixed(1) })}</p>}
        </div>
      )}
    </div>
  );
}

/** Chatterbox speed settings (ADR 0095): chunk size and the experimental parallel requests. */
function ChatterboxSpeed({ entry, onPatch }: { entry: ChainEntry; onPatch: (change: Partial<ChainEntry>) => void }) {
  const { t } = useTranslation();
  const [chunk, setChunk] = useState(String(entry.chunk_chars || ""));
  useEffect(() => setChunk(String(entry.chunk_chars || "")), [entry.chunk_chars]);
  const commit = () => {
    const value = Math.round(Number(chunk) || 0);
    const clamped = value ? Math.min(600, Math.max(150, value)) : 0;
    setChunk(clamped ? String(clamped) : "");
    if (clamped !== (entry.chunk_chars ?? 0)) onPatch({ chunk_chars: clamped });
  };
  return (
    <>
      <label className="field">
        <span>{t("providers.chunkChars")}</span>
        <input className="input" type="number" min={150} max={600} step={10} placeholder="400" value={chunk} onChange={(e) => setChunk(e.target.value)} onBlur={commit} />
        <span className="faint small">{t("providers.chunkCharsHint")}</span>
      </label>
      <label className="check">
        <input type="checkbox" checked={(entry.parallel ?? 1) > 1} onChange={(e) => onPatch({ parallel: e.target.checked ? 2 : 1 })} />
        <span>{t("providers.parallel")}</span>
      </label>
      <p className="faint small">{t("providers.parallelHint")}</p>
    </>
  );
}

/** A free id for a new service from its name: custom_<latin letters and digits>[_N]. */
export function customId(name: string, taken: string[]): string {
  const base = `custom_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "service"}`;
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return id;
}

/** Ready addresses for popular OpenAI-compatible services (the user can type any other). */
const SERVICE_PRESETS: { name: string; base_url: string; needs_key: boolean }[] = [
  { name: "LM Studio", base_url: "http://127.0.0.1:1234/v1", needs_key: false },
  { name: "OpenAI", base_url: "https://api.openai.com/v1", needs_key: true },
  { name: "DeepSeek", base_url: "https://api.deepseek.com/v1", needs_key: true },
  { name: "xAI Grok", base_url: "https://api.x.ai/v1", needs_key: true },
  { name: "Together AI", base_url: "https://api.together.xyz/v1", needs_key: true },
];

/** Settings → text: services the user added (ADR 0082); each becomes a row of the chain above. */
function CustomServices({
  settings,
  web,
  onSave,
}: {
  settings: ProviderSettings;
  web: boolean;
  onSave: (settings: ProviderSettings) => Promise<void>;
}) {
  const { t } = useTranslation();
  const services = settings.custom_llm ?? [];
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", base_url: "", model: "", needs_key: true });
  const valid = draft.name.trim() !== "" && /^https?:\/\/\S+$/.test(draft.base_url.trim());

  const add = async () => {
    const id = customId(draft.name, [...services.map((s) => s.id), ...settings.llm.map((e) => e.id)]);
    const service: CustomLlm = { id, name: draft.name.trim(), base_url: draft.base_url.trim(), model: draft.model.trim(), needs_key: draft.needs_key };
    await onSave({
      ...settings,
      custom_llm: [...services, service],
      // A service the user just added is meant to be used: first in the chain, enabled.
      llm: [{ id, enabled: true, model: "", base_url: "" }, ...settings.llm],
    });
    setDraft({ name: "", base_url: "", model: "", needs_key: true });
    setAdding(false);
  };

  const remove = (id: string) =>
    void onSave({ ...settings, custom_llm: services.filter((s) => s.id !== id), llm: settings.llm.filter((e) => e.id !== id) });

  return (
    <div className="custom-services">
      <h4>{t("providers.custom.title")}</h4>
      <p className="muted small">{t(web ? "providers.custom.hintWeb" : "providers.custom.hint")}</p>
      {services.map((service) => (
        <div key={service.id} className="row">
          <strong>{service.name}</strong>
          <span className="faint small mono grow">{service.base_url}</span>
          <button className="btn small ghost icon" title={t("providers.custom.remove")} onClick={() => remove(service.id)}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      {adding ? (
        <div className="card">
          <div className="row wrap">
            {SERVICE_PRESETS.map((preset) => (
              <button key={preset.name} className="btn small" onClick={() => setDraft({ ...draft, ...preset })}>
                {preset.name}
              </button>
            ))}
          </div>
          <div className="form-grid">
            <label className="field">
              <span>{t("providers.custom.name")}</span>
              <input className="input" maxLength={60} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="field">
              <span>{t("providers.custom.url")}</span>
              <input className="input mono" placeholder="https://…/v1" value={draft.base_url} onChange={(e) => setDraft({ ...draft, base_url: e.target.value })} />
            </label>
            <label className="field">
              <span>{t("providers.custom.model")}</span>
              <input className="input mono" placeholder={t("providers.custom.modelHint")} value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={draft.needs_key} onChange={(e) => setDraft({ ...draft, needs_key: e.target.checked })} />
            <span>{t("providers.custom.needsKey")}</span>
          </label>
          <div className="row">
            <button className="btn primary" disabled={!valid} onClick={() => void add()}>
              <Plus size={14} />
              {t("providers.custom.add")}
            </button>
            <button className="btn ghost" onClick={() => setAdding(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button className="btn" onClick={() => setAdding(true)}>
            <Plus size={14} />
            {t("providers.custom.open")}
          </button>
        </div>
      )}
    </div>
  );
}
