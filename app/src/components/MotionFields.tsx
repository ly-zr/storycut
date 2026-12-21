import { Crosshair, Focus, Frame, ScanEye, Shuffle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset, Track } from "../engine/types";
import { isShortProject } from "../lib/frame";
import { EASINGS, HANDHELD_LEVELS, MOTION_STRENGTHS, PICKABLE_PATTERNS, type Easing, type KenBurnsPattern, type Viewpoint } from "../lib/kenBurns";
import { focusDetail, hasEditableMotion, motionOf, reshuffleMotion, setMotion, setMotionFrames, shared, type MotionChange } from "../lib/motionEdit";
import { findMainPointOf } from "../lib/smartPoint";
import { useEditor } from "../state/editor";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { AreaFields } from "./AreaFields";
import { NumberField } from "./NumberField";

/** Height of the copy of a picture the smart point looks at. */
const SMART_THUMB = 160;

const percent = (v: number) => Math.round(v * 1000) / 10;

/** Motion of the selected pictures, set by hand (roadmap 2026-12-16). */
export function MotionFields({ clips, locked }: { clips: { clip: Clip; track: Track }[]; locked: boolean }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const picking = useEditor((s) => s.pickingFocus);
  const setPicking = useEditor((s) => s.setPickingFocus);
  const framing = useEditor((s) => s.editingFrames);
  const setFraming = useEditor((s) => s.setEditingFrames);
  const client = useEngine((s) => s.client);
  const directory = useProject((s) => s.directory);
  const [finding, setFinding] = useState(false);
  const [findFailed, setFindFailed] = useState(false);
  const pictures = clips.filter((c) => hasEditableMotion(c.clip, c.track, project.assets));
  if (!pictures.length) return null;
  const ids = new Set(pictures.map((c) => c.clip.id));
  const motions = pictures.map((c) => motionOf(c.clip));
  const options = { resolution: project.settings.resolution, lively: isShortProject(project) };
  const pattern = shared(motions.map((m) => m?.pattern ?? ""));
  const strength = shared(motions.map((m) => m?.strength ?? 1));
  const easing = shared(motions.map((m) => m?.easing ?? "linear"));
  const focus = shared(motions.map((m) => m?.focus ?? null));
  const handheld = shared(motions.map((m) => m?.handheld ?? 0));
  const custom = pattern === "custom";
  const single = pictures.length === 1 ? motions[0] : null;

  const change = (c: MotionChange) => edit("history.motion", (tl) => setMotion(tl, ids, c, project.assets, options));
  const frames = (from: Viewpoint, to: Viewpoint) =>
    edit("history.motion", (tl) => setMotionFrames(tl, pictures[0]!.clip.id, from, to, project.assets));

  // "Smart point": the main thing of each picture becomes its focus, the camera moves in to it.
  const findMain = async () => {
    if (!client?.thumbnail || !directory) return;
    setFinding(true);
    setFindFailed(false);
    try {
      const found = await Promise.all(
        pictures.map(async ({ clip }) => {
          const asset = project.assets[clip.asset_id!] as MediaAsset;
          const blob = await client.thumbnail!(directory, asset.proxy_path ?? asset.path, "image", 0, SMART_THUMB);
          return [clip.id, await findMainPointOf(blob)] as const;
        }),
      );
      edit("history.motion", (tl) => {
        let out = tl;
        for (const [id, focus] of found) out = setMotion(out, new Set([id]), { pattern: "zoom_in", focus }, project.assets, options) ?? out;
        return out === tl ? null : out;
      });
    } catch {
      setFindFailed(true);
    } finally {
      setFinding(false);
    }
  };

  return (
    <div className="inspector-field motion-fields">
      <span className="faint small">{t("kenBurns.title")}</span>
      <label className="inspector-field">
        <span className="faint small">{t("kenBurns.pattern")}</span>
        <select
          className="select small"
          disabled={locked}
          value={pattern ?? ""}
          onChange={(e) => e.target.value && change({ pattern: e.target.value as KenBurnsPattern })}
        >
          {pattern === undefined && <option value="">{t("kenBurns.mixed")}</option>}
          {pattern === "" && <option value="">{t("kenBurns.none")}</option>}
          {PICKABLE_PATTERNS.map((p) => (
            <option key={p} value={p}>
              {t(`inspector.patterns.${p}`)}
            </option>
          ))}
          {custom && <option value="custom">{t("inspector.patterns.custom")}</option>}
        </select>
      </label>
      <label className="inspector-field">
        <span className="faint small">{t("kenBurns.strength")}</span>
        <select
          className="select small"
          disabled={locked || custom}
          value={strength === undefined ? "" : String(strength)}
          onChange={(e) => e.target.value && change({ strength: Number(e.target.value) })}
        >
          {strength === undefined && <option value="">{t("kenBurns.mixed")}</option>}
          {MOTION_STRENGTHS.map((s) => (
            <option key={s} value={String(s)}>
              {t(`kenBurns.strengths.${String(s).replace(".", "_")}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="inspector-field">
        <span className="faint small">{t("kenBurns.easing")}</span>
        <select
          className="select small"
          disabled={locked}
          value={easing ?? ""}
          onChange={(e) => e.target.value && change({ easing: e.target.value as Easing })}
        >
          {easing === undefined && <option value="">{t("kenBurns.mixed")}</option>}
          {EASINGS.map((x) => (
            <option key={x} value={x}>
              {t(`kenBurns.easings.${x}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="inspector-field">
        <span className="faint small">{t("kenBurns.handheld")}</span>
        <select
          className="select small"
          disabled={locked}
          value={handheld === undefined ? "" : String(handheld)}
          onChange={(e) => e.target.value && change({ handheld: Number(e.target.value) })}
        >
          {handheld === undefined && <option value="">{t("kenBurns.mixed")}</option>}
          {HANDHELD_LEVELS.map((h) => (
            <option key={h} value={String(h)}>
              {t(`kenBurns.handhelds.${String(h).replace(".", "_")}`)}
            </option>
          ))}
        </select>
      </label>
      {!custom && (
        <div className="inspector-field">
          <span className="faint small" title={t("kenBurns.focusHint")}>
            {t("kenBurns.focus")}
          </span>
          <div className="row">
            <NumberField
              value={focus ? percent(focus.cx) : 50}
              step={5}
              min={0}
              max={100}
              suffix="% X"
              onCommit={(v) => change({ focus: { cx: v / 100, cy: focus?.cy ?? 0.5 } })}
            />
            <NumberField
              value={focus ? percent(focus.cy) : 50}
              step={5}
              min={0}
              max={100}
              suffix="% Y"
              onCommit={(v) => change({ focus: { cx: focus?.cx ?? 0.5, cy: v / 100 } })}
            />
          </div>
          {pictures.length === 1 && (
            <button
              className={`btn small${picking ? " active" : ""}`}
              disabled={locked}
              title={t("kenBurns.pickHint")}
              onClick={() => setPicking(!picking)}
            >
              <Crosshair size={13} />
              {t(picking ? "kenBurns.pickCancel" : "kenBurns.pick")}
            </button>
          )}
          {client?.thumbnail && (
            <button className="btn small" disabled={locked || finding} title={t("kenBurns.smartHint")} onClick={() => void findMain()}>
              <ScanEye size={13} />
              {t(finding ? "kenBurns.smartBusy" : "kenBurns.smart")}
            </button>
          )}
          {findFailed && <span className="error small">{t("kenBurns.smartFailed")}</span>}
          {focus ? (
            <button className="btn link small" disabled={locked} onClick={() => change({ focus: null })}>
              {t("kenBurns.focusAuto")}
            </button>
          ) : (
            <span className="faint small">{t("kenBurns.focusIsAuto")}</span>
          )}
        </div>
      )}
      <button
        className="btn small"
        disabled={locked}
        title={t("kenBurns.detailHint")}
        onClick={() => edit("history.motion", (tl) => focusDetail(tl, ids, project.assets, options))}
      >
        <Focus size={13} />
        {t("kenBurns.detail")}
      </button>
      <button
        className="btn small"
        disabled={locked}
        title={t("kenBurns.reshuffleHint")}
        onClick={() => edit("history.motion", (tl) => reshuffleMotion(tl, ids, project.assets, options, String(Date.now())))}
      >
        <Shuffle size={13} />
        {t("kenBurns.reshuffle")}
      </button>
      {single && (
        <details className="motion-frames">
          <summary className="small">{t("kenBurns.frames")}</summary>
          <button className={`btn small${framing ? " active" : ""}`} disabled={locked} title={t("kenBurns.framesOnPreviewHint")} onClick={() => setFraming(!framing)}>
            <Frame size={13} />
            {t(framing ? "kenBurns.framesOnPreviewDone" : "kenBurns.framesOnPreview")}
          </button>
          {(["from", "to"] as const).map((end) => {
            const view = single[end];
            const set = (patch: Partial<Viewpoint>) => {
              const next = { ...view, ...patch };
              frames(end === "from" ? next : single.from, end === "to" ? next : single.to);
            };
            return (
              <div key={end} className="inspector-field">
                <span className="faint small">{t(`kenBurns.${end}`)}</span>
                <div className="row">
                  <NumberField value={Math.round(view.zoom * 100)} step={5} min={100} max={400} suffix="%" onCommit={(v) => set({ zoom: v / 100 })} />
                  <NumberField value={percent(view.cx)} step={5} min={0} max={100} suffix="% X" onCommit={(v) => set({ cx: v / 100 })} />
                  <NumberField value={percent(view.cy)} step={5} min={0} max={100} suffix="% Y" onCommit={(v) => set({ cy: v / 100 })} />
                </div>
              </div>
            );
          })}
          <p className="faint small">{t("kenBurns.framesHint")}</p>
        </details>
      )}
      {pictures.length === 1 && <AreaFields clip={pictures[0]!.clip} locked={locked} />}
    </div>
  );
}
