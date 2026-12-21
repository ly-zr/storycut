import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import {
  generateSubtitles,
  PRESET_NAMES,
  presetStyle,
  setSubtitleStyle,
  setSubtitleText,
  STYLE_LIMITS,
  styleOf,
  SUBTITLE_FONTS,
  subtitleProblem,
  subtitleTrack,
  withTranscripts,
  type SubtitleProblem,
  type SubtitleReport,
  type Transcript,
  type SubtitleStyle,
} from "../lib/subtitles";
import { subtitleParams } from "../lib/subtitleText";
import { useEditor } from "../state/editor";
import type { Job } from "../engine/types";
import { submitProjectJob } from "../lib/jobs";
import { requireClient, useEngine } from "../state/engineStore";
import { snapshotBefore, useProject } from "../state/projectStore";
import { Modal } from "./Modal";

type Slider = "size" | "outline" | "box_opacity" | "margin";
const STEP: Record<Slider, number> = { size: 0.001, outline: 0.01, box_opacity: 0.05, margin: 0.005 };
/** Shown as percent. */
const percent = (v: number) => `${Math.round(v * 1000) / 10}%`;

/**
 * Style of the subtitles track (docs/timeline.md#субтитры): a preset and its fields. The
 * whole track shares one style; changes are applied with a button, as one undo step.
 */
export function SubtitleStylePanel() {
  const { t } = useTranslation();
  const track = useProject((s) => (s.project ? subtitleTrack(s.project.timeline) : undefined));
  const { edit } = useProject.getState();
  // Edits stay a draft until "Apply": one undo step, nothing re-rendered on every tweak.
  const [draft, setDraft] = useState<Partial<SubtitleStyle>>({});
  if (!track) return null;
  const saved = styleOf(track);
  const style: SubtitleStyle = { ...saved, ...draft };
  const locked = track.locked;
  const dirty = (Object.keys(draft) as (keyof SubtitleStyle)[]).some((k) => draft[k] !== saved[k]);

  const set = (patch: Partial<SubtitleStyle>) => setDraft((d) => ({ ...d, preset: "custom", ...patch }));
  const apply = () => {
    const patch = draft;
    edit("history.subtitleStyle", (tl) => setSubtitleStyle(tl, patch));
    setDraft({});
  };

  const color = (key: "color" | "outline_color" | "box_color" | "highlight_color") => (
    <input type="color" className="subtitle-color" value={style[key]} disabled={locked} onChange={(e) => set({ [key]: e.target.value })} />
  );

  const slider = (key: Slider) => {
    const [min, max] = STYLE_LIMITS[key];
    return (
      <label key={key} className="filter-slider">
        <span className="filter-slider-head">
          <span className="faint small">{t(`subtitles.style.${key}`)}</span>
          <span className="small mono">{percent(style[key])}</span>
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={STEP[key]}
          value={style[key]}
          disabled={locked}
          onChange={(e) => set({ [key]: Number(e.target.value) })}
        />
      </label>
    );
  };

  return (
    <div className="filter-panel">
      <div className="small filter-panel-title">{t("subtitles.style.title")}</div>
      {locked && <p className="faint small">{t("inspector.locked")}</p>}
      <label className="inspector-field">
        <span className="faint small">{t("subtitles.style.preset")}</span>
        <select
          className="select small"
          value={style.preset}
          disabled={locked}
          onChange={(e) => {
            const name = e.target.value;
            if (name !== "custom") setDraft(presetStyle(name));
          }}
        >
          {PRESET_NAMES.map((name) => (
            <option key={name} value={name}>
              {t(`subtitles.presets.${name}`)}
            </option>
          ))}
          {style.preset === "custom" && <option value="custom">{t("subtitles.presets.custom")}</option>}
        </select>
      </label>
      <label className="inspector-field">
        <span className="faint small">{t("subtitles.style.font")}</span>
        <select className="select small" value={style.font} disabled={locked} onChange={(e) => set({ font: e.target.value as SubtitleStyle["font"] })}>
          {SUBTITLE_FONTS.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>
      <label className="inspector-field">
        <span className="faint small">{t("subtitles.style.position")}</span>
        <select className="select small" value={style.position} disabled={locked} onChange={(e) => set({ position: e.target.value as SubtitleStyle["position"] })}>
          {(["bottom", "middle", "top"] as const).map((p) => (
            <option key={p} value={p}>
              {t(`subtitles.positions.${p}`)}
            </option>
          ))}
        </select>
      </label>
      {slider("size")}
      {slider("margin")}
      <div className="subtitle-colors">
        <label className="row small">
          {color("color")}
          {t("subtitles.style.color")}
        </label>
        <label className="row small">
          {color("outline_color")}
          {t("subtitles.style.outlineColor")}
        </label>
      </div>
      {slider("outline")}
      <label className="row small">
        <input type="checkbox" checked={style.box} disabled={locked} onChange={(e) => set({ box: e.target.checked })} />
        {t("subtitles.style.box")}
        {style.box && color("box_color")}
      </label>
      {style.box && slider("box_opacity")}
      <label className="row small">
        <input type="checkbox" checked={style.highlight} disabled={locked} onChange={(e) => set({ highlight: e.target.checked })} />
        {t("subtitles.style.highlight")}
        {style.highlight && color("highlight_color")}
      </label>
      <label className="row small">
        <input type="checkbox" checked={style.uppercase} disabled={locked} onChange={(e) => set({ uppercase: e.target.checked })} />
        {t("subtitles.style.uppercase")}
      </label>
      <div className="row">
        <button className="btn primary small" disabled={locked || !dirty} onClick={apply}>
          {t("subtitles.style.apply")}
        </button>
        <button className="btn small" disabled={!dirty} onClick={() => setDraft({})}>
          {t("subtitles.style.discard")}
        </button>
        {dirty && <span className="faint small">{t("subtitles.style.unsaved")}</span>}
      </div>
    </div>
  );
}

/** Resolves when the job ends (done, failed or cancelled). */
function finished(id: string): Promise<Job> {
  return new Promise((resolve) => {
    const check = (job: Job | undefined) => {
      if (job && (job.status === "done" || job.status === "failed" || job.status === "cancelled")) {
        unsubscribe();
        resolve(job);
        return true;
      }
      return false;
    };
    const unsubscribe = useEngine.subscribe((state) => void check(state.jobs[id]));
    check(useEngine.getState().jobs[id]);
  });
}

/** Recognizes the speech of voice clips without script words (ADR 0126). */
async function transcribe(items: { asset_id: string; path: string }[], onProgress: (message: string) => void): Promise<Record<string, Transcript>> {
  const { project, directory } = useProject.getState();
  if (!project || !directory) throw new Error("no project");
  const job = await submitProjectJob("voice.align", {
    directory,
    language: project.language,
    items: items.map((i, n) => ({ id: `t${n}`, path: i.path, text: "", asset_id: i.asset_id })),
  });
  const unsubscribe = useEngine.subscribe((state) => {
    const j = state.jobs[job.id];
    if (j?.status === "running") onProgress(`${Math.round(j.progress * 100)}% ${j.message}`);
  });
  const done = await finished(job.id).finally(unsubscribe);
  if (done.status !== "done" || !done.result) throw new Error(done.error || done.status);
  const result = (done.result.items as { id: string; words: Transcript["words"] }[] | undefined) ?? [];
  const out: Record<string, Transcript> = {};
  items.forEach((item, n) => {
    const words = result.find((r) => r.id === `t${n}`)?.words ?? [];
    const asset = project.assets?.[item.asset_id] as { duration_us?: number } | undefined;
    out[item.asset_id] = { text: words.map((w) => w.text).join(" "), words, duration_us: asset?.duration_us ?? words[words.length - 1]?.end_us ?? 0 };
  });
  return out;
}

/** "Subtitles" dialog: making the cues from the voice-over, and their style. */
export function SubtitlesDialog() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const track = subtitleTrack(project.timeline);
  const style = styleOf(track);
  const [maxChars, setMaxChars] = useState(style.max_chars);
  const [report, setReport] = useState<SubtitleReport | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const close = () => useEditor.getState().setSubtitlesOpen(false);
  const existing = track?.clips.length ?? 0;

  const make = async () => {
    if (existing && !window.confirm(t("subtitles.replaceConfirm", { count: existing }))) return;
    setFailed(null);
    setReport(null);
    const explain = (problem: SubtitleProblem, detail = "") =>
      t(`subtitles.problems.${problem.kind}`, { count: problem.kind === "transcribe" ? problem.items.length : 0, detail });
    let transcripts: Record<string, Transcript> = {};
    const problem = subtitleProblem(project);
    if (problem?.kind === "transcribe") {
      if (!requireClient().capabilities.wordTimings) return setFailed(t("subtitles.problems.noStt", { count: problem.items.length }));
      setBusy(t("subtitles.transcribing", { count: problem.items.length }));
      try {
        transcripts = await transcribe(problem.items, (m) => setBusy(`${t("subtitles.transcribing", { count: problem.items.length })} ${m}`));
      } catch (e) {
        setBusy(null);
        return setFailed(t("subtitles.problems.sttFailed", { detail: e instanceof Error ? e.message : String(e) }));
      }
      setBusy(null);
    } else if (problem) return setFailed(explain(problem));
    if (existing) await snapshotBefore("subtitles");
    const made: { report: SubtitleReport | null } = { report: null };
    const fresh = useProject.getState().project ?? project;
    const ok = edit("history.subtitles", (tl) => {
      const heard = Object.keys(transcripts).length ? withTranscripts(tl, transcripts) : tl;
      const styled = maxChars !== style.max_chars ? setSubtitleStyle(heard, { max_chars: maxChars, preset: style.preset }) : heard;
      const result = styled && generateSubtitles(fresh, styled);
      made.report = result?.report ?? null;
      return result?.timeline ?? null;
    });
    setReport(ok ? made.report : null);
    if (!ok) setFailed(explain(subtitleProblem(fresh, useProject.getState().project?.timeline) ?? { kind: "silent" }));
  };

  return (
    <Modal title={t("subtitles.title")} onClose={close}>
      <div className="subtitles-dialog">
        <p className="faint small">{t("subtitles.hint")}</p>
        <div className="row">
          <label className="inspector-field">
            <span className="faint small">{t("subtitles.maxChars")}</span>
            <input
              className="input small"
              type="number"
              min={STYLE_LIMITS.max_chars[0]}
              max={STYLE_LIMITS.max_chars[1]}
              value={maxChars}
              onChange={(e) => setMaxChars(Math.round(Number(e.target.value)) || style.max_chars)}
            />
          </label>
          <button className="btn primary" disabled={!track || track.locked || busy !== null} onClick={() => void make()}>
            {existing ? t("subtitles.remake") : t("subtitles.make")}
          </button>
        </div>
        {report && (
          <p className="small">
            {t("subtitles.made", { count: report.cues })}
            {report.estimated > 0 && ` ${t("subtitles.estimated", { count: report.estimated })}`}
          </p>
        )}
        {busy && <p className="small faint">{busy}</p>}
        {failed && <p className="small error-text">{failed}</p>}
        <SubtitleStylePanel />
      </div>
    </Modal>
  );
}

/** Text of one subtitle clip, in the inspector; applied when the field loses focus. */
export function SubtitleTextField({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const text = subtitleParams(clip).text;
  const [value, setValue] = useState(text);
  const [shown, setShown] = useState(text);
  if (shown !== text) {
    // Another clip, or undo: the field follows the project.
    setShown(text);
    setValue(text);
  }
  return (
    <label className="inspector-field">
      <span className="faint small">{t("subtitles.text")}</span>
      <textarea
        className="input subtitle-text"
        rows={3}
        value={value}
        disabled={locked}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          if (value.trim() && value !== text) edit("history.subtitleText", (tl) => setSubtitleText(tl, clip.id, value));
          else setValue(text);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setValue(text);
            (e.target as HTMLTextAreaElement).blur();
          }
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) (e.target as HTMLTextAreaElement).blur();
        }}
      />
      <span className="faint small">{t("subtitles.textHint")}</span>
    </label>
  );
}
