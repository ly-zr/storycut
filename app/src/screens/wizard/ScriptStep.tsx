import { Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Paragraph, ScriptChapter } from "../../engine/types";
import { submitProjectJob, useJob } from "../../lib/jobs";
import { formatDuration, seconds } from "../../lib/time";
import {
  briefOf,
  chaptersFromConcept,
  conceptForScript,
  narrationOf,
  newId,
  scriptOf,
  scriptWords,
  spokenSeconds,
  withScript,
  WORDS_PER_MINUTE,
} from "../../lib/wizard";
import { snapshotBefore, useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";

const REWRITE_MODES = ["rewrite", "shorten", "strengthen", "simplify", "dramatize"] as const;

interface Selection {
  chapterId: string;
  paragraphId: string;
  /** The selected fragment, or the whole paragraph when nothing is selected. */
  text: string;
}

export function ScriptStep({ onOpenSettings, onGoTo }: { onOpenSettings: () => void; onGoTo: (step: "plot") => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const brief = briefOf(project);
  const script = scriptOf(project);
  const narration = narrationOf(project);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!brief.concept || !brief.topic) {
    return (
      <div className="step">
        <p className="note warn">{t("script.needConcept")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("plot")}>
            {t("wizard.steps.plot")}
          </button>
        </div>
      </div>
    );
  }
  const concept = brief.concept;
  const words = scriptWords(script);
  const target = narration.duration_min * WORDS_PER_MINUTE[narration.pace];
  const writing = script.chapters.some((c) => c.job_id);

  const chapterJob = async (chapters: ScriptChapter[], index: number) => {
    const previous = chapters[index - 1]?.paragraphs.at(-1)?.text ?? "";
    return submitProjectJob("script.chapter", {
      language: project.language,
      topic: brief.topic,
      narration,
      concept: conceptForScript(concept, { chapters }),
      chapter_index: index,
      previous_ending: previous,
    });
  };

  const writeAll = async () => {
    if (words > 0 && !window.confirm(t("script.replaceConfirm"))) return;
    setError(null);
    try {
      // A version snapshot before a mass AI operation, so the old script can be restored.
      if (words > 0) await snapshotBefore("script");
      const chapters = chaptersFromConcept(concept);
      for (let i = 0; i < chapters.length; i++) {
        chapters[i]!.job_id = (await chapterJob(chapters, i)).id;
      }
      update((p) => withScript(p, () => ({ chapters })));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const rewriteChapter = async (index: number) => {
    setError(null);
    try {
      const job = await chapterJob(script.chapters, index);
      update((p) =>
        withScript(p, (s) => ({
          chapters: s.chapters.map((c, i) => (i === index ? { ...c, job_id: job.id, error: null } : c)),
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const rewriteSelection = async (mode: string) => {
    if (!selection) return;
    setError(null);
    try {
      const job = await submitProjectJob("script.rewrite", {
        language: project.language,
        mode,
        instruction: mode === "custom" ? instruction.trim() : "",
        text: selection.text,
        context: `${concept.title}. ${concept.logline}`,
      });
      const { chapterId, paragraphId, text } = selection;
      update((p) => patchParagraph(p, chapterId, paragraphId, { pending: { job_id: job.id, original: text }, error: null }));
      setSelection(null);
      if (mode === "custom") setInstruction("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const patchChapter = (chapterId: string, change: (c: ScriptChapter) => ScriptChapter) =>
    update((p) => withScript(p, (s) => ({ chapters: s.chapters.map((c) => (c.id === chapterId ? change(c) : c)) })));

  return (
    <div className="step">
      <div className="script-head">
        <div className="grow">
          <strong>{concept.title}</strong>
          <div className="muted small">
            {t("script.stats", {
              words: words.toLocaleString(),
              target: target.toLocaleString(),
              duration: formatDuration(seconds(spokenSeconds(words, narration))),
            })}
          </div>
        </div>
        <button className="btn primary" disabled={writing} onClick={() => void writeAll()}>
          <Sparkles size={15} />
          {script.chapters.length ? t("script.rewriteAll") : t("script.write")}
        </button>
      </div>
      {error && <JobLine error={error} onOpenSettings={onOpenSettings} />}

      {script.chapters.length > 0 && (
        <div className="rewrite-bar">
          {selection ? (
            <>
              <span className="muted small grow-0">
                {t("script.selection", { count: selection.text.split(/\s+/).filter(Boolean).length })}
              </span>
              {REWRITE_MODES.map((mode) => (
                <button key={mode} className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={() => void rewriteSelection(mode)}>
                  {t(`script.modes.${mode}`)}
                </button>
              ))}
              <input
                className="input small grow"
                placeholder={t("script.customPlaceholder")}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && instruction.trim() && void rewriteSelection("custom")}
              />
            </>
          ) : (
            <span className="faint small">{t("script.selectHint")}</span>
          )}
        </div>
      )}

      {script.chapters.map((chapter, index) => (
        <ChapterView
          key={chapter.id}
          chapter={chapter}
          index={index}
          onOpenSettings={onOpenSettings}
          onRewrite={() => void rewriteChapter(index)}
          onChange={(change) => patchChapter(chapter.id, change)}
          onSelect={(paragraphId, text) => setSelection(text ? { chapterId: chapter.id, paragraphId, text } : null)}
        />
      ))}
    </div>
  );
}

function patchParagraph(
  project: Parameters<typeof withScript>[0],
  chapterId: string,
  paragraphId: string,
  change: Partial<Paragraph>,
) {
  return withScript(project, (s) => ({
    chapters: s.chapters.map((c) =>
      c.id !== chapterId ? c : { ...c, paragraphs: c.paragraphs.map((p) => (p.id === paragraphId ? { ...p, ...change } : p)) },
    ),
  }));
}

interface ChapterProps {
  chapter: ScriptChapter;
  index: number;
  onOpenSettings: () => void;
  onRewrite: () => void;
  onChange: (change: (c: ScriptChapter) => ScriptChapter) => void;
  onSelect: (paragraphId: string, text: string) => void;
}

function ChapterView({ chapter, index, onOpenSettings, onRewrite, onChange, onSelect }: ChapterProps) {
  const { t } = useTranslation();
  const job = useJob(chapter.job_id);
  const words = chapter.paragraphs.reduce((n, p) => n + p.text.split(/\s+/).filter(Boolean).length, 0);
  const setParagraph = (id: string, change: Partial<Paragraph>) =>
    onChange((c) => ({ ...c, paragraphs: c.paragraphs.map((p) => (p.id === id ? { ...p, ...change } : p)) }));

  return (
    <section className="chapter">
      <div className="chapter-head">
        <span className="step-num">{index + 1}</span>
        <input className="input chapter-title grow" value={chapter.title} onChange={(e) => onChange((c) => ({ ...c, title: e.target.value }))} />
        <span className="faint small">{t("script.words", { count: words })}</span>
        <button className="btn ghost" disabled={!!chapter.job_id} onClick={onRewrite} title={t("script.rewriteChapterHint")}>
          <RefreshCw size={14} />
          {chapter.paragraphs.length ? t("script.rewriteChapter") : t("script.writeChapter")}
        </button>
      </div>
      <JobLine job={job} error={chapter.error} onOpenSettings={onOpenSettings} />
      {chapter.paragraphs.map((paragraph) => (
        <ParagraphView
          key={paragraph.id}
          paragraph={paragraph}
          locked={!!chapter.job_id}
          onChange={(text) => setParagraph(paragraph.id, { text })}
          onDelete={() => onChange((c) => ({ ...c, paragraphs: c.paragraphs.filter((p) => p.id !== paragraph.id) }))}
          onSelect={(text) => onSelect(paragraph.id, text)}
        />
      ))}
      {!chapter.job_id && chapter.paragraphs.length > 0 && (
        <button
          className="btn ghost small add-paragraph"
          onClick={() => onChange((c) => ({ ...c, paragraphs: [...c.paragraphs, { id: newId(), text: "", stale: false }] }))}
        >
          <Plus size={13} />
          {t("script.addParagraph")}
        </button>
      )}
    </section>
  );
}

function ParagraphView({
  paragraph,
  locked,
  onChange,
  onDelete,
  onSelect,
}: {
  paragraph: Paragraph;
  locked: boolean;
  onChange: (text: string) => void;
  onDelete: () => void;
  onSelect: (text: string) => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLTextAreaElement>(null);
  const job = useJob(paragraph.pending?.job_id);

  // Grow with the text instead of scrolling inside the paragraph.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [paragraph.text]);

  const reportSelection = () => {
    const el = ref.current;
    if (!el) return;
    const selected = el.value.slice(el.selectionStart, el.selectionEnd).trim();
    onSelect(selected || el.value.trim());
  };

  return (
    <div className={`paragraph ${paragraph.pending ? "pending" : ""}`}>
      <textarea
        ref={ref}
        className="paragraph-text"
        value={paragraph.text}
        readOnly={locked || !!paragraph.pending}
        rows={1}
        onChange={(e) => onChange(e.target.value)}
        onSelect={reportSelection}
        onFocus={reportSelection}
        onBlur={() => !paragraph.text.trim() && onDelete()}
      />
      <button className="btn ghost icon small paragraph-delete" title={t("script.deleteParagraph")} onClick={onDelete}>
        <Trash2 size={13} />
      </button>
      {paragraph.pending && <JobLine job={job} />}
      {paragraph.error && !paragraph.pending && <p className="error-text small">{paragraph.error}</p>}
    </div>
  );
}
