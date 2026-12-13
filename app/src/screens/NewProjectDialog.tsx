import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../components/Modal";
import { PresetSummary } from "../components/SeriesPresetDialog";
import { LANGUAGES, type Language, type VideoFormat } from "../engine/types";
import { isTauri, joinPath, pickFolder, safeFolderName } from "../lib/platform";
import { parsePreset, type SeriesPreset } from "../lib/seriesPreset";
import { requireClient, useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const PARENT_KEY = "storycut.projectsFolder";

export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState<Language>("ru");
  // A long video (16:9) or a Short (9:16), chosen once (ADR 0087).
  const [format, setFormat] = useState<VideoFormat>("long");
  const [parent, setParent] = useState(() => localStorage.getItem(PARENT_KEY) ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The web version keeps projects in browser storage: there is no folder to choose.
  const needsFolder = useEngine((s) => s.client?.capabilities.projectFolders ?? true);
  // Series presets (ADR 0059): the next video of a series starts from one.
  const [presets, setPresets] = useState<SeriesPreset[]>([]);
  const [presetId, setPresetId] = useState("");
  const preset = presets.find((p) => p.id === presetId) ?? null;

  useEffect(() => {
    const client = requireClient();
    if (!client.seriesPresets) return;
    let alive = true;
    client
      .seriesPresets()
      .then((list) => alive && setPresets(list.map(parsePreset).filter((p): p is SeriesPreset => !!p)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const choosePreset = (id: string) => {
    setPresetId(id);
    const chosen = presets.find((p) => p.id === id);
    if (chosen) setLanguage(chosen.language);
  };

  const deletePreset = async () => {
    if (!preset || !window.confirm(t("series.deleteConfirm", { name: preset.name }))) return;
    try {
      await requireClient().deleteSeriesPreset?.(preset.id);
      setPresets((list) => list.filter((p) => p.id !== preset.id));
      setPresetId("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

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
      await useProject.getState().createProject(target, title.trim(), language, preset, format);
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
        <div className="field">
          <span>{t("newProject.format")}</span>
          <div className="row">
            {(["long", "short"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`btn grow${format === f ? " primary" : ""}`}
                aria-pressed={format === f}
                onClick={() => setFormat(f)}
              >
                {t(`newProject.formats.${f}`)}
              </button>
            ))}
          </div>
          <p className="faint">{t(`newProject.formatNote.${format}`)}</p>
        </div>
        {presets.length > 0 && (
          <div className="field">
            <span>{t("series.label")}</span>
            <div className="row">
              <select
                className="select grow"
                value={presetId}
                onChange={(e) => choosePreset(e.target.value)}
              >
                <option value="">{t("series.none")}</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {preset && (
                <button type="button" className="btn" onClick={() => void deletePreset()}>
                  {t("series.delete")}
                </button>
              )}
            </div>
            {preset && (
              <>
                <p className="faint">{t("series.from", { title: preset.source_title })}</p>
                <PresetSummary preset={preset} />
              </>
            )}
          </div>
        )}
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
