import { useTranslation } from "react-i18next";
import { LANGUAGES, type Language, type Narration } from "../../engine/types";
import { CHAPTER_CHOICES, chapterTarget } from "../../lib/chapters";
import { genreOf, genreTheme, narrationWithGenre } from "../../lib/genres";
import { isShort, NARRATION_OPTIONS, narrationOf, narrationRate, narrationWords, SHORT_GENRES, SHORT_SECONDS, SHORT_SHOT_LENGTHS, withBrief } from "../../lib/wizard";
import { voiceRate } from "../../lib/voiceRate";
import { setTheme } from "../../motion/edit";
import { graphicsTrack } from "../../motion/graphics";
import { useProject } from "../../state/projectStore";

type Choice = Exclude<keyof typeof NARRATION_OPTIONS, "pace">;
/** "Pace" is not chosen any more: the script's length follows the voice's real rate. */
const CHOICES = (Object.keys(NARRATION_OPTIONS) as (keyof typeof NARRATION_OPTIONS)[]).filter((f): f is Choice => f !== "pace");

export function NarrationStep() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const narration = narrationOf(project);
  const set = (change: Partial<Narration>) =>
    update((p) => withBrief(p, (b) => ({ ...b, narration: { ...narration, ...change } })));
  const short = isShort(narration);
  const words = narrationWords(narration);
  const optionsOf = (field: Choice): readonly string[] =>
    short && field === "shot_length" ? SHORT_SHOT_LENGTHS : short && field === "genre" ? [...SHORT_GENRES, ...NARRATION_OPTIONS.genre] : NARRATION_OPTIONS[field];
  const template = genreOf(narration.genre);

  // A genre template brings its narration defaults and its theme of graphics; a theme the
  // user chose by hand (not the previous genre's) is kept.
  const chooseGenre = (genre: string) =>
    update((p) => {
      const before = narrationOf(p);
      const next = withBrief(p, (b) => ({ ...b, narration: narrationWithGenre(before, genre) }));
      const theme = genreTheme(genre);
      const current = graphicsTrack(p.timeline)?.params?.theme;
      const auto = current === undefined || current === genreTheme(before.genre);
      const timeline = theme && auto ? setTheme(p.timeline, theme) : null;
      return timeline ? { ...next, timeline } : next;
    });

  return (
    <div className="step">
      <div className="form-grid">
        {CHOICES.map((field) => (
          <label className="field" key={field}>
            <span>{t(`narration.${field}`)}</span>
            <select
              className="select"
              value={narration[field] ?? optionsOf(field)[0]}
              onChange={(e) =>
                field === "genre" ? chooseGenre(e.target.value) : set({ [field]: e.target.value } as Partial<Narration>)
              }
            >
              {optionsOf(field).map((value) => (
                <option key={value} value={value}>
                  {t(`narration.options.${field}.${value}`)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="field">
          <span>{t("narration.language")}</span>
          <select
            className="select"
            value={project.language}
            onChange={(e) => update((p) => ({ ...p, language: e.target.value as Language }))}
          >
            {LANGUAGES.map((code) => (
              <option key={code} value={code}>
                {t(`languages.${code}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {short ? (
        <label className="field">
          <span>
            {t("narration.duration")}: <strong>{t("narration.seconds", { count: narration.duration_s ?? 45 })}</strong>
          </span>
          <input
            type="range"
            min={SHORT_SECONDS.min}
            max={SHORT_SECONDS.max}
            step={SHORT_SECONDS.step}
            value={narration.duration_s ?? 45}
            onChange={(e) => set({ duration_s: Number(e.target.value) })}
          />
        </label>
      ) : (
        <label className="field">
          <span>
            {t("narration.duration")}: <strong>{t("narration.minutes", { count: narration.duration_min })}</strong>
          </span>
          <input
            type="range"
            min={10}
            max={60}
            step={1}
            value={narration.duration_min}
            onChange={(e) => set({ duration_min: Number(e.target.value) })}
          />
        </label>
      )}
      {!short && (
        <label className="field" title={t("narration.chaptersHint")}>
          <span>{t("narration.chapters")}</span>
          <select
            value={narration.chapters ?? ""}
            onChange={(e) => set({ chapters: e.target.value ? Number(e.target.value) : undefined })}
          >
            <option value="">{t("narration.chaptersAuto", { count: chapterTarget({ ...narration, chapters: undefined }) })}</option>
            {CHAPTER_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="row" title={t("narration.noGraphicsHint")}>
        <input type="checkbox" checked={narration.graphics === false} onChange={(e) => set({ graphics: e.target.checked ? false : undefined })} />
        <span>{t("narration.noGraphics")}</span>
      </label>
      {short && <p className="note">{t("narration.shortInfo")}</p>}
      {template && !short && (
        <p className="note">
          {t(`narration.genreInfo.${template.id}`)}{" "}
          {t("narration.genreTheme", { theme: t(`motion.themes.${template.theme}`) })}
        </p>
      )}
      <p className="note">
        {t("narration.summary", { words: words.toLocaleString(), wpm: narrationRate(narration) })}{" "}
        {t(`narration.rateSource.${voiceRate(project).source}`)}
      </p>
    </div>
  );
}
