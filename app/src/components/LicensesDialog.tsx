import { AlertCircle, AlertTriangle, Copy, Download, ExternalLink, Info, Music, Pencil, Replace, Save, ShieldCheck, Volume2 } from "lucide-react";
import { memo, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset } from "../engine/types";
import {
  LICENSE_CHOICES,
  LICENSE_CLASSES,
  licenseReport,
  licenseUrl,
  projectLicenses,
  withOrigin,
  worstOf,
  type IssueSeverity,
  type LicenseEntry,
} from "../lib/licenses";
import { isTauri, openUrl, revealPath } from "../lib/platform";
import { formatDuration } from "../lib/time";
import { packageFolder, type CreditKind } from "../lib/youtube";
import { useEditor } from "../state/editor";
import { requireClient, useEngine } from "../state/engineStore";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { AssetThumb } from "./AssetThumb";
import { Modal } from "./Modal";

const SEVERITY_ICON: Record<IssueSeverity, ReactNode> = {
  error: <AlertCircle size={13} />,
  warning: <AlertTriangle size={13} />,
  info: <Info size={13} />,
};

const USES: CreditKind[] = ["pictures", "music", "sounds"];
/** Cards shown at first in each group, and how many more a click shows: an hour has ~1000. */
const PAGE = 50;
const MORE = 200;

/**
 * "Project licenses" (ADR 0068): every asset the video uses and what its license asks for.
 * `canReplace`: the screen has the "Replace" dialog (the editor, not the wizard).
 */
export function LicensesDialog({ canReplace = true }: { canReplace?: boolean }) {
  const { t } = useTranslation();
  const open = useEditor((s) => s.licensesOpen);
  if (!open) return null;
  return (
    <Modal title={t("licenses.title")} onClose={() => useEditor.getState().setLicensesOpen(false)} wide>
      <LicensesPanel canReplace={canReplace} />
    </Modal>
  );
}

function LicensesPanel({ canReplace }: { canReplace: boolean }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const summary = useMemo(() => projectLicenses(project), [project]);
  const canSave = useEngine((s) => !!s.client?.putPublishFile);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [limits, setLimits] = useState<Partial<Record<CreditKind, number>>>({});
  // Clips whose picture may be replaced (library.ts `replaceable`), found once for all cards.
  const replaceableClips = useMemo(() => {
    const ids = new Set<string>();
    for (const track of project.timeline.tracks) {
      if (track.locked || !(track.kind === "main_video" || track.kind === "overlay_video")) continue;
      for (const clip of track.clips) if (clip.asset_id) ids.add(clip.id);
    }
    return ids;
  }, [project.timeline]);
  const [message, setMessage] = useState<{ text: string; error?: boolean; path?: string } | null>(null);

  const report = () => licenseReport(project, summary, (key, vars) => t(key, vars ?? {}));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report());
      setMessage({ text: t("licenses.copied") });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), error: true });
    }
  };
  const save = async () => {
    const { directory } = useProject.getState();
    const client = requireClient();
    const text = report();
    if (!canSave || !directory || !client.putPublishFile) {
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "licenses.txt";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return;
    }
    try {
      const folder = packageFolder(project);
      const saved = await client.putPublishFile(directory, folder, "licenses.txt", new Blob([text], { type: "text/plain" }));
      setMessage({ text: t("licenses.saved", { path: `renders/${folder}/licenses.txt` }), path: saved.absolute_path });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), error: true });
    }
  };

  const shown = onlyProblems ? summary.entries.filter((e) => e.issues.some((i) => i.severity !== "info")) : summary.entries;

  return (
    <div className="licenses">
      <p className="small muted">{t("licenses.intro")}</p>
      <div className="licenses-chips">
        {LICENSE_CLASSES.filter((c) => summary.counts[c] > 0).map((c) => (
          <span key={c} className={`license-chip license-${c}`} title={t(`licenses.classHint.${c}`)}>
            {t(`licenses.class.${c}`)} · {summary.counts[c]}
          </span>
        ))}
      </div>
      <div className="row">
        <span className="small grow">
          {summary.errors + summary.warnings === 0 ? (
            <span className="ok-text">
              <ShieldCheck size={13} /> {t("licenses.allClear", { count: summary.entries.length })}
            </span>
          ) : (
            <>
              {summary.errors > 0 && <span className="error-text">{t("licenses.errors", { count: summary.errors })} </span>}
              {summary.warnings > 0 && <span className="warning-text">{t("licenses.warnings", { count: summary.warnings })}</span>}
            </>
          )}
          {summary.unused > 0 && <span className="faint"> · {t("licenses.unused", { count: summary.unused })}</span>}
        </span>
        <label className="row small">
          <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
          {t("licenses.onlyProblems")}
        </label>
        <button className="btn ghost small" disabled={!summary.entries.length} onClick={() => void copy()}>
          <Copy size={13} />
          {t("licenses.copy")}
        </button>
        <button className="btn small" disabled={!summary.entries.length} onClick={() => void save()}>
          {canSave ? <Save size={13} /> : <Download size={13} />}
          {canSave ? t("licenses.save") : "licenses.txt"}
        </button>
      </div>
      {message && (
        <div className="row small">
          <span className={message.error ? "error-text grow" : "faint grow"}>{message.text}</span>
          {message.path && isTauri() && (
            <button className="btn ghost small" onClick={() => void revealPath(message.path!)}>
              {t("export.showInFolder")}
            </button>
          )}
        </div>
      )}
      <div className="licenses-list">
        {!summary.entries.length && <div className="panel-empty">{t("licenses.empty")}</div>}
        {summary.entries.length > 0 && !shown.length && <div className="panel-empty">{t("licenses.noProblems")}</div>}
        {USES.map((use) => {
          const group = shown.filter((e) => e.use === use);
          if (!group.length) return null;
          const limit = limits[use] ?? PAGE;
          return (
            <section key={use} className="licenses-group">
              <h4>
                {t(`licenses.use.${use}`)} <span className="faint">· {group.length}</span>
              </h4>
              {group.slice(0, limit).map((entry) => (
                <LicenseCard
                  key={entry.asset_id}
                  entry={entry}
                  canReplace={canReplace && !!entry.first_clip_id && replaceableClips.has(entry.first_clip_id)}
                />
              ))}
              {group.length > limit && (
                <button className="btn ghost small" onClick={() => setLimits((l) => ({ ...l, [use]: limit + MORE }))}>
                  {t("licenses.more", { count: Math.min(MORE, group.length - limit), left: group.length - limit })}
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** Entries are made again on every change of the project: a card renders when its own did. */
const sameCard = (a: { entry: LicenseEntry; canReplace: boolean }, b: { entry: LicenseEntry; canReplace: boolean }): boolean =>
  a.canReplace === b.canReplace && (a.entry === b.entry || JSON.stringify(a.entry) === JSON.stringify(b.entry));

const LicenseCard = memo(function LicenseCard({ entry, canReplace }: { entry: LicenseEntry; canReplace: boolean }) {
  const { t } = useTranslation();
  const asset = useProject((s) => s.project?.assets[entry.asset_id]) as MediaAsset;
  const [editing, setEditing] = useState(false);
  const worst = worstOf(entry);
  const url = licenseUrl(entry.license);
  const close = () => useEditor.getState().setLicensesOpen(false);

  const show = () => {
    if (entry.first_us === null || !entry.first_clip_id) return;
    usePlayhead.getState().setPlaying(false);
    usePlayhead.getState().seek(entry.first_us);
    useEditor.getState().select([entry.first_clip_id]);
    close();
  };
  const replace = () => {
    if (!entry.first_clip_id) return;
    useEditor.getState().select([entry.first_clip_id]);
    useEditor.getState().setReplacing(entry.first_clip_id);
    close();
  };
  const made = [entry.origin.provider, entry.origin.model].filter(Boolean).join(" / ");

  return (
    <div className={`license-card ${worst ? `license-card-${worst}` : ""}`}>
      <div className="license-thumb">
        {entry.kind === "audio" ? entry.use === "music" ? <Music size={20} /> : <Volume2 size={20} /> : <AssetThumb asset={asset} />}
      </div>
      <div className="license-body">
        <div className="row">
          <strong className="grow license-name" title={entry.name}>
            {entry.name}
          </strong>
          <span className={`license-chip license-${entry.cls}`} title={t(`licenses.classHint.${entry.cls}`)}>
            {entry.license || t(`licenses.class.${entry.cls}`)}
          </span>
          {url && (
            <button className="btn ghost icon small" title={t("licenses.licensePage")} onClick={() => void openUrl(url)}>
              <ExternalLink size={13} />
            </button>
          )}
        </div>
        <div className="faint small">
          {[
            entry.origin.author && t("licenses.author", { author: entry.origin.author }),
            entry.origin.type === "generated" || entry.origin.type === "manual_ai" ? made && t("licenses.made", { by: made }) : entry.origin.provider,
            entry.first_us !== null ? t("licenses.uses", { count: entry.uses, at: formatDuration(entry.first_us) }) : null,
            entry.languages.length ? t("licenses.languages", { languages: entry.languages.join(", ").toUpperCase() }) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {entry.credit && <div className="small muted license-credit">{t("licenses.credit", { line: entry.credit })}</div>}
        {entry.issues.map((issue) => (
          <div key={issue.kind} className={`small license-issue license-issue-${issue.severity}`}>
            {SEVERITY_ICON[issue.severity]}
            <span>{t(`licenses.issue.${issue.kind}`)}</span>
          </div>
        ))}
        <div className="row">
          <button className="btn ghost small" disabled={entry.first_us === null} onClick={show}>
            {t("licenses.show")}
          </button>
          {canReplace && (
            <button className="btn ghost small" onClick={replace}>
              <Replace size={13} />
              {t("licenses.replace")}
            </button>
          )}
          {entry.origin.url && (
            <button className="btn ghost small" onClick={() => void openUrl(entry.origin.url!)}>
              <ExternalLink size={13} />
              {t("licenses.source")}
            </button>
          )}
          <button className="btn ghost small" onClick={() => setEditing((v) => !v)}>
            <Pencil size={13} />
            {t("licenses.edit")}
          </button>
        </div>
        {editing && <OriginForm entry={entry} onDone={() => setEditing(false)} />}
      </div>
    </div>
  );
}, sameCard);

/** Fixes the origin of an asset: what the archive left out, or the license of the author's own file. */
function OriginForm({ entry, onDone }: { entry: LicenseEntry; onDone: () => void }) {
  const { t } = useTranslation();
  const [license, setLicense] = useState(entry.origin.license ?? "");
  const [author, setAuthor] = useState(entry.origin.author ?? "");
  const [url, setUrl] = useState(entry.origin.url ?? "");
  const [attribution, setAttribution] = useState(entry.origin.attribution ?? "");
  const listId = `licenses-${entry.asset_id}`;
  const apply = () => {
    useProject.getState().update((p) => withOrigin(p, entry.asset_id, { license, author, url, attribution }));
    onDone();
  };
  return (
    <div className="license-form">
      <label className="small">
        {t("licenses.field.license")}
        <input className="input small" list={listId} value={license} onChange={(e) => setLicense(e.target.value)} />
        <datalist id={listId}>
          {LICENSE_CHOICES.map((choice) => (
            <option key={choice} value={choice} />
          ))}
        </datalist>
      </label>
      <label className="small">
        {t("licenses.field.author")}
        <input className="input small" value={author} onChange={(e) => setAuthor(e.target.value)} />
      </label>
      <label className="small">
        {t("licenses.field.url")}
        <input className="input small" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      <label className="small">
        {t("licenses.field.attribution")}
        <input className="input small" value={attribution} placeholder={t("licenses.field.attributionHint")} onChange={(e) => setAttribution(e.target.value)} />
      </label>
      <p className="faint small">{t("licenses.field.ownHint")}</p>
      <div className="row">
        <button className="btn small primary" onClick={apply}>
          {t("licenses.field.apply")}
        </button>
        <button className="btn ghost small" onClick={onDone}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
