// Import a ready script (ADR 0073): a .txt / .md / .docx file or pasted text becomes the chapters.
import { Check, FileUp } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "../../components/Modal";
import { applyImportedScript, MAX_IMPORT_CHARS, parseScript, readScriptFile } from "../../lib/scriptImport";
import { countWords, scriptOf, scriptWords } from "../../lib/wizard";
import { snapshotBefore, useProject } from "../../state/projectStore";

export function ImportScriptDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const chapterTitle = (n: number) => (n ? t("importScript.chapter", { n }) : t("importScript.intro"));
  const parsed = useMemo(() => (text.trim() ? parseScript(text, chapterTitle) : null), [text, t]);
  const words = parsed ? parsed.chapters.reduce((s, c) => s + c.paragraphs.reduce((w, p) => w + countWords(p), 0), 0) : 0;
  const existing = scriptWords(scriptOf(project));

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const read = await readScriptFile(file);
      if (read.length > MAX_IMPORT_CHARS) throw new Error(t("importScript.tooLong"));
      setText(read);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const apply = async () => {
    if (!parsed?.chapters.length) return;
    if (existing > 0 && !window.confirm(t("script.replaceConfirm"))) return;
    setBusy(true);
    try {
      if (existing > 0) await snapshotBefore("script");
      update((p) => applyImportedScript(p, parsed, p.title || t("importScript.untitled")));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("importScript.title")} onClose={onClose} wide>
      <div className="column">
        <p className="small">{t("importScript.hint")}</p>
        <div className="row">
          <button className="btn" onClick={() => input.current?.click()}>
            <FileUp size={14} />
            {t("importScript.chooseFile")}
          </button>
          <input
            ref={input}
            type="file"
            accept=".txt,.md,.markdown,.docx,text/plain,text/markdown"
            hidden
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <span className="faint small">{t("importScript.orPaste")}</span>
        </div>
        <textarea
          className="input textarea"
          rows={12}
          value={text}
          placeholder={t("importScript.placeholder")}
          onChange={(e) => setText(e.target.value.slice(0, MAX_IMPORT_CHARS))}
        />
        {parsed && (
          <div className="small">
            <div className="muted">
              {t(parsed.byHeadings ? "importScript.byHeadings" : "importScript.byLength", {
                chapters: parsed.chapters.length,
                words: words.toLocaleString(),
              })}
            </div>
            <ol className="import-chapters">
              {parsed.chapters.map((c, i) => (
                <li key={i}>
                  {c.title} <span className="faint">· {t("script.words", { count: c.paragraphs.reduce((w, p) => w + countWords(p), 0) })}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="row">
          <span className="faint small grow">{t("importScript.afterHint")}</span>
          <button className="btn primary" disabled={!parsed?.chapters.length || busy} onClick={() => void apply()}>
            <Check size={14} />
            {t("importScript.apply")}
          </button>
        </div>
        {error && <p className="note warn small pre">{error}</p>}
      </div>
    </Modal>
  );
}
