import { Languages, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Language } from "../engine/types";
import { readerLanguage, readerTranslation, toggleReader, useReader } from "../lib/readerTranslation";
import { useProject } from "../state/projectStore";

/** "Show translation" of a section's texts into the interface language (ADR 0091). */
export function ReaderButton({ section, texts, source }: { section: string; texts: () => string[]; source: Language }) {
  const { t, i18n } = useTranslation();
  const target = readerLanguage(i18n.language);
  const shown = useReader((s) => !!s.shown[section]);
  const busy = useReader((s) => !!s.busy[section]);
  const error = useReader((s) => s.errors[section]);
  if (source === target) return null;
  return (
    <>
      <button
        className={`btn small ${shown ? "primary" : "ghost"}`}
        title={t("reader.hint", { language: t(`languages.${target}`) })}
        onClick={() => void toggleReader(section, texts(), source, target)}
      >
        {busy ? <LoaderCircle size={13} className="spin" /> : <Languages size={13} />}
        {shown ? t("reader.hide") : t("reader.show")}
      </button>
      {error && <span className="error-text small">{error}</span>}
    </>
  );
}

/** The translation of one text, under it, while its section's translation is shown. */
export function ReaderText({ section, text, source: own }: { section: string; text: string; source?: Language }) {
  const { i18n } = useTranslation();
  const projectLanguage = useProject((s) => s.project?.language);
  const source = own ?? projectLanguage;
  const target = readerLanguage(i18n.language);
  const shown = useReader((s) => !!s.shown[section]);
  const busy = useReader((s) => !!s.busy[section]);
  const translated = useProject((s) => (s.project && text.trim() ? readerTranslation(s.project, text, target) : undefined));
  if (!shown || source === target || !text.trim()) return null;
  return <p className="reader-text small">{translated ?? (busy ? "…" : "")}</p>;
}
