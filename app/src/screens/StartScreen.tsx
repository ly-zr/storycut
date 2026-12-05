import { Clock, FolderOpen, Plus, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RecentProject } from "../engine/types";
import { pickFolder } from "../lib/platform";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { NewProjectDialog } from "./NewProjectDialog";

export function StartScreen({ onOpened }: { onOpened: () => void }) {
  const { t, i18n } = useTranslation();
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    requireClient()
      .recentProjects()
      .then(setRecent)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  useEffect(load, [load]);

  const open = async (path: string) => {
    setError(null);
    try {
      await useProject.getState().save(); // keep pending edits of the current project
      await useProject.getState().openProject(path);
      onOpened();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const openDialog = async () => {
    const folder = (await pickFolder(t("start.open"))) ?? window.prompt(t("start.openPathPrompt"));
    if (folder) await open(folder);
  };

  const forget = async (path: string) => {
    await requireClient().forgetRecent(path);
    load();
  };

  return (
    <div className="start">
      <div className="start-inner">
        <div className="hero">
          <h1>StoryCut</h1>
          <p className="muted">{t("app.tagline")}</p>
        </div>
        <div className="row">
          <button className="btn primary large" onClick={() => setCreating(true)}>
            <Plus size={16} />
            {t("start.new")}
          </button>
          <button className="btn large" onClick={() => void openDialog()}>
            <FolderOpen size={16} />
            {t("start.open")}
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
        <section className="recent">
          <h3>{t("start.recent")}</h3>
          {recent.length === 0 && <div className="empty-state">{t("start.empty")}</div>}
          {recent.map((item) => (
            <div
              key={item.path}
              className={`recent-item ${item.exists ? "" : "missing"}`}
              onClick={() => item.exists && void open(item.path)}
            >
              <Clock size={16} className="faint" />
              <div className="grow">
                <div>{item.title}</div>
                <div className="path">
                  {item.exists ? item.path : `${item.path} — ${t("start.missing")}`}
                </div>
              </div>
              <span className="faint">
                {new Date(item.opened_at * 1000).toLocaleDateString(i18n.language)}
              </span>
              <button
                className="btn ghost icon"
                title={t("start.forget")}
                onClick={(e) => {
                  e.stopPropagation();
                  void forget(item.path);
                }}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </section>
      </div>
      {creating && (
        <NewProjectDialog onClose={() => setCreating(false)} onCreated={onOpened} />
      )}
    </div>
  );
}
