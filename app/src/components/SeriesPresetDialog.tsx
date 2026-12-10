import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { presetFromProject, presetSummary, seriesOf, type SeriesPreset } from "../lib/seriesPreset";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { Modal } from "./Modal";

/** Lines describing what a preset carries, translated. */
export function PresetSummary({ preset }: { preset: SeriesPreset }) {
  const { t } = useTranslation();
  const s = presetSummary(preset);
  const lines = [
    t("series.summary.genre", { genre: t(`narration.options.genre.${s.genre}`, { defaultValue: s.genre }) }),
    s.voice ? t("series.summary.voice", { voice: s.voice, count: s.roles }) : null,
    s.theme ? t("series.summary.theme", { theme: t(`motion.themes.${s.theme}`, { defaultValue: s.theme }) }) : null,
    s.style ? t("series.summary.style", { style: s.style }) : null,
    s.characters ? t("series.summary.characters", { count: s.characters }) : null,
    s.filters ? t(s.lut ? "series.summary.lookLut" : "series.summary.look", { count: s.filters }) : null,
    t(s.transitions ? "series.summary.transitions" : "series.summary.genreTransitions"),
    s.subtitles ? t("series.summary.subtitles") : null,
    s.music ? t("series.summary.music") : null,
    s.words ? t("series.summary.words", { count: s.words }) : null,
    s.intro || s.outro ? t(`series.summary.${s.intro && s.outro ? "bookends" : s.intro ? "intro" : "outro"}`) : null,
  ].filter((line): line is string => !!line);
  return (
    <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** "Save as series preset": the settings of this video for the next ones of the series. */
export function SeriesPresetDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const series = project ? seriesOf(project) : null;
  const [name, setName] = useState(series?.name || project?.title || "");
  const [replace, setReplace] = useState(!!series);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const preview = useMemo(
    () => (project ? presetFromProject(project, name || project.title, "preview") : null),
    [project, name],
  );

  if (!project || !preview) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const store = useProject.getState();
      await store.save();
      const { directory, project: current } = useProject.getState();
      const client = requireClient();
      if (!directory || !current || !client.saveSeriesPreset) return;
      const preset = presetFromProject(current, name, replace && series ? series.id : undefined);
      await client.saveSeriesPreset(directory, preset as unknown as Record<string, unknown>);
      // The project now belongs to the series: saving again updates the same preset.
      store.update((p) => ({
        ...p,
        brief: {
          ...p.brief,
          series: { id: preset.id, name: preset.name, transitions: series?.transitions ?? null, look: series?.look ?? [] },
        },
      }));
      setSaved(preset.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("series.saveTitle")} onClose={onClose}>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p className="small muted">{t("series.saveHint")}</p>
        <label className="field">
          <span>{t("series.name")}</span>
          <input
            className="input"
            autoFocus
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {series && (
          <label className="row small">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            {t("series.replace", { name: series.name })}
          </label>
        )}
        <div>
          <p className="small" style={{ marginBottom: 6 }}>
            {t("series.carries")}
          </p>
          <PresetSummary preset={preview} />
        </div>
        {error && <p className="error-text">{error}</p>}
        {saved && <p className="small">{t("series.saved", { name: saved })}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t(saved ? "common.close" : "common.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {t("series.save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
