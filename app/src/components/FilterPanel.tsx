import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import { setFilters, setFiltersEverywhere } from "../lib/edit";
import {
  applyPreset,
  FILTER_PARAMS,
  paramOf,
  PRESET_IDS,
  presetOf,
  withParam,
  type Filter,
  type FilterType,
  type PresetId,
} from "../lib/filters";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

type SliderType = FilterType;

/** Sliders in the order the inspector shows them. */
const SLIDERS: [SliderType, string][] = [
  ["eq", "brightness"],
  ["eq", "contrast"],
  ["eq", "saturation"],
  ["eq", "gamma"],
  ["color", "temperature"],
  ["color", "tint"],
  ["vignette", "amount"],
  ["vignette", "size"],
  ["vignette", "x"],
  ["vignette", "y"],
  ["grain", "amount"],
  ["blur", "amount"],
];

const lutOf = (filters: readonly Filter[]) => {
  const params = filters.find((f) => f.type === "lut")?.params;
  return typeof params?.path === "string" ? params.path : null;
};

/**
 * Colour filters of the selected picture clips (docs/timeline.md#фильтры-набор-этапа-2).
 * The panel shows the first clip's values; a change applies to all selected clips. A slider
 * drag is one undo step.
 */
export function FilterPanel({ clips }: { clips: Clip[] }) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const directory = useProject((s) => s.directory)!;
  const { edit, beginGesture, gesture, endGesture } = useProject.getState();
  const ids = new Set(clips.map((c) => c.id));
  const filters = clips[0]!.filters ?? [];
  const preset = presetOf(filters);
  const lut = lutOf(filters);
  const dragging = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [lutError, setLutError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = (fn: (filters: Filter[]) => Filter[]) => (tl: Parameters<typeof setFilters>[0]) => setFilters(tl, ids, fn);
  const setParam = (type: FilterType, name: string, value: unknown) => {
    const apply = change((fs) => withParam(fs, type, name, value));
    if (dragging.current) gesture(apply);
    else edit("history.filters", apply);
  };

  const addLut = async (file: File) => {
    if (!client?.addLut) return;
    setBusy(true);
    setLutError(null);
    try {
      const { path } = await client.addLut(directory, file.name, await file.text());
      edit("history.filters", change((fs) => withParam(withParam(fs, "lut", "path", path), "lut", "intensity", null)));
    } catch (error) {
      setLutError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const slider = (type: SliderType, name: string, label: string) => {
    const spec = (FILTER_PARAMS[type] as Record<string, { min: number; max: number; step: number; default: number }>)[name]!;
    const value = paramOf(filters, type, name);
    return (
      <label key={`${type}.${name}`} className="filter-slider" title={t("filters.resetHint")}>
        <span className="filter-slider-head">
          <span className="faint small" onDoubleClick={() => edit("history.filters", change((fs) => withParam(fs, type, name, null)))}>
            {label}
          </span>
          <span className={`small mono${value === spec.default ? " faint" : ""}`}>{value.toFixed(2)}</span>
        </span>
        <input
          type="range"
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={value}
          onPointerDown={() => {
            dragging.current = true;
            beginGesture();
          }}
          onPointerUp={() => {
            if (!dragging.current) return;
            dragging.current = false;
            endGesture("history.filters");
          }}
          onChange={(e) => setParam(type, name, Number(e.target.value))}
          onDoubleClick={() => edit("history.filters", change((fs) => withParam(fs, type, name, null)))}
        />
      </label>
    );
  };

  return (
    <div className="filter-panel">
      <div className="small filter-panel-title">{t("filters.title")}</div>
      <label className="inspector-field">
        <span className="faint small">{t("filters.preset")}</span>
        <select
          className="select small"
          value={preset ?? (filters.some((f) => f.type !== "lut" && f.type !== "blur") ? "custom" : "")}
          onChange={(e) => {
            const id = e.target.value;
            if (id === "custom") return;
            edit("history.filters", change((fs) => applyPreset(fs, (id || null) as PresetId | null)));
          }}
        >
          <option value="">{t("filters.none")}</option>
          {PRESET_IDS.map((id) => (
            <option key={id} value={id}>
              {t(`filters.presets.${id}`)}
            </option>
          ))}
          {!preset && filters.some((f) => f.type !== "lut" && f.type !== "blur") && <option value="custom">{t("filters.custom")}</option>}
        </select>
      </label>

      <div className="inspector-field">
        <span className="faint small">{t("filters.lut")}</span>
        {lut ? (
          <span className="filter-lut">
            <span className="small" title={lut}>
              {lut.replace(/^.*\//, "")}
            </span>
            <button className="btn ghost small" onClick={() => edit("history.filters", change((fs) => withParam(fs, "lut", "path", null)))}>
              {t("filters.removeLut")}
            </button>
          </span>
        ) : null}
        {client?.addLut && (
          <button className="btn small" disabled={busy} onClick={() => fileInput.current?.click()}>
            {t("filters.addLut")}
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          accept=".cube"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void addLut(file);
          }}
        />
        {lutError && <span className="small error-text">{t("filters.lutError", { message: lutError })}</span>}
      </div>
      {lut && slider("lut", "intensity", t("filters.params.lut.intensity"))}

      {SLIDERS.map(([type, name]) => slider(type, name, t(`filters.params.${type}.${name}`)))}

      <div className="filter-actions">
        <button className="btn small" disabled={!filters.length} onClick={() => edit("history.filters", change(() => []))}>
          {t("filters.reset")}
        </button>
        <button className="btn small" title={t("filters.applyAllHint")} onClick={() => edit("history.look", (tl) => setFiltersEverywhere(tl, filters))}>
          {t("filters.applyAll")}
        </button>
      </div>
    </div>
  );
}
