import { Clock, Download, FolderOpen, Plus, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RecentProject } from "../engine/types";
import { pickFolder } from "../lib/platform";
import { requireClient, useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { NewProjectDialog } from "./NewProjectDialog";

export function StartScreen({ onOpened }: { onOpened: () => void }) {
  const { t, i18n } = useTranslation();
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Web version: projects live in browser storage, are imported/exported as files.
  const web = useEngine((s) => s.client?.capabilities.projectFolders === false);

  const load = useCallback(() => {
    requireClient()
      .recentProjects()
      .then(setRecent)
      .catch((e: unknown) => setError(String(e)));
  }, []);
  useEffect(load, [load]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const open = (path: string) =>
    run(async () => {
      await useProject.getState().save(); // keep pending edits of the current project
      await useProject.getState().openProject(path);
      onOpened();
    });

  const openDialog = async () => {
    if (web) {
      fileInput.current?.click();
      return;
    }
    const folder = (await pickFolder(t("start.open"))) ?? window.prompt(t("start.openPathPrompt"));
    if (folder) await open(folder);
  };

  const importFile = (file: File) =>
    run(async () => {
      await useProject.getState().save();
      await useProject.getState().importProject(await file.text());
      onOpened();
    });

  const exportProject = (path: string) =>
    run(async () => {
      if (useProject.getState().directory === path) await useProject.getState().save();
      await requireClient().exportProject?.(path);
    });

  const forget = (item: RecentProject) =>
    run(async () => {
      if (web) {
        if (!window.confirm(t("web.deleteConfirm", { title: item.title }))) return;
        if (useProject.getState().directory === item.path) useProject.getState().close();
      }
      await requireClient().forgetRecent(item.path);
      load();
    });

  const remove = (item: RecentProject) =>
    run(async () => {
      if (!window.confirm(t("start.deleteConfirm", { title: item.title }))) return;
      if (useProject.getState().directory === item.path) useProject.getState().close();
      await requireClient().deleteProject(item.path);
      load();
    });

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
            {web ? <Upload size={16} /> : <FolderOpen size={16} />}
            {web ? t("web.import") : t("start.open")}
          </button>
          {web && (
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void importFile(file);
              }}
            />
          )}
        </div>
        {web && <p className="note">{t("web.storageNote")}</p>}
        {error && <p className="error-text">{error}</p>}
        <section className="recent">
          <h3>{web ? t("web.projects") : t("start.recent")}</h3>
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
                {!web && (
                  <div className="path">
                    {item.exists ? item.path : `${item.path} — ${t("start.missing")}`}
                  </div>
                )}
              </div>
              <span className="faint">
                {new Date(item.opened_at * 1000).toLocaleDateString(i18n.language)}
              </span>
              {web && item.exists && (
                <button
                  className="btn ghost icon"
                  title={t("web.export")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void exportProject(item.path);
                  }}
                >
                  <Download size={14} />
                </button>
              )}
              {!web && item.exists && (
                <button
                  className="btn ghost icon"
                  title={t("start.delete")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void remove(item);
                  }}
                >
                  <Trash2 size={14} />
                </button>
              )}
              <button
                className="btn ghost icon"
                title={web ? t("web.delete") : t("start.forget")}
                onClick={(e) => {
                  e.stopPropagation();
                  void forget(item);
                }}
              >
                {web ? <Trash2 size={14} /> : <X size={14} />}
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
