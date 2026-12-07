import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, Language } from "../engine/types";
import { newId } from "../lib/editorActions";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { defaultParams } from "../motion/defaults";
import { insertGraphic, setTheme } from "../motion/edit";
import { drawTemplateFrame, loadThemeFonts, TEMPLATE_IDS, TEMPLATES, THEME_IDS, themeOf } from "../motion/graphics";
import type { Theme, ThemeId } from "../motion/types";

const THUMB_W = 320;
const THUMB_H = 180;
/** Template time shown on a card: everything has appeared, nothing has left yet. */
const THUMB_T = 2.6;

/** A card's picture: the template over a dark frame, drawn with the project's theme. */
function TemplateThumb({ templateId, theme, lang }: { templateId: string; theme: Theme; lang: Language }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadThemeFonts(theme).then(() => alive && setFontsReady(true));
    return () => {
      alive = false;
    };
  }, [theme]);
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
    drawTemplateFrame(ctx, clip, theme, lang, Math.round(THUMB_T * fps), fps, THUMB_W, THUMB_H);
  }, [templateId, theme, lang, fontsReady]);
  return <canvas ref={ref} width={THUMB_W} height={THUMB_H} className="graphics-thumb" />;
}

/** The editor's graphics panel: the project's theme and the templates to add (ADR 0018). */
export function GraphicsLibrary() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const edit = useProject((s) => s.edit);
  const theme = themeOf(project.timeline);
  const lang = project.language;

  const add = (templateId: string) => {
    let created = "";
    const ok = edit("history.insert", (tl) => {
      const result = insertGraphic(tl, templateId, usePlayhead.getState().time_us, defaultParams(templateId, lang), newId("clip"));
      created = result?.clipId ?? "";
      return result?.timeline ?? null;
    });
    if (ok) useEditor.getState().select([created]);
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
      <div className="graphics-grid">
        {TEMPLATE_IDS.map((id) => (
          <button key={id} className="graphics-card" title={t("motion.addHint")} onClick={() => add(id)}>
            <TemplateThumb templateId={id} theme={theme} lang={lang} />
            <span className="graphics-card-name small">
              <Plus size={12} />
              {t(`motion.templates.${id}`)}
            </span>
          </button>
        ))}
      </div>
      <p className="faint small">{t("motion.libraryHint")}</p>
    </div>
  );
}
