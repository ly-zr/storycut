import { Copy, Download, FolderOpen, Save, ShieldCheck, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { submitProjectJob, useJob } from "../lib/jobs";
import { problemCount, projectLicenses } from "../lib/licenses";
import { isTauri, revealPath } from "../lib/platform";
import {
  buildDescription,
  DESCRIPTION_LIMIT,
  fitTags,
  packageFiles,
  packageFolder,
  parseTags,
  TAGS_LIMIT,
  TITLE_LIMIT,
  TITLE_SHOWN,
  withYoutube,
  youtubeOf,
  youtubeParams,
  type YoutubeState,
} from "../lib/youtube";
import { themeOf } from "../motion/graphics";
import { thumbnailFileName, thumbnails } from "../lib/thumbnail";
import { thumbnailPng } from "../lib/thumbnailDraw";
import { coverFileName } from "../lib/cover";
import { bestCoverFrame, coverPng } from "../lib/coverDraw";
import { frameCandidates } from "../lib/thumbnail";
import { isShortProject } from "../lib/frame";
import { ShortCover } from "./ShortCover";
import { JobLine } from "../screens/wizard/JobLine";
import { useEditor } from "../state/editor";
import { requireClient, useEngine } from "../state/engineStore";
import { ThumbnailEditor } from "./ThumbnailEditor";
import { useProject } from "../state/projectStore";

/** The YouTube package: titles, description with chapters, sources and credits, tags (ADR 0065). */
export function YouTubePanel() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const canSave = useEngine((s) => !!s.client?.putPublishFile);
  const state = youtubeOf(project);
  const job = useJob(state.job_id);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [tagLine, setTagLine] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const params = youtubeParams(project);
  const running = !!state.job_id;
  const description = buildDescription(project);
  const licenseProblems = problemCount(projectLicenses(project));
  const tags = fitTags(state.tags ?? []);
  const titles = state.titles ?? [];
  const title = state.title ?? "";
  const generated = titles.length > 0 || !!state.description;

  const generate = async () => {
    if (!params) return;
    setError(null);
    try {
      const submitted = await submitProjectJob("publish.youtube", params);
      update((p) => withYoutube(p, (s) => ({ ...s, job_id: submitted.id, error: null })));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const set = (patch: Partial<YoutubeState>) =>
    update((p) => withYoutube(p, (s) => ({ ...s, ...patch })));

  /** Desktop: the files go to renders/youtube-<lang>/ in the project folder. */
  const save = async () => {
    const { directory } = useProject.getState();
    const client = requireClient();
    if (!directory || !client.putPublishFile) return;
    setSaving(true);
    setError(null);
    try {
      await useProject.getState().save();
      const folder = packageFolder(project);
      let absolute = "";
      for (const file of packageFiles(project)) {
        const saved = await client.putPublishFile(directory, folder, file.name, new Blob([file.text], { type: "text/plain" }));
        absolute = saved.absolute_path;
      }
      const theme = themeOf(project.timeline);
      if (isShortProject(project)) {
        // A Short gets one tall cover from its best frame instead of three 16:9 thumbnails (ADR 0089).
        const frame = await bestCoverFrame(client, directory, frameCandidates(project));
        await client.putPublishFile(directory, folder, coverFileName, await coverPng(client, directory, frame, state.title || project.title, theme));
      } else {
        for (const [i, thumb] of thumbnails(project).entries()) {
          const png = await thumbnailPng(client, directory, thumb, theme);
          await client.putPublishFile(directory, folder, thumbnailFileName(i), png);
        }
      }
      update((p) => withYoutube(p, (s) => ({ ...s, saved: { folder: `renders/${folder}`, absolute_path: absolute, at: Date.now() / 1000 } })));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  /** Web: each file goes to the browser's downloads. */
  const download = (name: string, text: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const copyButton = (key: string, text: string) => (
    <button className="btn ghost small" disabled={!text} onClick={() => void copy(key, text)}>
      <Copy size={13} />
      {copied === key ? t("youtube.copied") : t("youtube.copy")}
    </button>
  );

  return (
    <div className="youtube-panel">
      <div className="row">
        <button className="btn" disabled={running || !params} onClick={() => void generate()}>
          <Sparkles size={15} />
          {generated ? t("youtube.regenerate") : t("youtube.generate")}
        </button>
        {!params && <span className="faint small">{t("youtube.noScript")}</span>}
      </div>
      {running && (
        <div className="job-line">
          <span className="spinner small" />
          <div className="grow small">{job?.status === "queued" ? t("jobs.status.queued") : t("youtube.writing")}</div>
          {job && (
            <button className="btn ghost icon" title={t("jobs.cancel")} onClick={() => void requireClient().cancelJob(job.id)}>
              <X size={14} />
            </button>
          )}
        </div>
      )}
      <JobLine error={error ?? (running ? null : (state.error ?? null))} />

      <div className="youtube-field">
        <div className="row">
          <strong className="grow small">{t("youtube.title")}</strong>
          <span className={`small ${title.length > TITLE_LIMIT ? "error-text" : "faint"}`}>
            {title.length}/{TITLE_LIMIT}
          </span>
          {copyButton("title", title)}
        </div>
        <input
          className="input"
          value={title}
          maxLength={TITLE_LIMIT * 2}
          placeholder={project.title}
          onChange={(e) => set({ title: e.target.value })}
        />
        {title.length > TITLE_SHOWN && title.length <= TITLE_LIMIT && <span className="faint small">{t("youtube.titleLong")}</span>}
        {titles.length > 0 && (
          <div className="youtube-titles">
            {titles.map((option) => (
              <label key={option} className="row small">
                <input type="radio" name="youtube-title" checked={option === title} onChange={() => set({ title: option })} />
                {option}
              </label>
            ))}
          </div>
        )}
      </div>

      <div className="youtube-field">
        <strong className="small">{t("youtube.about")}</strong>
        <textarea
          className="input textarea small"
          rows={5}
          value={state.description ?? ""}
          placeholder={t("youtube.aboutHint")}
          onChange={(e) => set({ description: e.target.value })}
        />
      </div>

      <div className="youtube-field">
        <div className="row">
          <strong className="grow small">{t("youtube.description")}</strong>
          <span className={`small ${description.tooLong ? "error-text" : "faint"}`}>
            {description.text.length}/{DESCRIPTION_LIMIT}
          </span>
          {copyButton("description", description.text)}
        </div>
        <textarea className="input textarea small" rows={8} readOnly value={description.text} />
        <div className="faint small">
          {[
            description.chapters.problem
              ? t(`youtube.chapters.${description.chapters.problem}`)
              : t("youtube.chapters.count", { count: description.chapters.chapters.length }),
            t("youtube.sources", { count: description.sources }),
            t("youtube.credits", { count: description.credits }),
          ].join(" · ")}
        </div>
        {description.chapters.dropped > 0 && !description.chapters.problem && (
          <div className="faint small">{t("youtube.chapters.dropped", { count: description.chapters.dropped })}</div>
        )}
        {description.trimmedSources > 0 && <div className="faint small">{t("youtube.sourcesTrimmed", { count: description.trimmedSources })}</div>}
        {description.tooLong && <div className="error-text small">{t("youtube.tooLong")}</div>}
        <div className="row">
          {licenseProblems > 0 && <span className="small warning-text grow">{t("licenses.youtubeWarning", { count: licenseProblems })}</span>}
          <button className="btn ghost small" onClick={() => useEditor.getState().setLicensesOpen(true)}>
            <ShieldCheck size={13} />
            {t("licenses.title")}
          </button>
        </div>
      </div>

      <div className="youtube-field">
        <div className="row">
          <strong className="grow small">{t("youtube.tags")}</strong>
          <span className="faint small">
            {tags.used}/{TAGS_LIMIT}
          </span>
          {copyButton("tags", tags.kept.join(", "))}
        </div>
        <input
          className="input small"
          value={tagLine ?? (state.tags ?? []).join(", ")}
          placeholder={t("youtube.tagsHint")}
          onChange={(e) => setTagLine(e.target.value)}
          onBlur={() => {
            if (tagLine !== null) set({ tags: parseTags(tagLine) });
            setTagLine(null);
          }}
        />
        {tags.dropped.length > 0 && <div className="faint small">{t("youtube.tagsDropped", { tags: tags.dropped.join(", ") })}</div>}
      </div>

      {isShortProject(project) ? (
        <ShortCover title={state.title || project.title} folder={packageFolder(project)} fileName={coverFileName} />
      ) : (
        <ThumbnailEditor canSave={canSave} />
      )}

      <div className="row">
        {canSave ? (
          <>
            <button className="btn" disabled={saving || running} onClick={() => void save()}>
              <Save size={14} />
              {t("youtube.save")}
            </button>
            {state.saved && <span className="faint small grow">{t("youtube.saved", { folder: state.saved.folder })}</span>}
            {state.saved && isTauri() && (
              <button className="btn small" onClick={() => void revealPath(state.saved!.absolute_path)}>
                <FolderOpen size={14} />
                {t("export.showInFolder")}
              </button>
            )}
          </>
        ) : (
          packageFiles(project).map((file) => (
            <button key={file.name} className="btn small" onClick={() => download(file.name, file.text)}>
              <Download size={13} />
              {file.name}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
