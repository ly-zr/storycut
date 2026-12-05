import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../components/Modal";
import { LANGUAGES, type Language } from "../engine/types";
import { isTauri, joinPath, pickFolder, safeFolderName } from "../lib/platform";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const PARENT_KEY = "storycut.projectsFolder";

export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState<Language>("ru");
  const [parent, setParent] = useState(() => localStorage.getItem(PARENT_KEY) ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The web version keeps projects in browser storage: there is no folder to choose.
  const needsFolder = useEngine((s) => s.client?.capabilities.projectFolders ?? true);

  const target = needsFolder && parent.trim() ? joinPath(parent.trim(), safeFolderName(title)) : "";

  const browse = async () => {
    const folder = await pickFolder(t("newProject.folder"));
    if (folder) setParent(folder);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    if (needsFolder && !parent.trim()) {
      setError(t("newProject.folderRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await useProject.getState().createProject(target, title.trim(), language);
      if (needsFolder) localStorage.setItem(PARENT_KEY, parent.trim());
      onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("newProject.title")} onClose={onClose}>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label className="field">
          <span>{t("newProject.name")}</span>
          <input
            className="input"
            autoFocus
            value={title}
            maxLength={300}
            placeholder={t("newProject.namePlaceholder")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field">
          <span>{t("newProject.language")}</span>
          <select
            className="select"
            value={language}
            onChange={(e) => setLanguage(e.target.value as Language)}
          >
            {LANGUAGES.map((code) => (
              <option key={code} value={code}>
                {t(`languages.${code}`)}
              </option>
            ))}
          </select>
        </label>
        {needsFolder && (
        <label className="field">
          <span>{t("newProject.folder")}</span>
          <div className="row">
            <input
              className="input grow"
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              placeholder={isTauri() ? "C:\\Users\\…\\Videos" : "/path/to/projects"}
            />
            {isTauri() && (
              <button type="button" className="btn" onClick={() => void browse()}>
                {t("newProject.browse")}
              </button>
            )}
          </div>
        </label>
        )}
        {!needsFolder && <p className="faint">{t("web.storedInBrowser")}</p>}
        {target && title.trim() && (
          <p className="faint">{t("newProject.willCreate", { path: target })}</p>
        )}
        {error && <p className="error-text">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !title.trim()}>
            {t("newProject.create")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
