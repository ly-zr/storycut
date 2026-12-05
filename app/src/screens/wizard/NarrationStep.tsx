import { useTranslation } from "react-i18next";
import { LANGUAGES, type Language, type Narration } from "../../engine/types";
import { NARRATION_OPTIONS, narrationOf, withBrief, WORDS_PER_MINUTE } from "../../lib/wizard";
import { useProject } from "../../state/projectStore";

type Choice = keyof typeof NARRATION_OPTIONS;

export function NarrationStep() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const narration = narrationOf(project);
  const set = (change: Partial<Narration>) =>
    update((p) => withBrief(p, (b) => ({ ...b, narration: { ...narration, ...change } })));
  const words = narration.duration_min * WORDS_PER_MINUTE[narration.pace];

  return (
    <div className="step">
      <div className="form-grid">
        {(Object.keys(NARRATION_OPTIONS) as Choice[]).map((field) => (
          <label className="field" key={field}>
            <span>{t(`narration.${field}`)}</span>
            <select
              className="select"
              value={narration[field]}
              onChange={(e) => set({ [field]: e.target.value } as Partial<Narration>)}
            >
              {NARRATION_OPTIONS[field].map((value) => (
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
      <p className="note">{t("narration.summary", { words: words.toLocaleString(), wpm: WORDS_PER_MINUTE[narration.pace] })}</p>
    </div>
  );
}
