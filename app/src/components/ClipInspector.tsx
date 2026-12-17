import { Captions, Check, CopyCheck, Replace } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset, Track } from "../engine/types";
import { clipLength } from "../lib/compositor";
import { duckSettings, MAX_DEPTH_DB, MIN_DEPTH_DB } from "../lib/ducking";
import { applyToTrack, MAX_SPEED, MIN_SPEED, maxTransition, muteVideoSound, setDucking, setFades, setSpeed, setTrackDuck, setTransition, setVolume, sourceLimit } from "../lib/edit";
import { isKenBurns } from "../lib/kenBurns";
import { musicMarkOf } from "../lib/music";
import { replaceable } from "../lib/library";
import { formatTimecode } from "../lib/time";
import { fromClipType, toClipType, TRANSITION_TYPES } from "../lib/transitions";
import { acceptSuggestions, suggestionOf } from "../motion/autoplace";
import { useEditor } from "../state/editor";
import { useProject } from "../state/projectStore";
import { ClipCandidates } from "./ClipCandidates";
import { FilterPanel } from "./FilterPanel";
import { GraphicsFields } from "./GraphicsFields";
import { MotionFields } from "./MotionFields";
import { MusicChoice } from "./MusicChoice";
import { NumberField } from "./NumberField";
import { CinemagraphFields } from "./CinemagraphFields";
import { ParallaxFields } from "./ParallaxFields";
import { AnimateFields } from "./AnimateFields";
import { RestoreFields } from "./RestoreFields";
import { RevoicePanel } from "./RevoicePanel";
import { SubtitleTextField } from "./SubtitlePanel";
import { TransformPanel } from "./TransformPanel";

const AUDIO_KINDS = new Set(["voice", "music", "sfx"]);
/** Tracks whose clips may go down under the voice (ADR 0032). */
const DUCK_KINDS = new Set(["music", "sfx"]);
const PICTURE_KINDS = new Set(["main_video", "overlay_video"]);
/** Length of a transition added in the inspector. */
const DEFAULT_TRANSITION_US = 500_000;

const seconds = (us: number) => Math.round(us / 1000) / 1000;

/** Properties of the selected clips; changes apply to all of them, as one undo step. */
export function ClipInspector({ clips, fps }: { clips: { clip: Clip; track: Track }[]; fps: number }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const { clip, track } = clips[0]!;
  const ids = new Set(clips.map((c) => c.clip.id));
  const locked = clips.some((c) => c.track.locked);
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  const isAudio = AUDIO_KINDS.has(track.kind);
  const limit = sourceLimit(project.assets);
  const transition = fromClipType(clip.transition_in?.type);
  const single = clips.length === 1;
  const subtitles = clips.every((c) => c.track.kind === "subtitles");
  const graphics = clips.every((c) => c.track.kind === "graphics");
  const canTransition = single && PICTURE_KINDS.has(track.kind) && maxTransition(project.timeline, clip.id, limit) > 0;

  const info: [string, string][] = [];
  if (single) info.push([t("inspector.start"), formatTimecode(clip.start_us, fps)]);
  info.push([t("inspector.duration"), `${(clips.reduce((n, c) => n + clipLength(c.clip), 0) / 1e6).toFixed(2)} s`]);
  if (single && asset) info.push([t("inspector.file"), asset.path]);
  if (single && asset?.origin?.license) info.push([t("inspector.license"), [asset.origin.author, asset.origin.license].filter(Boolean).join(" · ")]);
  if (single && isKenBurns(clip.motion)) info.push([t("inspector.motion"), t(`inspector.patterns.${clip.motion.pattern}`)]);

  const fadeIn = isAudio ? (clip.audio?.fade_in_us ?? 0) : clip.fade_in_us;
  const fadeOut = isAudio ? (clip.audio?.fade_out_us ?? 0) : clip.fade_out_us;

  return (
    <div className="inspector">
      {!single && <div className="small">{t("inspector.selected", { count: clips.length })}</div>}
      <dl className="inspector">
        {info.map(([k, v]) => (
          <div key={k} className="inspector-row">
            <dt className="faint small">{k}</dt>
            <dd className="small">{v}</dd>
          </div>
        ))}
      </dl>
      {single && PICTURE_KINDS.has(track.kind) && replaceable(project, clip.id) && <ClipCandidates clip={clip} />}
      {single && !PICTURE_KINDS.has(track.kind) && replaceable(project, clip.id) && (
        <button className="btn small" onClick={() => useEditor.getState().setReplacing(clip.id)}>
          <Replace size={13} />
          {t("replace.button")}
        </button>
      )}
      {subtitles && single && <SubtitleTextField clip={clip} locked={locked} />}
      {single && track.kind === "voice" && <RevoicePanel clip={clip} locked={locked} />}
      {graphics && <SuggestionNote clips={clips.map((c) => c.clip)} locked={locked} />}
      {graphics && single && <GraphicsFields clip={clip} locked={locked} />}
      {subtitles && (
        <button className="btn small" onClick={() => useEditor.getState().setSubtitlesOpen(true)}>
          <Captions size={13} />
          {t("subtitles.styleButton")}
        </button>
      )}
      {locked ? (
        <p className="faint small">{t("inspector.locked")}</p>
      ) : (
        <div className="inspector-fields">
          {!subtitles && !graphics && (
          <label className="inspector-field">
            <span className="faint small">{t("inspector.speed")}</span>
            <NumberField value={clip.speed} step={0.05} min={MIN_SPEED} max={MAX_SPEED} suffix="×" onCommit={(v) => edit("history.speed", (tl) => setSpeed(tl, ids, v))} />
          </label>
          )}
          <label className="inspector-field">
            <span className="faint small">{t("inspector.fadeIn")}</span>
            <NumberField value={seconds(fadeIn)} step={0.1} min={0} suffix="s" onCommit={(v) => edit("history.fade", (tl) => setFades(tl, ids, Math.max(0, v) * 1e6, null))} />
          </label>
          <label className="inspector-field">
            <span className="faint small">{t("inspector.fadeOut")}</span>
            <NumberField value={seconds(fadeOut)} step={0.1} min={0} suffix="s" onCommit={(v) => edit("history.fade", (tl) => setFades(tl, ids, null, Math.max(0, v) * 1e6))} />
          </label>
          {(isAudio || asset?.kind === "video") && (
            <label className="inspector-field">
              <span className="faint small">{isAudio ? t("inspector.volume") : t("inspector.videoVolume")}</span>
              <NumberField
                value={clip.audio?.volume_db ?? 0}
                step={1}
                min={-60}
                max={12}
                suffix={t("inspector.db")}
                onCommit={(v) => edit("history.volume", (tl) => setVolume(tl, ids, v))}
              />
              {!isAudio && clip.audio && (
                <button className="btn link small" onClick={() => edit("history.volume", (tl) => muteVideoSound(tl, ids))}>
                  {t("inspector.muteVideo")}
                </button>
              )}
            </label>
          )}
          {clips.every((c) => DUCK_KINDS.has(c.track.kind) && c.clip.asset_id) && <DuckingFields clips={clips} />}
          {clips.length === 1 && musicMarkOf(clips[0]!.clip) && <MusicChoice clip={clips[0]!.clip} />}
          {(canTransition || transition) && (
            <>
              <label className="inspector-field">
                <span className="faint small">{t("inspector.transition")}</span>
                <select
                  className="select small"
                  value={transition ?? ""}
                  onChange={(e) => {
                    const type = e.target.value;
                    edit("history.transition", (tl) =>
                      setTransition(tl, clip.id, type ? toClipType(type as (typeof TRANSITION_TYPES)[number]) : null, clip.transition_in?.duration_us ?? DEFAULT_TRANSITION_US, limit),
                    );
                  }}
                >
                  <option value="">{t("inspector.cut")}</option>
                  {TRANSITION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`inspector.transitions.${type}`)}
                    </option>
                  ))}
                </select>
              </label>
              {transition && (
                <label className="inspector-field">
                  <span className="faint small">{t("inspector.transitionLength")}</span>
                  <NumberField
                    value={seconds(clip.transition_in?.duration_us ?? 0)}
                    step={0.1}
                    min={0.1}
                    max={seconds(maxTransition(project.timeline, clip.id, limit))}
                    suffix="s"
                    onCommit={(v) => edit("history.transition", (tl) => setTransition(tl, clip.id, clip.transition_in!.type, v * 1e6, limit))}
                  />
                </label>
              )}
            </>
          )}
          {clips.every((c) => PICTURE_KINDS.has(c.track.kind)) && <MotionFields clips={clips} locked={locked} />}
          {single && PICTURE_KINDS.has(track.kind) && <RestoreFields clip={clip} locked={locked} />}
          {single && PICTURE_KINDS.has(track.kind) && <ParallaxFields clip={clip} locked={locked} />}
          {single && PICTURE_KINDS.has(track.kind) && <CinemagraphFields clip={clip} locked={locked} />}
          {single && PICTURE_KINDS.has(track.kind) && <AnimateFields clip={clip} locked={locked} />}
          {clips.every((c) => PICTURE_KINDS.has(c.track.kind)) && (
            <>
              <TransformPanel clips={clips.map((c) => c.clip)} />
              <FilterPanel clips={clips.map((c) => c.clip)} />
            </>
          )}
          {single && track.clips.length > 1 && (
            <button
              className="btn small"
              title={t(PICTURE_KINDS.has(track.kind) ? "inspector.applyToTrackPictureHint" : "inspector.applyToTrackHint")}
              onClick={() => edit("history.applyToTrack", (tl) => applyToTrack(tl, clip.id, limit))}
            >
              <CopyCheck size={13} />
              {t("inspector.applyToTrack")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A graphic placed from the script and not accepted yet: what it was made for, and "Accept". */
function SuggestionNote({ clips, locked }: { clips: Clip[]; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const pending = clips.filter((c) => suggestionOf(c)?.pending);
  if (!pending.length) return null;
  const mark = suggestionOf(pending[0]!)!;
  return (
    <div className="inspector-field">
      <p className="faint small">
        {pending.length === 1
          ? t("motion.auto.suggested", { kind: t(`motion.auto.kinds.${mark.kind}`, { defaultValue: mark.kind }), anchor: mark.anchor })
          : t("motion.auto.suggestedMany", { count: pending.length })}
      </p>
      <button
        className="btn small"
        disabled={locked}
        onClick={() => edit("history.acceptGraphics", (tl) => acceptSuggestions(tl, new Set(pending.map((c) => c.id))))}
      >
        <Check size={13} />
        {t("motion.auto.accept")}
      </button>
    </div>
  );
}

/** "Lower under the voice" for the clips, and how deep their track goes down (ADR 0032). */
function DuckingFields({ clips }: { clips: { clip: Clip; track: Track }[] }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const ids = new Set(clips.map((c) => c.clip.id));
  const on = clips.every((c) => c.clip.audio?.ducking);
  const track = clips[0]!.track;
  const sameTrack = clips.every((c) => c.track.id === track.id);
  const settings = duckSettings(track);
  return (
    <div className="inspector-field">
      <label className="row small">
        <input type="checkbox" checked={on} onChange={(e) => edit("history.ducking", (tl) => setDucking(tl, ids, e.target.checked))} />
        <span>{t("inspector.ducking")}</span>
      </label>
      {sameTrack && (
        <label className="inspector-field" title={t("inspector.duckTrackHint")}>
          <span className="faint small">{t("inspector.duckTrack")}</span>
          <NumberField
            value={settings.depthDb}
            step={1}
            min={MIN_DEPTH_DB}
            max={MAX_DEPTH_DB}
            suffix={t("inspector.db")}
            onCommit={(v) => edit("history.ducking", (tl) => setTrackDuck(tl, track.id, { on: true, depth_db: v }))}
          />
        </label>
      )}
    </div>
  );
}
