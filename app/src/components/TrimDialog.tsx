import { Scissors } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset } from "../engine/types";
import { cachedUrl } from "../lib/audioPlayer";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import { addTrimmed, type TrimmedItem } from "../lib/library";
import { formatDuration } from "../lib/time";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { Modal } from "./Modal";

const MIN_US = 200_000;

/**
 * "Cut a fragment" (ADR 0083): marks the start and end on a long video (an archive film) and
 * makes the fragment a new asset of the library; the original stays untouched.
 */
export function TrimDialog({ asset, onClose, onDone }: { asset: MediaAsset; onClose: () => void; onDone: (assetId: string) => void }) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const total = asset.duration_us ?? 0;
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(Math.min(total, 10_000_000));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const directory = useProject.getState().directory;
    const client = requireClient();
    if (!directory || !client.readMedia) return;
    // The light preview copy when there is one: an archive film can be gigabytes.
    const path = asset.proxy_path ?? asset.path;
    void cachedUrl(`${directory}|${path}`, () => client.readMedia!(directory, path)).then(setUrl, (e: unknown) => setError(String(e)));
  }, [asset]);

  const now = () => Math.round((video.current?.currentTime ?? 0) * 1e6);
  const valid = end - start >= MIN_US && end <= total + 1000;

  const cut = async () => {
    const directory = useProject.getState().directory;
    if (!directory) return;
    setBusy(true);
    setError(null);
    try {
      const job = await submitProjectJob("media.trim", { directory, path: asset.path, start_us: start, end_us: end });
      const done = await waitForJob(job.id);
      if (done.status !== "done" || !done.result) throw new Error(done.error || done.status);
      let id = "";
      useProject.getState().update((p) => {
        const out = addTrimmed(p, asset.id, done.result as unknown as TrimmedItem);
        id = out.assetId;
        return out.project;
      });
      onDone(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("trim.title")} onClose={onClose} wide>
      <p className="muted small">{t("trim.hint")}</p>
      {url ? <video ref={video} className="trim-video" src={url} controls preload="metadata" /> : <p className="muted">{t("common.loading")}</p>}
      <div className="row">
        <button className="btn" onClick={() => setStart(Math.min(now(), Math.max(0, end - MIN_US)))}>
          {t("trim.setStart")}
        </button>
        <span className="mono">{formatDuration(start)}</span>
        <span className="faint">→</span>
        <span className="mono">{formatDuration(end)}</span>
        <button className="btn" onClick={() => setEnd(Math.max(now(), start + MIN_US))}>
          {t("trim.setEnd")}
        </button>
        <span className="grow faint small">{t("trim.length", { value: formatDuration(Math.max(0, end - start)) })}</span>
      </div>
      <p className="faint small">{t("trim.license")}</p>
      {error && <p className="error-text">{error}</p>}
      <div className="row">
        <button className="btn primary" disabled={!valid || busy} onClick={() => void cut()}>
          <Scissors size={14} />
          {busy ? t("trim.cutting") : t("trim.cut")}
        </button>
        <button className="btn ghost" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </div>
    </Modal>
  );
}
