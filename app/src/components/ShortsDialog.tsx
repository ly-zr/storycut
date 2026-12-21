import { ArrowLeft, Copy, Play, RefreshCw, Search, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useJob, submitProjectJob } from "../lib/jobs";
import {
  addShorts,
  canSwitch,
  closeShort,
  deleteShort,
  editShort,
  isShortOpen,
  MAX_PICKS,
  openShort,
  openShortById,
  picksOf,
  pickRequest,
  recutShort,
  SHORT_LENGTHS,
  shortPageText,
  shortsOf,
  withShorts,
} from "../lib/shortCuts";
import { isVertical } from "../lib/frame";
import { formatDuration } from "../lib/time";
import { newId } from "../lib/wizard";
import { snapshotBefore, useProject } from "../state/projectStore";
import { Modal } from "./Modal";
import { ShortCover } from "./ShortCover";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Writes the moments of a finished shorts.pick job into the project as Shorts (ADR 0088). */
export function useShortsFlow(): void {
  const project = useProject((s) => s.project);
  const state = project ? shortsOf(project) : null;
  const job = useJob(state?.job_id);
  useEffect(() => {
    if (!job || !state?.job_id || job.id !== state.job_id) return;
    if (job.status === "queued" || job.status === "running") return;
    const { update } = useProject.getState();
    if (job.status === "done") {
      update((p) => {
        const s = shortsOf(p);
        const added = addShorts(p, picksOf(job.result), s.max_s ?? 60, newId);
        const count = shortsOf(added).items.length - s.items.length;
        return withShorts(added, (st) => ({ ...st, job_id: null, error: count ? null : "none" }));
      });
    } else {
      const error = job.status === "cancelled" ? "cancelled" : (job.error ?? "failed");
      update((p) => withShorts(p, (s) => ({ ...s, job_id: null, error })));
    }
  }, [job, state?.job_id]);
}

/** "Shorts": find moments of the long video, open, re-cut and remove its Shorts. */
export function ShortsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  const state = project ? shortsOf(project) : null;
  const [count, setCount] = useState(state?.count ?? 3);
  const [maxS, setMaxS] = useState<number>(state?.max_s ?? 60);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  if (!project || !state) return null;

  const open = state.open?.id ?? null;
  const running = !!state.job_id;
  const switchable = canSwitch(project) && !running;
  const madeAsShort = !open && isVertical(project.settings.resolution);
  const request = pickRequest(project, count, maxS);

  const run = async (change: () => Promise<void> | void) => {
    setError(null);
    try {
      await change();
    } catch (e) {
      setError(message(e));
    }
  };

  const find = () =>
    run(async () => {
      if (!request) return;
      const job = await submitProjectJob("shorts.pick", request);
      update((p) => withShorts(p, (s) => ({ ...s, job_id: job.id, error: null, count, max_s: maxS })));
    });

  const copy = async (id: string, text: string) => {
    await run(async () => {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    });
  };

  const remove = (id: string) => {
    if (!window.confirm(t("shortCuts.deleteConfirm"))) return;
    void run(async () => {
      await snapshotBefore("shorts");
      update((p) => deleteShort(p, id));
    });
  };

  const recut = (id: string) => {
    if (!window.confirm(t("shortCuts.recutConfirm"))) return;
    void run(async () => {
      await snapshotBefore("shorts");
      update((p) => recutShort(p, id));
    });
  };

  return (
    <Modal title={t("shortCuts.title")} onClose={onClose} wide>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p className="small muted">{t("shortCuts.hint")}</p>
        {madeAsShort ? (
          <p className="small note">{t("shortCuts.alreadyShort")}</p>
        ) : (
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label className="small muted">{t("shortCuts.count")}</label>
            <select className="select small" value={count} disabled={running} onChange={(e) => setCount(Number(e.target.value))}>
              {Array.from({ length: MAX_PICKS }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <label className="small muted">{t("shortCuts.length")}</label>
            <select className="select small" value={maxS} disabled={running} onChange={(e) => setMaxS(Number(e.target.value))}>
              {SHORT_LENGTHS.map((s) => (
                <option key={s} value={s}>
                  {t("shortCuts.upTo", { seconds: s })}
                </option>
              ))}
            </select>
            <button
              className="btn primary"
              disabled={running || !request || !!open}
              title={open ? t("shortCuts.backFirst") : !request ? t("shortCuts.noScenes") : undefined}
              onClick={() => void find()}
            >
              {running ? <span className="spinner small" /> : <Search size={14} />}
              {running ? t("shortCuts.finding") : t("shortCuts.find")}
            </button>
          </div>
        )}
        {state.error && !running && (
          <p className="small note warn">{state.error === "none" ? t("shortCuts.noneFound") : t("shortCuts.failed", { error: state.error })}</p>
        )}

        {open && (
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <span className="small grow">{t("shortCuts.openNow")}</span>
            <button className="btn small" disabled={!switchable} onClick={() => update((p) => closeShort(p))}>
              <ArrowLeft size={13} />
              {t("shortCuts.back")}
            </button>
          </div>
        )}

        {state.items.length === 0 ? (
          !madeAsShort && <p className="small faint">{t("shortCuts.empty")}</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {state.items.map((item, i) => {
              const active = item.id === open;
              return (
                <div key={item.id} className={`card${active ? " active" : ""}`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="row" style={{ gap: 8, alignItems: "center" }}>
                    <Smartphone size={15} className="faint" />
                    <strong>{i + 1}</strong>
                    <input
                      className="input grow"
                      value={item.title}
                      placeholder={t("shortCuts.titlePlaceholder")}
                      onChange={(e) => update((p) => editShort(p, item.id, { title: e.target.value }))}
                    />
                    <span className="small muted" style={{ whiteSpace: "nowrap" }}>
                      {formatDuration(item.start_us)}–{formatDuration(item.end_us)} · {Math.round((item.end_us - item.start_us) / 1e6)} {t("shortCuts.seconds")}
                    </span>
                  </div>
                  {item.description && <p className="small muted">{item.description}</p>}
                  <div className="row" style={{ gap: 6, alignItems: "center" }}>
                    <span className="small faint grow">{item.hashtags.map((h) => `#${h}`).join(" ")}</span>
                    {active ? (
                      <span className="small">{t("shortCuts.opened")}</span>
                    ) : (
                      <button className="btn small" disabled={!switchable} title={switchable ? undefined : t("shortCuts.busy")} onClick={() => update((p) => openShortById(p, item.id))}>
                        <Play size={13} />
                        {t("shortCuts.open")}
                      </button>
                    )}
                    <button className="btn ghost icon" title={copied === item.id ? t("youtube.copied") : t("shortCuts.copy")} onClick={() => void copy(item.id, shortPageText(item))}>
                      <Copy size={14} />
                    </button>
                    <button className="btn ghost icon" disabled={!switchable} title={t("shortCuts.recut")} onClick={() => recut(item.id)}>
                      <RefreshCw size={14} />
                    </button>
                    <button className="btn ghost icon" disabled={!switchable && active} title={t("shortCuts.delete")} onClick={() => remove(item.id)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {!switchable && !running && <p className="small faint">{t("shortCuts.busy")}</p>}
        <p className="small faint">{t("shortCuts.exportHint")}</p>
        {error && <p className="small note warn">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** The line under the top bar while a Short is open, with the way back to the long video. */
export function OpenShortBanner() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  if (!project || !isShortOpen(project)) return null;
  const state = shortsOf(project);
  const index = state.items.findIndex((i) => i.id === state.open?.id);
  const item = state.items[index];
  return (
    <div className="banner info">
      <Smartphone size={14} />
      <span className="grow">{t("shortCuts.banner", { index: index + 1, title: item?.title || "—" })}</span>
      <button className="btn small" disabled={!canSwitch(project)} title={canSwitch(project) ? undefined : t("shortCuts.busy")} onClick={() => update((p) => closeShort(p))}>
        <ArrowLeft size={13} />
        {t("shortCuts.back")}
      </button>
    </div>
  );
}

/** The open Short's YouTube page: its title, description and hashtags, ready to copy. */
export function ShortPage() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  const [copied, setCopied] = useState(false);
  const item = project ? openShort(project) : null;
  if (!item) return null;
  const copy = async () => {
    await navigator.clipboard.writeText(shortPageText(item)).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <h3 className="youtube-heading">{t("shortCuts.page")}</h3>
      <input className="input" value={item.title} placeholder={t("shortCuts.titlePlaceholder")} onChange={(e) => update((p) => editShort(p, item.id, { title: e.target.value }))} />
      <textarea
        className="input"
        rows={3}
        value={item.description}
        placeholder={t("shortCuts.descriptionPlaceholder")}
        onChange={(e) => update((p) => editShort(p, item.id, { description: e.target.value }))}
      />
      <input
        className="input"
        value={item.hashtags.map((h) => `#${h}`).join(" ")}
        placeholder="#history #shorts"
        onChange={(e) => update((p) => editShort(p, item.id, { hashtags: e.target.value.split(/[\s,]+/).map((h) => h.replace(/^#+/, "")).filter(Boolean) }))}
      />
      <div className="row">
        <button className="btn small" onClick={() => void copy()}>
          <Copy size={13} />
          {copied ? t("youtube.copied") : t("shortCuts.copy")}
        </button>
      </div>
      <ShortCover title={item.title || project!.title} folder="shorts" fileName={`short-${shortsOf(project!).items.indexOf(item) + 1}-cover.png`} />
    </div>
  );
}
