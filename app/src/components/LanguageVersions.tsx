import { Languages, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LANGUAGES, type GlossaryTerm, type Language } from "../engine/types";
import { submitProjectJob } from "../lib/jobs";
import {
  chapterRequest,
  copyChapter,
  createVersion,
  deleteVersion,
  fitScenes,
  graphicsRequest,
  graphicsWanted,
  isTranslating,
  markChapterJob,
  markGraphicsJob,
  nextChapterToTranslate,
  retranslate,
  sourceVersion,
  switchLanguage,
  titleRequest,
  translationProgress,
  untranslatedGraphics,
  versionLanguages,
  withTranslation,
} from "../lib/languages";
import { pendingJobIds, scriptOf, withScript } from "../lib/wizard";
import { snapshotBefore, useProject } from "../state/projectStore";
import { Modal } from "./Modal";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Jobs are being submitted, so the flow does not submit them twice. */
let submitting = false;

/**
 * Drives the translation of the open version from App (ADR 0063): the title, then the chapters
 * one after another (each brings terms for the glossary of the next), and keeps the scenes on
 * the translated words while the text is edited.
 */
export function useTranslationFlow(): void {
  const project = useProject((s) => s.project);
  const translation = project?.translation ?? null;
  const next = project ? nextChapterToTranslate(project) : null;
  const titleWanted = !!translation && !translation.title_done && !translation.texts_job_id && !translation.texts_error;
  // Texts of graphics go after the chapters, when the glossary has all the names (ADR 0064).
  const graphics = !!project && !next && !titleWanted && graphicsWanted(project);

  useEffect(() => {
    if (submitting || !project || (!next && !titleWanted && !graphics)) return;
    const { update } = useProject.getState();
    submitting = true;
    void (async () => {
      try {
        if (titleWanted) {
          const params = titleRequest(project);
          if (params) {
            const job = await submitProjectJob("script.translate", params);
            update((p) => withTranslation(p, (t) => ({ ...t, texts_job_id: job.id, texts_error: null })));
          } else {
            update((p) => withTranslation(p, (t) => ({ ...t, title_done: true })));
          }
        }
        if (next) {
          const params = chapterRequest(project, next);
          if (params) {
            const job = await submitProjectJob("script.translate", params);
            update((p) => markChapterJob(p, next.id, job.id));
          } else {
            update((p) => fitScenes(copyChapter(p, next.id)));
          }
        }
        if (graphics) {
          const request = graphicsRequest(project);
          if (request) {
            const job = await submitProjectJob("script.translate", request.params);
            update((p) => markGraphicsJob(p, request.ids, job.id));
          }
        }
      } catch (e) {
        if (graphics) update((p) => withTranslation(p, (t) => ({ ...t, graphics_error: message(e) })));
        else if (next) update((p) => withScript(p, (s) => ({ chapters: s.chapters.map((c) => (c.id === next.id ? { ...c, error: message(e) } : c)) })));
        else update((p) => withTranslation(p, (t) => ({ ...t, texts_error: message(e) })));
      } finally {
        submitting = false;
      }
    })();
  }, [project, next, titleWanted, graphics]);

  // Scenes follow edits of the translated text (only the script and scenes matter here).
  const script = project?.script;
  const scenes = project?.scenes;
  useEffect(() => {
    const current = useProject.getState().project;
    if (!current?.translation || isTranslating(current)) return;
    const fitted = fitScenes(current);
    if (fitted !== current) useProject.getState().update(() => fitted);
  }, [script, scenes, translation]);
}

/** "Language versions": open, add and remove versions of the video in other languages. */
export function LanguageVersionsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project);
  const update = useProject((s) => s.update);
  const [error, setError] = useState<string | null>(null);
  if (!project) return null;

  const languages = versionLanguages(project);
  const busy = pendingJobIds(project).length > 0;
  const translation = project.translation ?? null;
  const progress = translationProgress(project);
  const graphicsLeft = untranslatedGraphics(project).length;
  const source = sourceVersion(project);

  const run = async (change: () => Promise<void> | void) => {
    setError(null);
    try {
      await change();
    } catch (e) {
      setError(message(e));
    }
  };
  const open = (language: Language) => run(() => update((p) => switchLanguage(p, language)));
  const create = (language: Language) =>
    run(async () => {
      await snapshotBefore("translate");
      update((p) => createVersion(p, language));
    });
  const remove = (language: Language) => {
    if (!window.confirm(t("langVersions.deleteConfirm", { language: t(`languages.${language}`) }))) return;
    void run(async () => {
      await snapshotBefore("translate");
      update((p) => deleteVersion(p, language));
    });
  };
  const again = () => {
    if (!window.confirm(t("langVersions.againConfirm"))) return;
    void run(async () => {
      await snapshotBefore("translate");
      update((p) => retranslate(p, null));
    });
  };
  const retryFailed = () =>
    update((p) =>
      retranslate(
        p,
        scriptOf(p)
          .chapters.filter((c) => c.error && !c.translated)
          .map((c) => c.id),
      ),
    );
  const setGlossary = (glossary: GlossaryTerm[]) => update((p) => withTranslation(p, (tr) => ({ ...tr, glossary })));

  return (
    <Modal title={t("langVersions.title")} onClose={onClose} wide>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p className="small muted">{t("langVersions.hint")}</p>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {LANGUAGES.map((language) => {
            const has = languages.includes(language);
            const active = language === project.language;
            return (
              <div key={language} className="row" style={{ gap: 10, alignItems: "center" }}>
                <Languages size={15} className="faint" />
                <strong style={{ minWidth: 120 }}>{t(`languages.${language}`)}</strong>
                <span className="small muted grow">
                  {active
                    ? translation
                      ? t("langVersions.openTranslated", { language: t(`languages.${translation.from}`) })
                      : t("langVersions.open")
                    : has
                      ? t("langVersions.kept")
                      : t("langVersions.none")}
                </span>
                {has && !active && (
                  <>
                    <button className="btn small" disabled={busy} title={busy ? t("langVersions.busy") : undefined} onClick={() => void open(language)}>
                      {t("langVersions.switch")}
                    </button>
                    <button className="btn ghost icon" title={t("langVersions.delete")} onClick={() => remove(language)}>
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
                {!has && (
                  <button
                    className="btn small"
                    disabled={busy || !scriptOf(project).chapters.length}
                    title={busy ? t("langVersions.busy") : t("langVersions.createHint", { language: t(`languages.${project.language}`) })}
                    onClick={() => void create(language)}
                  >
                    <Plus size={13} />
                    {t("langVersions.create")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {busy && <p className="small faint">{t("langVersions.busy")}</p>}

        {translation && (
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="row" style={{ gap: 10, alignItems: "center" }}>
              <strong className="grow">
                {t("langVersions.progress", { done: progress.done, total: progress.total })}
                {translation.texts_error && ` · ${t("langVersions.titleFailed")}`}
              </strong>
              {(progress.failed > 0 || translation.texts_error) && (
                <button
                  className="btn small"
                  onClick={() => {
                    retryFailed();
                    update((p) => withTranslation(p, (tr) => ({ ...tr, texts_error: null })));
                  }}
                >
                  <RefreshCw size={13} />
                  {t("langVersions.retry", { count: progress.failed })}
                </button>
              )}
              <button className="btn small" disabled={!source || isTranslating(project)} onClick={again}>
                <RefreshCw size={13} />
                {t("langVersions.again")}
              </button>
            </div>
            {(graphicsLeft > 0 || translation.graphics_error) && (
              <div className="row small" style={{ gap: 10, alignItems: "center" }}>
                <span className={translation.graphics_error ? "grow note warn" : "grow muted"}>
                  {translation.graphics_error ? t("langVersions.graphicsFailed", { count: graphicsLeft }) : t("langVersions.graphicsLeft", { count: graphicsLeft })}
                </span>
                {translation.graphics_error && (
                  <button className="btn small" onClick={() => update((p) => withTranslation(p, (tr) => ({ ...tr, graphics_error: null })))}>
                    <RefreshCw size={13} />
                    {t("langVersions.graphicsRetry")}
                  </button>
                )}
              </div>
            )}
            {!source && <p className="small note warn">{t("langVersions.noSource")}</p>}
            <p className="small muted">{t("langVersions.next")}</p>
            <Glossary terms={translation.glossary} onChange={setGlossary} />
          </div>
        )}
        {error && <p className="small note warn">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Names and terms translated once and kept the same in every chapter. */
function Glossary({ terms, onChange }: { terms: GlossaryTerm[]; onChange: (terms: GlossaryTerm[]) => void }) {
  const { t } = useTranslation();
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const set = (i: number, patch: Partial<GlossaryTerm>) => onChange(terms.map((term, j) => (j === i ? { ...term, ...patch } : term)));
  const add = () => {
    if (!source.trim() || !target.trim()) return;
    onChange([...terms, { source: source.trim(), target: target.trim() }]);
    setSource("");
    setTarget("");
  };
  return (
    <details>
      <summary className="small">{t("langVersions.glossary", { count: terms.length })}</summary>
      <p className="small faint">{t("langVersions.glossaryHint")}</p>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 260, overflowY: "auto" }}>
        {terms.map((term, i) => (
          <div key={i} className="row" style={{ gap: 6 }}>
            <input className="input small grow" value={term.source} onChange={(e) => set(i, { source: e.target.value })} />
            <span className="faint">→</span>
            <input className="input small grow" value={term.target} onChange={(e) => set(i, { target: e.target.value })} />
            <button className="btn ghost icon" title={t("langVersions.removeTerm")} onClick={() => onChange(terms.filter((_, j) => j !== i))}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <div className="row" style={{ gap: 6 }}>
          <input className="input small grow" placeholder={t("langVersions.termSource")} value={source} onChange={(e) => setSource(e.target.value)} />
          <span className="faint">→</span>
          <input
            className="input small grow"
            placeholder={t("langVersions.termTarget")}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
          />
          <button className="btn ghost icon" title={t("langVersions.addTerm")} disabled={!source.trim() || !target.trim()} onClick={add}>
            <Plus size={13} />
          </button>
        </div>
      </div>
    </details>
  );
}
