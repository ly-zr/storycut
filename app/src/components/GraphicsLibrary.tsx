import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, Language } from "../engine/types";
import { newId } from "../lib/editorActions";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { AutoGraphics } from "./AutoGraphics";
import { NumberField } from "./NumberField";
import { defaultParams } from "../motion/defaults";
import { clearAtmosphere, isAutoAtmosphere, placeAtmosphere } from "../motion/autoAtmosphere";
import { atmosphereTrackOf } from "../motion/graphics";
import { insertAtmosphere, insertGraphic, setSoundSettings, setTheme } from "../motion/edit";
import { MAX_SOUND_DB, MIN_SOUND_DB, soundSettings } from "../motion/sound/sound";
import { drawTemplateFrame, loadMaps, loadThemeFonts, TEMPLATE_IDS, TEMPLATES, THEME_IDS, themeOf } from "../motion/graphics";
import type { TemplateCategory, Theme, ThemeId } from "../motion/types";

const CATEGORIES: TemplateCategory[] = ["text", "dates", "maps", "data", "schemes", "accents", "atmosphere"];

const THUMB_W = 320;
const THUMB_H = 180;
/** Template time shown on a card when the template names none: everything is in, nothing has left. */
const THUMB_T = 2.6;

/** A card's picture: the template over a dark frame, drawn with the project's theme. */
function TemplateThumb({ templateId, theme, lang }: { templateId: string; theme: Theme; lang: Language }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let alive = true;
    const map = TEMPLATES[templateId]?.category === "maps";
    void Promise.all([loadThemeFonts(theme), map ? loadMaps() : null]).then(() => alive && setFontsReady(true));
    return () => {
      alive = false;
    };
  }, [theme, templateId]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    const tpl = TEMPLATES[templateId];
    if (!canvas || !ctx || !tpl) return;
    const fps = 30;
    const clip: Clip = {
      id: `thumb_${templateId}`,
      asset_id: null,
      template_id: templateId,
      start_us: 0,
      in_us: 0,
      out_us: tpl.durationUs,
      speed: 1,
      transform: { scale: 1, x: 0, y: 0, rotation: 0, crop: [0, 0, 0, 0] },
      motion: null,
      opacity: 1,
      fade_in_us: 0,
      fade_out_us: 0,
      filters: [],
      transition_in: null,
      audio: null,
      params: defaultParams(templateId, lang),
    };
    const g = ctx.createLinearGradient(0, 0, THUMB_W, THUMB_H);
    g.addColorStop(0, "#2a3444");
    g.addColorStop(1, "#0b0f16");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, THUMB_W, THUMB_H);
    drawTemplateFrame(ctx, clip, theme, lang, Math.round((tpl.thumbAt ?? THUMB_T) * fps), fps, THUMB_W, THUMB_H, true);
  }, [templateId, theme, lang, fontsReady]);
  return <canvas ref={ref} width={THUMB_W} height={THUMB_H} className="graphics-thumb" />;
}

/** The editor's graphics panel: the project's theme and the templates to add (ADR 0018). */
export function GraphicsLibrary() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const theme = themeOf(project.timeline);
  const sounds = soundSettings(project.timeline);
  const lang = project.language;

  const add = (templateId: string) => {
    let created = "";
    const ok = edit("history.insert", (tl) => {
      const at = usePlayhead.getState().time_us;
      const params = defaultParams(templateId, lang);
      const result = TEMPLATES[templateId]?.atmosphere
        ? insertAtmosphere(tl, templateId, at, params, newId("clip"))
        : insertGraphic(tl, templateId, at, params, newId("clip"), newId("clip"));
      created = result?.clipId ?? "";
      return result?.timeline ?? null;
    });
    if (ok) useEditor.getState().select([created]);
  };

  const [atmoReport, setAtmoReport] = useState<number | null>(null);
  const autoLaid = atmosphereTrackOf(project.timeline)?.clips.some(isAutoAtmosphere) ?? false;
  const byWords = () => {
    let placed = 0;
    edit("history.autoAtmosphere", (tl) => {
      const result = placeAtmosphere(project, tl, () => newId("clip"));
      placed = result?.placed ?? 0;
      return result && result.timeline !== tl ? result.timeline : null;
    });
    setAtmoReport(placed);
  };

  return (
    <div className="graphics-library">
      <label className="inspector-field">
        <span className="faint small">{t("motion.theme")}</span>
        <select
          className="select small"
          value={theme.id}
          onChange={(e) => edit("history.theme", (tl) => setTheme(tl, e.target.value as ThemeId))}
        >
          {THEME_IDS.map((id) => (
            <option key={id} value={id}>
              {t(`motion.themes.${id}`)}
            </option>
          ))}
        </select>
      </label>
      <p className="faint small">{t(`motion.themeHints.${theme.id}`)}</p>
      <div className="inspector-field">
        <label className="row small" title={t("motion.sound.hint")}>
          <input type="checkbox" checked={sounds.on} onChange={(e) => edit("history.graphicSounds", (tl) => setSoundSettings(tl, { on: e.target.checked }))} />
          <span>{t("motion.sound.on")}</span>
        </label>
        <NumberField
          value={sounds.db}
          step={1}
          min={MIN_SOUND_DB}
          max={MAX_SOUND_DB}
          suffix={t("inspector.db")}
          onCommit={(v) => edit("history.graphicSounds", (tl) => setSoundSettings(tl, { db: v }))}
        />
      </div>
      <AutoGraphics />
      {CATEGORIES.map((category) => {
        const ids = TEMPLATE_IDS.filter((id) => TEMPLATES[id]!.category === category);
        if (!ids.length) return null;
        return (
          <section key={category} className="graphics-category">
            <h4 className="faint small">{t(`motion.categories.${category}`)}</h4>
            {category === "atmosphere" && <p className="faint small">{t("motion.atmosphereHint")}</p>}
            {category === "atmosphere" && (
              <div className="row small">
                <button className="btn small" title={t("motion.atmosphereByWordsHint")} onClick={byWords}>
                  {t("motion.atmosphereByWords")}
                </button>
                {autoLaid && (
                  <button className="btn small ghost" onClick={() => edit("history.autoAtmosphere", (tl) => clearAtmosphere(tl))}>
                    {t("motion.atmosphereClear")}
                  </button>
                )}
                {atmoReport !== null && <span className="faint">{t("motion.atmosphereByWordsDone", { count: atmoReport })}</span>}
              </div>
            )}
            <div className="graphics-grid">
              {ids.map((id) => (
                <button key={id} className="graphics-card" title={t(category === "atmosphere" ? "motion.atmosphereAddHint" : "motion.addHint")} onClick={() => add(id)}>
                  <TemplateThumb templateId={id} theme={theme} lang={lang} />
                  <span className="graphics-card-name small">
                    <Plus size={12} />
                    {t(`motion.templates.${id}`)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
      <p className="faint small">{t("motion.libraryHint")}</p>
    </div>
  );
}
