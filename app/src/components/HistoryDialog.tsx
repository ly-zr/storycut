import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Snapshot } from "../engine/types";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { Modal } from "./Modal";

export function HistoryDialog({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const directory = useProject((s) => s.directory);
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!directory) return;
    requireClient()
      .snapshots(directory)
      .then(setSnapshots)
      .catch((e: unknown) => setError(String(e)));
  }, [directory]);

  const restore = async (name: string) => {
    if (!directory || !window.confirm(t("history.confirm"))) return;
    try {
      // Save pending edits first so nothing is lost; the restore snapshots the saved state.
      await useProject.getState().save();
      const result = await requireClient().restoreSnapshot(directory, name);
      useProject.getState().setLoaded(result.directory, result.project);
      onClose();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <Modal title={t("history.title")} onClose={onClose}>
      {error && <p className="error-text">{error}</p>}
      {snapshots === null && !error && <p className="muted">{t("common.loading")}</p>}
      {snapshots?.length === 0 && <p className="muted">{t("history.empty")}</p>}
      <div className="history-list">
        {snapshots?.map((s) => (
          <div className="history-item" key={s.name}>
            <span className="grow">
              {new Date(s.saved_at * 1000).toLocaleString(i18n.language)}
            </span>
            <span className="faint">{Math.ceil(s.size / 1024)} KB</span>
            <button className="btn" onClick={() => void restore(s.name)}>
              {t("history.restore")}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}
