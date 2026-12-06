import { Pencil, Pin, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Snapshot } from "../engine/types";
import { formatDuration } from "../lib/time";
import { diffProjects, type ProjectDiff } from "../lib/versions";
import { requireClient } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { Modal } from "./Modal";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The version history of the open project (ADR 0017). */
export function HistoryDialog({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const directory = useProject((s) => s.directory);
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [showAuto, setShowAuto] = useState(true);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!directory) return;
    try {
      setSnapshots(await requireClient().snapshots(directory));
    } catch (e) {
      setError(message(e));
    }
  }, [directory]);

  useEffect(() => void reload(), [reload]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const saveNow = () =>
    act(async () => {
      await useProject.getState().save({ kind: "manual", label: label.trim() });
      const { saveState, saveError } = useProject.getState();
      if (saveState === "error") throw new Error(saveError ?? "save failed");
      setLabel("");
    });

  const restore = (name: string) => {
    if (!directory || !window.confirm(t("versions.confirm"))) return;
    void act(async () => {
      // Save pending edits first so nothing is lost; the restore snapshots the saved state.
      await useProject.getState().save();
      const result = await requireClient().restoreSnapshot(directory, name);
      useProject.getState().setLoaded(result.directory, result.project);
      onClose();
    });
  };

  const rename = (snapshot: Snapshot) => {
    const next = window.prompt(t("versions.rename"), snapshot.label);
    if (next === null || !directory) return;
    void act(() => requireClient().labelSnapshot(directory, snapshot.name, next));
  };

  const remove = (name: string) => {
    if (!directory || !window.confirm(t("versions.deleteConfirm"))) return;
    void act(() => requireClient().deleteSnapshot(directory, name));
  };

  const visible = (snapshots ?? []).filter((s) => showAuto || s.kept);
  const day = (s: Snapshot) => new Date(s.saved_at * 1000).toLocaleDateString(i18n.language, { dateStyle: "long" });

  return (
    <Modal title={t("versions.title")} onClose={onClose} wide>
      <p className="faint small">{t("versions.hint")}</p>
      <div className="row versions-new">
        <input
          className="input grow"
          value={label}
          maxLength={120}
          placeholder={t("versions.labelPlaceholder")}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void saveNow()}
        />
        <button className="btn primary" disabled={busy} onClick={() => void saveNow()}>
          {t("versions.saveNow")}
        </button>
        <label className="row small faint">
          <input type="checkbox" checked={showAuto} onChange={(e) => setShowAuto(e.target.checked)} />
          {t("versions.showAuto")}
        </label>
      </div>
      {error && <p className="error-text">{error}</p>}
      {snapshots === null && !error && <p className="muted">{t("common.loading")}</p>}
      {snapshots !== null && visible.length === 0 && <p className="muted">{t("versions.empty")}</p>}
      <div className="history-list">
        {visible.map((s, i) => (
          <div key={s.name}>
            {(i === 0 || day(visible[i - 1]!) !== day(s)) && <div className="history-day faint small">{day(s)}</div>}
            <SnapshotRow
              snapshot={s}
              busy={busy}
              directory={directory!}
              onRestore={() => restore(s.name)}
              onRename={() => rename(s)}
              onDelete={() => remove(s.name)}
            />
          </div>
        ))}
      </div>
    </Modal>
  );
}

function SnapshotRow({
  snapshot: s,
  busy,
  directory,
  onRestore,
  onRename,
  onDelete,
}: {
  snapshot: Snapshot;
  busy: boolean;
  directory: string;
  onRestore: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [diff, setDiff] = useState<ProjectDiff | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const compare = async () => {
    if (open) return setOpen(false);
    setOpen(true);
    setError(null);
    try {
      const old = await requireClient().snapshotProject(directory, s.name);
      const current = useProject.getState().project;
      setDiff(current ? diffProjects(old, current) : null);
    } catch (e) {
      setError(message(e));
    }
  };

  const title = s.label || (s.kind === "ai" && s.reason ? t(`versions.reason.${s.reason}`, s.reason) : "");
  const sum = s.summary;
  const facts = [
    t("versions.summary.chapters", { count: sum.chapters }),
    t("versions.summary.words", { count: sum.words }),
    t("versions.summary.scenes", { count: sum.scenes }),
    t("versions.summary.clips", { count: sum.clips }),
    ...(sum.duration_us > 0 ? [formatDuration(sum.duration_us)] : []),
  ];

  return (
    <div className="history-item">
      <div className="row">
        <span className="history-time">
          {new Date(s.saved_at * 1000).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })}
        </span>
        <span className={`history-kind ${s.kind}`}>{t(`versions.kind.${s.kind}`)}</span>
        {s.kept && (
          <span className="faint" title={t("versions.kept")}>
            <Pin size={12} />
          </span>
        )}
        <span className="grow history-title">{title}</span>
        <span className="faint small">{Math.ceil(s.size / 1024)} KB</span>
        <button className="btn small" onClick={() => void compare()}>
          {open ? t("versions.hideCompare") : t("versions.compare")}
        </button>
        <button className="btn small" disabled={busy} onClick={onRestore}>
          {t("versions.restore")}
        </button>
        <button className="btn ghost icon" disabled={busy} title={t("versions.rename")} onClick={onRename}>
          <Pencil size={14} />
        </button>
        <button className="btn ghost icon" disabled={busy} title={t("versions.delete")} onClick={onDelete}>
          <Trash2 size={14} />
        </button>
      </div>
      <div className="faint small history-facts">
        {sum.title} · {facts.join(" · ")}
      </div>
      {open && (
        <div className="history-diff small">
          {error && <p className="error-text">{error}</p>}
          {!error && !diff && <p className="muted">{t("common.loading")}</p>}
          {diff && <DiffList diff={diff} />}
        </div>
      )}
    </div>
  );
}

function DiffList({ diff }: { diff: ProjectDiff }) {
  const { t } = useTranslation();
  if (diff.identical) return <p className="muted">{t("versions.diff.identical")}</p>;
  const lines: string[] = [];
  if (diff.title) lines.push(t("versions.diff.title", diff.title));
  if (diff.words) lines.push(t("versions.diff.words", { delta: diff.words > 0 ? `+${diff.words}` : `−${-diff.words}` }));
  for (const c of diff.chapters) {
    if (c.status === "added") lines.push(t("versions.diff.chapterAdded", { title: c.title }));
    else if (c.status === "removed") lines.push(t("versions.diff.chapterRemoved", { title: c.title }));
    else if (c.paragraphs) lines.push(t("versions.diff.chapterChanged", { title: c.title, count: c.paragraphs }));
    else lines.push(t("versions.diff.chapterRenamed", { title: c.title }));
  }
  for (const what of ["scenes", "clips", "assets"] as const) {
    const c = diff[what];
    if (c.added || c.removed || c.changed) lines.push(t("versions.diff.changes", { what: t(`versions.diff.${what}`), ...c }));
  }
  if (diff.other.length) {
    lines.push(t("versions.diff.other", { parts: diff.other.map((p) => t(`versions.part.${p}`)).join(", ") }));
  }
  return (
    <>
      <p className="muted">{t("versions.diff.heading")}</p>
      <ul>
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </>
  );
}
