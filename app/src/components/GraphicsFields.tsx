import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset } from "../engine/types";
import { clipsAt } from "../lib/compositor";
import { setGraphicParams } from "../motion/edit";
import { nextVariant, replaceGraphic, replacementsFor } from "../motion/replace";
import { remove } from "../lib/edit";
import type { Language, Timeline } from "../engine/types";
import { loadMaps, paramsOf, sceneOf, TEMPLATES, themeOf } from "../motion/graphics";
import { mapData, unknownLines } from "../motion/map/data";
import { unknownStops } from "../motion/map/route";
import { unreadableUnits } from "../motion/army/battle";
import { bordersStatus, decimalDate, eventDate, onBordersChange, unknownStates } from "../motion/map/history";
import type { Ctx2D } from "../motion/scene";
import { formatPosition, positionValues } from "../motion/templates/accents";
import type { ParamSpec } from "../motion/types";
import { useProject } from "../state/projectStore";

/** One text of a graphics clip; the change is one undo step, made when the field is left. */
function ParamField({ clip, spec, value, locked, historic }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean; historic: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    // Another clip, or undo: the field follows the project.
    setShown(value);
    setDraft(value);
  }
  const commit = () => {
    if (draft !== value) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: draft }));
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      setDraft(value);
      e.currentTarget.blur();
    }
    if (e.key === "Enter" && (spec.kind === "text" || e.ctrlKey || e.metaKey)) e.currentTarget.blur();
  };
  const label = t(`motion.params.${spec.key}`);
  const hint = t(`motion.paramHints.${spec.key}`, { defaultValue: "" });
  const lines = spec.kind === "multiline" || spec.kind === "places" || spec.kind === "regions" || spec.kind === "routes" || spec.kind === "battle";
  return (
    <label className="inspector-field">
      <span className="faint small">{label}</span>
      {hint && <span className="faint small">{hint}</span>}
      {lines ? (
        <textarea
          className="input subtitle-text"
          rows={spec.max > 480 ? 7 : spec.max > 240 ? 4 : 2}
          maxLength={spec.max}
          value={draft}
          disabled={locked}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={keys}
        />
      ) : (
        <input
          className="input"
          maxLength={spec.max}
          value={draft}
          disabled={locked}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={keys}
        />
      )}
      {(spec.kind === "place" || spec.kind === "places" || spec.kind === "routes" || (spec.kind === "regions" && !historic)) && <MapLookup kind={spec.kind} value={value} />}
      {spec.kind === "battle" && <UnreadableUnits value={value} />}
    </label>
  );
}

/** Names a map cannot find (loads the map data first). */
function MapLookup({ kind, value }: { kind: "place" | "places" | "regions" | "routes"; value: string }) {
  const { t } = useTranslation();
  const [, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadMaps().then(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);
  const d = mapData();
  const unknown = kind === "routes" ? (d ? unknownStops(d, value) : null) : unknownLines(kind, value);
  if (!unknown?.length) return null;
  return <span className="note small warn">{t("motion.mapUnknown", { names: unknown.join(", ") })}</span>;
}

/** Lines of a unit list that cannot be read (ADR 0029). */
function UnreadableUnits({ value }: { value: string }) {
  const { t } = useTranslation();
  const bad = unreadableUnits(value);
  if (!bad.length) return null;
  return <span className="note small warn">{t("motion.unitsUnreadable", { lines: bad.join("; ") })}</span>;
}

/** Parameters that give a map a date: it shows the borders of that date (ADR 0025). */
const DATE_KEYS = ["map_date", "date_before", "date_after"];

/** Whether a map clip shows historical borders. */
const isHistoric = (values: Record<string, string>): boolean => DATE_KEYS.some((k) => !!values[k] && eventDate(values[k]!) !== null);

let measureCtx: Ctx2D | null = null;
const measuring = (): Ctx2D | null => (measureCtx ??= (document.createElement("canvas").getContext("2d") as Ctx2D | null));

/** Where the historical borders of a map clip are: fetched, here, or failed (and why). */
function BordersState({ clip }: { clip: Clip }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  useSyncExternalStore(onBordersChange, () => {
    const ctx = measuring();
    if (!project || !ctx) return "";
    const paths = sceneOf(clip, themeOf(project.timeline), project.language, ctx)?.borders ?? [];
    return paths.map((p) => JSON.stringify(bordersStatus(p))).join("|");
  });
  const ctx = measuring();
  if (!project || !ctx) return null;
  const path = sceneOf(clip, themeOf(project.timeline), project.language, ctx)?.borders?.[0];
  if (!path) return null;
  const state = bordersStatus(path);
  if (state.status === "ready") {
    const values = paramsOf(clip);
    const whens = DATE_KEYS.map((k) => eventDate(values[k] ?? "")).flatMap((d) => (d ? [decimalDate(d)!] : []));
    const unknown = values.regions ? unknownStates(path, values.regions, whens, mapData()) : null;
    return (
      <>
        <span className="faint small">{t("motion.bordersReady", { count: state.states })}</span>
        {!!unknown?.length && <span className="note small warn">{t("motion.statesUnknown", { names: unknown.join(", ") })}</span>}
      </>
    );
  }
  if (state.status === "failed") return <span className="note small warn">{t("motion.bordersFailed", { error: state.error })}</span>;
  return <span className="faint small">{t("motion.bordersLoading")}</span>;
}

/** One of the values a template offers (a select); the change is one undo step. */
function ChoiceField({ clip, spec, value, locked }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const options = spec.options ?? [];
  const current = options.includes(value) ? value : (options[0] ?? "");
  return (
    <label className="inspector-field">
      <span className="faint small">{t(`motion.params.${spec.key}`)}</span>
      <select
        className="select small"
        value={current}
        disabled={locked}
        onChange={(e) => {
          const next = e.currentTarget.value;
          if (next !== current) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: next }));
        }}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {t(`motion.choices.${spec.key}.${o}`)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A number on a slider (ADR 0091); one undo step, made when the slider is let go. */
function RangeField({ clip, spec, value, locked }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const [min, max] = spec.range ?? [0, 100];
  const saved = Number.isFinite(Number(value)) && value.trim() !== "" ? Math.max(min, Math.min(max, Number(value))) : min;
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? saved;
  const commit = () => {
    if (draft !== null && draft !== saved) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: String(draft) }));
    setDraft(null);
  };
  const hint = t(`motion.paramHints.${spec.key}`, { defaultValue: "" });
  return (
    <label className="inspector-field">
      <span className="faint small">
        {t(`motion.params.${spec.key}`)}: {shown}
      </span>
      {hint && <span className="faint small">{hint}</span>}
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={shown}
        disabled={locked}
        onChange={(e) => setDraft(Number(e.currentTarget.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
    </label>
  );
}

/** Image assets of the project, for a picture parameter (ADR 0110). */
function imageAssets(assets: Record<string, unknown>): MediaAsset[] {
  return Object.values(assets).filter((a): a is MediaAsset => (a as MediaAsset | null)?.kind === "image" && !!(a as MediaAsset).path);
}

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** A picture of the media library; also "take it from the clip under the insert". */
function PictureField({ clip, spec, value, locked }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const assets = useProject((s) => s.project?.assets);
  const tracks = useProject((s) => s.project?.timeline.tracks);
  const images = imageAssets(assets ?? {});
  const set = (next: string) => {
    if (next !== value) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: next }));
  };
  const main = tracks?.find((tr) => tr.kind === "main_video");
  const under = main ? clipsAt(main.clips, clip.start_us + 1).map((c) => (assets ?? {})[c.asset_id ?? ""] as MediaAsset | undefined).find((a) => a?.kind === "image") : undefined;
  const missing = !!value && !images.some((a) => a.path === value);
  const hint = t(`motion.paramHints.${spec.key}`, { defaultValue: "" });
  return (
    <label className="inspector-field">
      <span className="faint small">{t(`motion.params.${spec.key}`)}</span>
      {hint && <span className="faint small">{hint}</span>}
      <select className="select small" value={value} disabled={locked} onChange={(e) => set(e.currentTarget.value)}>
        <option value="">{t("motion.pictureNone")}</option>
        {missing && <option value={value}>{fileName(value)}</option>}
        {images.map((a) => (
          <option key={a.id} value={a.path}>
            {fileName(a.path)}
          </option>
        ))}
      </select>
      {under && under.path !== value && (
        <button type="button" className="btn small" disabled={locked} onClick={() => set(under.path)}>
          {t("motion.pictureFromClip")}
        </button>
      )}
      {missing && <span className="faint small">{t("motion.pictureMissing")}</span>}
    </label>
  );
}

const POSITION_KEYS = ["x", "y", "w", "h"] as const;

/**
 * A place on the frame (point: x, y; area: x, y, w, h), in per cent; each number is one undo
 * step, made when its field is left.
 */
function PositionField({ clip, spec, value, locked }: { clip: Clip; spec: ParamSpec; value: string; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const kind = spec.kind === "point" ? "point" : "area";
  const values = positionValues(kind, value);
  const commit = (i: number, raw: string) => {
    const v = Number(raw.replace(",", "."));
    if (!Number.isFinite(v)) return;
    const next = [...values];
    next[i] = v;
    // The template keeps the box inside the frame; the field shows what it reads.
    const text = formatPosition(positionValues(kind, formatPosition(next)));
    if (text !== value) edit("history.graphicText", (tl) => setGraphicParams(tl, clip.id, { [spec.key]: text }));
  };
  const hint = t(`motion.paramHints.${spec.key}`, { defaultValue: "" });
  return (
    <div className="inspector-field">
      <span className="faint small">{t(`motion.params.${spec.key}`)}</span>
      {hint && <span className="faint small">{hint}</span>}
      <div className="row">
        {values.map((v, i) => (
          <label key={`${clip.id}:${spec.key}:${i}:${v}`} className="inspector-field">
            <span className="faint small">{t(`motion.position.${POSITION_KEYS[i]}`)}</span>
            <input
              className="input"
              type="number"
              min={0}
              max={100}
              step={0.5}
              defaultValue={Math.round(v * 10) / 10}
              disabled={locked}
              onBlur={(e) => commit(i, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

/** Texts of a graphics clip in the inspector. */
export function GraphicsFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const tpl = TEMPLATES[clip.template_id ?? ""];
  if (!tpl) return <p className="faint small">{t("motion.unknown", { id: clip.template_id })}</p>;
  const values = paramsOf(clip);
  const historic = tpl.category === "maps" && isHistoric(values);
  return (
    <>
      <div className="small">{t(`motion.templates.${tpl.id}`)}</div>
      {!tpl.atmosphere && <InsertReplace clip={clip} locked={locked} />}
      {tpl.params.map((spec) =>
        spec.kind === "point" || spec.kind === "area" ? (
          <PositionField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
        ) : spec.kind === "range" ? (
          <RangeField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
        ) : spec.kind === "picture" ? (
          <PictureField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
        ) : spec.kind === "choice" ? (
          <ChoiceField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} />
        ) : (
          <ParamField key={`${clip.id}:${spec.key}`} clip={clip} spec={spec} value={values[spec.key] ?? ""} locked={locked} historic={historic} />
        ),
      )}
      {tpl.params.some((p) => p.kind === "multiline") && <span className="faint small">{t("motion.textHint")}</span>}
      {historic && <BordersState clip={clip} />}
      {tpl.category === "maps" && <span className="faint small">{t(historic ? "motion.mapHintHistoric" : "motion.mapHint")}</span>}
    </>
  );
}

/** The clip's kind and values as they were before the first replacement tried here. */
interface Origin {
  clipId: string;
  templateId: string;
  params: Clip["params"];
}

/** Restores a graphics clip to the kind and values it had. */
function restore(timeline: Timeline, origin: Origin): Timeline | null {
  let found = false;
  const tracks = timeline.tracks.map((tr) =>
    tr.locked || tr.kind !== "graphics"
      ? tr
      : {
          ...tr,
          clips: tr.clips.map((c) => {
            if (c.id !== origin.clipId) return c;
            found = true;
            return { ...c, template_id: origin.templateId, params: origin.params };
          }),
        },
  );
  return found ? { ...timeline, tracks } : null;
}

/**
 * Replacing an insert (ADR 0120): another kind that fits this place (its texts carry over),
 * another variant of the same kind, back to what it was, or remove. Each choice is one undo
 * step and shows at once in the preview.
 */
function InsertReplace({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const edit = useProject((s) => s.edit);
  const lang = (useProject((s) => s.project?.language) ?? "en") as Language;
  const [origin, setOrigin] = useState<Origin | null>(null);
  const kept = origin?.clipId === clip.id ? origin : null;
  const values = clip.params ?? {};
  const options = replacementsFor(clip.template_id ?? "", values, lang);
  const variant = nextVariant(clip.template_id ?? "", values, lang);
  const remember = () => {
    if (!kept) setOrigin({ clipId: clip.id, templateId: clip.template_id ?? "", params: clip.params });
  };
  const replace = (id: string) => {
    if (!id) return;
    remember();
    edit("history.graphicReplace", (tl) => replaceGraphic(tl, clip.id, id, lang));
  };
  const other = () => {
    if (!variant) return;
    remember();
    if ("patch" in variant) edit("history.graphicVariant", (tl) => setGraphicParams(tl, clip.id, variant.patch));
    else edit("history.graphicVariant", (tl) => replaceGraphic(tl, clip.id, variant.templateId, lang));
  };
  const changed = !!kept && (kept.templateId !== clip.template_id || kept.params !== clip.params);
  return (
    <div className="inspector-field">
      <label className="inspector-field">
        <span className="faint small">{t("motion.replace.label")}</span>
        <select className="select small" value="" disabled={locked || !options.length} onChange={(e) => replace(e.currentTarget.value)}>
          <option value="">{t("motion.replace.choose")}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {t(`motion.templates.${o.id}`)}
              {o.carried ? ` · ${t("motion.replace.carried", { count: o.carried })}` : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <button type="button" className="btn small" disabled={locked || !variant} onClick={other} title={t("motion.replace.variantHint")}>
          {t("motion.replace.variant")}
        </button>
        {changed && (
          <button
            type="button"
            className="btn small"
            disabled={locked}
            onClick={() => {
              if (edit("history.graphicReplace", (tl) => restore(tl, kept!))) setOrigin(null);
            }}
          >
            {t("motion.replace.back", { name: t(`motion.templates.${kept!.templateId}`) })}
          </button>
        )}
        <button type="button" className="btn small" disabled={locked} onClick={() => edit("history.graphicRemove", (tl) => remove(tl, new Set([clip.id]), false))}>
          {t("motion.replace.remove")}
        </button>
      </div>
      <span className="faint small">{t("motion.replace.hint")}</span>
    </div>
  );
}
