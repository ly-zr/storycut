import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, Timeline } from "../engine/types";
import {
  generateSubtitles,
  PRESET_NAMES,
  presetStyle,
  setSubtitleStyle,
  setSubtitleText,
  STYLE_LIMITS,
  styleOf,
  subtitleTrack,
  type SubtitleReport,
  type SubtitleStyle,
} from "../lib/subtitles";
import { subtitleParams } from "../lib/subtitleText";
import { useEditor } from "../state/editor";
import { snapshotBefore, useProject } from "../state/projectStore";
import { Modal } from "./Modal";

type Slider = "size" | "outline" | "box_opacity" | "margin";
const STEP: Record<Slider, number> = { size: 0.001, outline: 0.01, box_opacity: 0.05, margin: 0.005 };
/** Shown as percent. */
const percent = (v: number) => `${Math.round(v * 1000) / 10}%`;

/**
 * Style of the subtitles track (docs/timeline.md#субтитры): a preset and its fields. The
 * whole track shares one style; a slider drag is one undo step.
 */
export function SubtitleStylePanel() {
  const { t } = useTranslation();
  const track = useProject((s) => (s.project ? subtitleTrack(s.project.timeline) : undefined));
  const { edit, beginGesture, gesture, endGesture } = useProject.getState();
  const dragging = useRef(false);
  if (!track) return null;
  const style = styleOf(track);
  const locked = track.locked;

  const set = (patch: Partial<SubtitleStyle>) => {
    const apply = (tl: Timeline) => setSubtitleStyle(tl, patch);
    if (dragging.current) gesture(apply);
    else edit("history.subtitleStyle", apply);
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
          onPointerDown={() => {
            dragging.current = true;
            beginGesture();
          }}
          onPointerUp={() => {
            if (!dragging.current) return;
            dragging.current = false;
            endGesture("history.subtitleStyle");
          }}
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
            if (name !== "custom") edit("history.subtitleStyle", (tl) => setSubtitleStyle(tl, presetStyle(name)));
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
          <option value="sans">PT Sans</option>
          <option value="serif">PT Serif</option>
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
    </div>
  );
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
  const [failed, setFailed] = useState(false);
  const close = () => useEditor.getState().setSubtitlesOpen(false);
  const existing = track?.clips.length ?? 0;

  const make = async () => {
    if (existing && !window.confirm(t("subtitles.replaceConfirm", { count: existing }))) return;
    if (existing) await snapshotBefore("subtitles");
    const made: { report: SubtitleReport | null } = { report: null };
    const ok = edit("history.subtitles", (tl) => {
      const styled = maxChars !== style.max_chars ? setSubtitleStyle(tl, { max_chars: maxChars, preset: style.preset }) : tl;
      const result = styled && generateSubtitles(project, styled);
      made.report = result?.report ?? null;
      return result?.timeline ?? null;
    });
    setReport(ok ? made.report : null);
    setFailed(!ok);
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
          <button className="btn primary" disabled={!track || track.locked} onClick={() => void make()}>
            {existing ? t("subtitles.remake") : t("subtitles.make")}
          </button>
        </div>
        {report && (
          <p className="small">
            {t("subtitles.made", { count: report.cues })}
            {report.estimated > 0 && ` ${t("subtitles.estimated", { count: report.estimated })}`}
          </p>
        )}
        {failed && <p className="small error-text">{t("subtitles.nothing")}</p>}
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
