import { BookOpen, ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaAsset } from "../engine/types";
import { bibleOf, charactersIn, newCharacter, withBible, type Character, type StyleBible } from "../lib/styleBible";
import { scenesOf } from "../lib/storyboard";
import { useProject } from "../state/projectStore";

/** The project's style bible (ADR 0046): the look, the rules and the recurring characters. */
export function StyleBiblePanel() {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const [open, setOpen] = useState(false);
  const bible = bibleOf(project);
  const set = (patch: Partial<StyleBible>) => update((p) => withBible(p, { ...bibleOf(p), ...patch }));
  const setCharacter = (id: string, patch: Partial<Character>) =>
    update((p) => {
      const b = bibleOf(p);
      return withBible(p, { ...b, characters: b.characters.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
    });
  const pictures = Object.values(project.assets as Record<string, MediaAsset>).filter((a) => a.kind === "image");
  const scenes = scenesOf(project);
  const filled = [bible.technique, bible.era, bible.palette, bible.negative].filter((s) => s.trim()).length;

  const field = (key: "technique" | "era" | "palette" | "negative") => (
    <label className="field" key={key}>
      <span className="small">{t(`bible.${key}`)}</span>
      <input
        className="input small"
        value={bible[key]}
        maxLength={500}
        placeholder={t(`bible.${key}Placeholder`)}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );

  return (
    <div className="card">
      <div className="chapter-head clickable" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <BookOpen size={15} />
        <strong className="grow">{t("bible.title")}</strong>
        <span className="faint small">
          {t("bible.summary", { fields: filled, characters: bible.characters.length })}
        </span>
      </div>
      {open && (
        <div className="column">
          <p className="faint small">{t("bible.hint")}</p>
          <div className="form-grid">{(["technique", "era", "palette", "negative"] as const).map(field)}</div>
          <div className="row">
            <strong className="grow small">{t("bible.characters")}</strong>
            <button className="btn small" onClick={() => set({ characters: [...bible.characters, newCharacter()] })}>
              <Plus size={13} />
              {t("bible.addCharacter")}
            </button>
          </div>
          {!bible.characters.length && <p className="faint small">{t("bible.noCharacters")}</p>}
          {bible.characters.map((c) => {
            const count = scenes.filter((s) => charactersIn(s, { ...bible, characters: [c] }).length).length;
            return (
              <div className="column visual-card" key={c.id}>
                <div className="form-grid">
                  <label className="field">
                    <span className="small">{t("bible.name")}</span>
                    <input className="input small" value={c.name} maxLength={100} onChange={(e) => setCharacter(c.id, { name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span className="small">{t("bible.aliases")}</span>
                    <input
                      className="input small"
                      value={c.aliases}
                      maxLength={300}
                      placeholder={t("bible.aliasesPlaceholder")}
                      onChange={(e) => setCharacter(c.id, { aliases: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span className="small">{t("bible.reference")}</span>
                    <select
                      className="select small"
                      value={c.reference ?? ""}
                      onChange={(e) => setCharacter(c.id, { reference: e.target.value || null })}
                    >
                      <option value="">{t("bible.noReference")}</option>
                      {pictures.map((a) => (
                        <option key={a.id} value={a.path}>
                          {a.path.split("/").pop()}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="small">{t("bible.seed")}</span>
                    <input
                      className="input small"
                      inputMode="numeric"
                      value={c.seed ?? ""}
                      placeholder={t("bible.seedPlaceholder")}
                      onChange={(e) => {
                        const n = Number.parseInt(e.target.value, 10);
                        setCharacter(c.id, { seed: Number.isInteger(n) && n >= 0 && n <= 2 ** 32 - 1 ? n : null });
                      }}
                    />
                  </label>
                </div>
                <label className="field">
                  <span className="small">{t("bible.appearance")}</span>
                  <textarea
                    className="input textarea small"
                    rows={2}
                    maxLength={400}
                    value={c.appearance}
                    placeholder={t("bible.appearancePlaceholder")}
                    onChange={(e) => setCharacter(c.id, { appearance: e.target.value })}
                  />
                </label>
                <div className="row">
                  <span className="faint small grow">{t("bible.inScenes", { count })}</span>
                  <button
                    className="btn ghost small"
                    title={t("bible.remove")}
                    onClick={() => set({ characters: bible.characters.filter((x) => x.id !== c.id) })}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
