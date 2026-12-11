import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset } from "../engine/types";
import { withBookends } from "../lib/assembly";
import {
  BOOKEND_KINDS,
  bookendLength,
  bookendsOf,
  MAX_BOOKEND_US,
  MIN_BOOKEND_US,
  type Bookend,
  type BookendKind,
  type Bookends,
} from "../lib/bookends";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";
import { Modal } from "./Modal";

const fileName = (path: string): string => path.split("/").pop() ?? path;
const seconds = (us: number): string => (us / 1e6).toFixed(1).replace(/\.0$/, "");

/** "Intro and outro" (ADR 0060): a clip of the media library at the start and end of the video. */
export function BookendsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const [draft, setDraft] = useState<Bookends>(() => (project ? bookendsOf(project) : { intro: null, outro: null }));
  const media = useMemo(
    () =>
      (Object.values(project?.assets ?? {}) as MediaAsset[])
        .filter((a) => a.kind === "video" || a.kind === "image")
        .sort((a, b) => (a.kind === b.kind ? fileName(a.path).localeCompare(fileName(b.path)) : a.kind === "video" ? -1 : 1)),
    [project?.assets],
  );

  if (!project) return null;
  const assetOf = (bookend: Bookend | null): MediaAsset | null =>
    bookend ? ((project.assets[bookend.asset_id] as MediaAsset | undefined) ?? null) : null;

  const choose = (kind: BookendKind, assetId: string) => {
    const asset = media.find((a) => a.id === assetId);
    setDraft((d) => ({ ...d, [kind]: asset ? { asset_id: asset.id, duration_us: bookendLength(asset, d[kind]?.duration_us) } : null }));
  };
  const setSeconds = (kind: BookendKind, value: number) => {
    const bookend = draft[kind];
    const asset = assetOf(bookend);
    if (!bookend || !asset || !Number.isFinite(value)) return;
    // Clamped when applied: typing "15" passes through "1".
    setDraft((d) => ({ ...d, [kind]: { ...bookend, duration_us: Math.round(Math.min(MAX_BOOKEND_US, Math.max(0, value * 1e6))) } }));
  };

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    const fit = (bookend: Bookend | null): Bookend | null => {
      const asset = assetOf(bookend);
      return bookend && asset ? { ...bookend, duration_us: bookendLength(asset, bookend.duration_us) } : null;
    };
    const next: Bookends = { intro: fit(draft.intro), outro: fit(draft.outro) };
    useProject.getState().update((p) => withBookends(p, next));
    onClose();
  };

  return (
    <Modal title={t("bookends.title")} onClose={onClose}>
      <form onSubmit={apply} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p className="small muted">{t("bookends.hint")}</p>
        {!media.length && <p className="small">{t("bookends.noMedia")}</p>}
        {BOOKEND_KINDS.map((kind) => {
          const bookend = draft[kind];
          const asset = assetOf(bookend);
          return (
            <div key={kind} className="row" style={{ gap: 12, alignItems: "flex-start" }}>
              {asset && (
                <div style={{ width: 128, flex: "none" }}>
                  <AssetThumb asset={asset} />
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1, minWidth: 0 }}>
                <label className="field">
                  <span>{t(`bookends.${kind}`)}</span>
                  <select className="input" value={bookend?.asset_id ?? ""} onChange={(e) => choose(kind, e.target.value)}>
                    <option value="">{t("bookends.none")}</option>
                    {media.map((a) => (
                      <option key={a.id} value={a.id}>
                        {`${t(`bookends.kind.${a.kind}`)} · ${fileName(a.path)}`}
                      </option>
                    ))}
                  </select>
                </label>
                {bookend && asset?.kind === "image" && (
                  <label className="field">
                    <span>{t("bookends.seconds")}</span>
                    <input
                      className="input"
                      type="number"
                      min={MIN_BOOKEND_US / 1e6}
                      max={MAX_BOOKEND_US / 1e6}
                      step={0.5}
                      value={seconds(bookend.duration_us)}
                      onChange={(e) => setSeconds(kind, Number(e.target.value))}
                    />
                  </label>
                )}
                {bookend && asset?.kind === "video" && (
                  <p className="small muted">
                    {t((asset.duration_us ?? 0) > MAX_BOOKEND_US ? "bookends.videoCut" : "bookends.video", {
                      seconds: seconds(bookend.duration_us),
                    })}
                  </p>
                )}
              </div>
            </div>
          );
        })}
        <p className="small muted">{t("bookends.shift")}</p>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn primary">
            {t("bookends.apply")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
