import { CircleCheck, Clapperboard, FileUp, Loader2, MessageSquareText, CircleQuestionMark, CircleX, Copy, ExternalLink, EyeOff, Plus, RefreshCw, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { confirmProviders } from "../../lib/preflight";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FactClaim, FactSource, FactStatus, Paragraph, ScriptChapter } from "../../engine/types";
import { factCounts, factsOf, factsParams, isStale, projectSources, sourcesText, withFacts, withFactsJob } from "../../lib/facts";
import { submitProjectJob, useJob, waitForJob } from "../../lib/jobs";
import { ManualPromptDialog } from "../../components/ManualPromptDialog";
import { retranslate } from "../../lib/languages";
import { openUrl } from "../../lib/platform";
import { formatDuration, seconds } from "../../lib/time";
import { useStable } from "../../lib/useStable";
import {
  briefOf,
  chaptersFromConcept,
  conceptForScript,
  narrationOf,
  newId,
  paragraphsFrom,
  scriptOf,
  scriptWords,
  spokenSeconds,
  withScript,
  narrationWords,
} from "../../lib/wizard";
import { snapshotBefore, useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { ReaderButton, ReaderText } from "../../components/ReaderTranslation";
import { ImportScriptDialog } from "./ImportScriptDialog";
import { ManualScriptDialog } from "./ManualScriptDialog";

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
  const [manualFrom, setManualFrom] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);
  const [wholeManual, setWholeManual] = useState(false);
  const [showing, setShowing] = useState<string | null>(null);

  // Claims of each chapter, and stable handlers: typing in a paragraph renders only its chapter.
  const claimsByChapter = useMemo(() => {
    const out = new Map<string, FactClaim[]>();
    for (const claim of factsOf(project)) out.set(claim.chapter_id, [...(out.get(claim.chapter_id) ?? []), claim]);
    return out;
  }, [project.facts]);
  const checkOne = useStable((chapter: ScriptChapter) => void checkFacts([chapter]));
  const rewriteOne = useStable((index: number) => void rewriteChapter(index));
  const changeChapter = useStable((chapterId: string, change: (c: ScriptChapter) => ScriptChapter) => patchChapter(chapterId, change));
  const selectText = useStable((chapterId: string, paragraphId: string, text: string) =>
    setSelection(text ? { chapterId, paragraphId, text } : null),
  );
  const dismissOne = useStable((id: string) => dismissClaim(id));
  const openSettings = useStable(onOpenSettings);

  if (!brief.concept || !brief.topic) {
    return (
      <div className="step">
        <p className="note warn">{t("script.needConcept")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("plot")}>
            {t("wizard.steps.plot")}
          </button>
          <button className="btn primary" onClick={() => setImporting(true)} title={t("importScript.buttonHint")}>
            <FileUp size={15} />
            {t("importScript.button")}
          </button>
        </div>
        {importing && <ImportScriptDialog onClose={() => setImporting(false)} />}
      </div>
    );
  }
  const concept = brief.concept;
  const words = scriptWords(script);
  const target = narrationWords(narration);
  const writing = script.chapters.some((c) => c.job_id);
  const claims = factsOf(project);
  const checking = script.chapters.some((c) => c.facts_job_id);
  const counts = factCounts(claims);

  const chapterJob = async (chapters: ScriptChapter[], index: number, extra: Record<string, unknown> = {}) => {
    const previous = chapters[index - 1]?.paragraphs.at(-1)?.text ?? "";
    // The gist of every chapter written so far: the first sentence of each paragraph.
    const earlier = chapters.slice(0, index).map((c) => c.paragraphs.map((p) => firstSentence(p.text)).join(" "));
    return submitProjectJob("script.chapter", {
      ...extra,
      language: project.language,
      topic: brief.topic,
      narration,
      concept: conceptForScript(concept, { chapters }),
      chapter_index: index,
      previous_ending: previous,
      earlier,
    });
  };

  const writeAll = async () => {
    if (words > 0 && !window.confirm(t("script.replaceConfirm"))) return;
    if (!(await confirmProviders("llm"))) return;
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

  // Manual mode (ADR 0070): chapters are written in a web chat and pasted back one by one.
  const writeManually = () => {
    setError(null);
    if (!script.chapters.length) update((p) => withScript(p, () => ({ chapters: chaptersFromConcept(concept) })));
    setManualFrom(Math.max(0, script.chapters.findIndex((c) => !c.paragraphs.length)));
  };
  const manualAnswerJob = (index: number, job: { id: string }) =>
    update((p) =>
      withScript(p, (s) => ({
        chapters: s.chapters.map((c, i) => (i === index ? { ...c, job_id: job.id, error: null } : c)),
      })),
    );

  // The whole script in one manual request: one long answer split into the plan's chapters.
  const wholeParams = () => ({
    language: project.language,
    topic: brief.topic,
    narration,
    concept: conceptForScript(concept, { chapters: script.chapters }),
  });
  const insertWhole = async (answer: string) => {
    const job = await waitForJob((await submitProjectJob("script.full", { ...wholeParams(), manual_answer: answer })).id);
    if (job.status !== "done") throw new Error(job.error ?? job.status);
    const written = (job.result as { chapters: { paragraphs: string[] }[] }).chapters;
    if (words > 0) await snapshotBefore("script");
    update((p) =>
      withScript(p, (s) => {
        const base = s.chapters.length ? s.chapters : chaptersFromConcept(concept);
        return {
          chapters: base.map((c, i) => ({ ...c, job_id: null, error: null, paragraphs: paragraphsFrom(written[i]?.paragraphs ?? []) })),
        };
      }),
    );
  };

  // "Make paragraphs showable" (docs/script-craft.md): only by the button, one request per
  // chapter, and only the paragraphs with nothing to show are rewritten.
  const makeShowable = async () => {
    if (!(await confirmProviders("llm"))) return;
    setError(null);
    try {
      await snapshotBefore("script");
      for (const chapter of script.chapters) {
        if (!chapter.paragraphs.length) continue;
        setShowing(chapter.title);
        const texts = chapter.paragraphs.map((p) => p.text);
        const job = await waitForJob(
          (
            await submitProjectJob("script.showable", {
              language: project.language,
              context: `${concept.title}. ${concept.logline}`,
              paragraphs: texts,
            })
          ).id,
        );
        if (job.status !== "done") throw new Error(job.error ?? job.status);
        const rewrites = (job.result as { rewrites: { index: number; text: string }[] }).rewrites;
        const byId = new Map(rewrites.map((r) => [chapter.paragraphs[r.index]?.id, { text: r.text, was: texts[r.index] }]));
        // A paragraph the user edited meanwhile keeps their text.
        patchChapter(chapter.id, (c) => ({
          ...c,
          paragraphs: c.paragraphs.map((p) => {
            const r = byId.get(p.id);
            return r && p.text === r.was ? { ...p, text: r.text } : p;
          }),
        }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setShowing(null);
    }
  };

  // A translated version (ADR 0063) is not written: its chapters are translated again.
  const translation = project.translation ?? null;

  const translateAgain = async (chapterIds: string[] | null) => {
    if (!chapterIds && !window.confirm(t("langVersions.againConfirm"))) return;
    if (!chapterIds) await snapshotBefore("translate");
    update((p) => retranslate(p, chapterIds));
  };

  const rewriteChapter = async (index: number) => {
    setError(null);
    if (translation) {
      const id = script.chapters[index]?.id;
      if (id) void translateAgain([id]);
      return;
    }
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

  const checkFacts = async (chapters: ScriptChapter[]) => {
    setError(null);
    try {
      for (const chapter of chapters) {
        const params = factsParams(project, chapter, { topic: brief.topic, title: concept.title });
        if (!params) continue;
        const job = await submitProjectJob("facts.check", params);
        update((p) => withFactsJob(p, chapter.id, job.id));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const dismissClaim = (id: string) =>
    update((p) => withFacts(p, factsOf(p).map((f) => (f.id === id ? { ...f, dismissed: true } : f))));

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
        {claims.length > 0 && (
          <span className="fact-counts small" title={t("facts.countsHint")}>
            <span className="fact-ok">
              <CircleCheck size={13} /> {counts.confirmed}
            </span>
            <span className="fact-unknown">
              <CircleQuestionMark size={13} /> {counts.not_found}
            </span>
            <span className="fact-bad">
              <CircleX size={13} /> {counts.contradicts}
            </span>
          </span>
        )}
        {words > 0 && (
          <ReaderButton
            section="script"
            source={project.language}
            texts={() => script.chapters.flatMap((c) => [c.title, ...c.paragraphs.map((p) => p.text)])}
          />
        )}
        <button
          className="btn"
          disabled={writing || checking || words === 0}
          title={t("facts.checkAllHint")}
          onClick={() => void checkFacts(script.chapters)}
        >
          <ShieldCheck size={15} />
          {t("facts.checkAll")}
        </button>
        {translation ? (
          <button className="btn" disabled={writing} onClick={() => void translateAgain(null)}>
            <RefreshCw size={15} />
            {t("langVersions.again")}
          </button>
        ) : (
          <>
            <button className="btn" disabled={writing} onClick={() => setImporting(true)} title={t("importScript.buttonHint")}>
              <FileUp size={15} />
              {t("importScript.button")}
            </button>
            <button
              className="btn"
              disabled={writing || words === 0 || showing !== null}
              title={t("script.showableHint")}
              onClick={() => void makeShowable()}
            >
              {showing !== null ? <Loader2 size={15} className="spin" /> : <Clapperboard size={15} />}
              {showing !== null ? t("script.showableBusy", { chapter: showing }) : t("script.showable")}
            </button>
            <button className="btn" disabled={writing} onClick={writeManually} title={t("manualScript.buttonHint")}>
              <MessageSquareText size={15} />
              {t("manualScript.button")}
            </button>
            <button className="btn primary" disabled={writing} onClick={() => void writeAll()}>
              <Sparkles size={15} />
              {script.chapters.length ? t("script.rewriteAll") : t("script.write")}
            </button>
          </>
        )}
      </div>
      {translation && (
        <p className="note small">{t("langVersions.scriptNote", { language: t(`languages.${translation.from}`) })}</p>
      )}
      {error && <JobLine error={error} onOpenSettings={onOpenSettings} />}
      {importing && <ImportScriptDialog onClose={() => setImporting(false)} />}
      {manualFrom !== null && (
        <ManualScriptDialog
          startIndex={manualFrom}
          chapterJob={chapterJob}
          onAnswerJob={manualAnswerJob}
          onWhole={() => {
            setManualFrom(null);
            setWholeManual(true);
          }}
          onClose={() => setManualFrom(null)}
        />
      )}
      {wholeManual && (
        <ManualPromptDialog
          title={t("manualScript.wholeTitle")}
          hint={t("manualScript.wholeHint")}
          promptJob={() => submitProjectJob("script.full", { ...wholeParams(), manual: "prompt" })}
          insert={insertWhole}
          onClose={() => setWholeManual(false)}
        />
      )}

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
          claims={claimsByChapter.get(chapter.id) ?? NO_CLAIMS}
          onCheckFacts={checkOne}
          onDismissClaim={dismissOne}
          onOpenSettings={openSettings}
          translated={!!translation}
          onRewrite={rewriteOne}
          onChange={changeChapter}
          onSelect={selectText}
        />
      ))}

      <SourcesPanel sources={projectSources(project)} />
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
  /** A chapter of a translated version: "write again" translates it again. */
  translated: boolean;
  index: number;
  claims: FactClaim[];
  onCheckFacts: (chapter: ScriptChapter) => void;
  onDismissClaim: (id: string) => void;
  onOpenSettings: () => void;
  onRewrite: (index: number) => void;
  onChange: (chapterId: string, change: (c: ScriptChapter) => ScriptChapter) => void;
  onSelect: (chapterId: string, paragraphId: string, text: string) => void;
}

/** No claims: one array for all chapters, so their memoized views keep their props. */
const NO_CLAIMS: FactClaim[] = [];

const ChapterView = memo(function ChapterView({
  chapter,
  translated,
  index,
  claims,
  onCheckFacts,
  onDismissClaim,
  onOpenSettings,
  onRewrite,
  onChange: onChapterChange,
  onSelect: onChapterSelect,
}: ChapterProps) {
  const { t } = useTranslation();
  const onChange = (change: (c: ScriptChapter) => ScriptChapter) => onChapterChange(chapter.id, change);
  const onSelect = (paragraphId: string, text: string) => onChapterSelect(chapter.id, paragraphId, text);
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
        <button
          className="btn ghost icon"
          disabled={!!chapter.job_id || !!chapter.facts_job_id || words === 0}
          onClick={() => onCheckFacts(chapter)}
          title={t("facts.checkChapter")}
        >
          <ShieldCheck size={14} />
        </button>
        <button
          className="btn ghost"
          disabled={!!chapter.job_id}
          onClick={() => onRewrite(index)}
          title={translated ? t("langVersions.chapterAgainHint") : t("script.rewriteChapterHint")}
        >
          <RefreshCw size={14} />
          {translated ? t("langVersions.chapterAgain") : chapter.paragraphs.length ? t("script.rewriteChapter") : t("script.writeChapter")}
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
      <ChapterFacts chapter={chapter} claims={claims} onDismiss={onDismissClaim} onOpenSettings={onOpenSettings} />
    </section>
  );
});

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
      <ReaderText section="script" text={paragraph.text} />
      {paragraph.pending && <JobLine job={job} />}
      {paragraph.error && !paragraph.pending && <p className="error-text small">{paragraph.error}</p>}
    </div>
  );
}

const STATUS_ICON: Record<FactStatus, typeof CircleCheck> = {
  confirmed: CircleCheck,
  not_found: CircleQuestionMark,
  contradicts: CircleX,
};
const STATUS_CLASS: Record<FactStatus, string> = { confirmed: "fact-ok", not_found: "fact-unknown", contradicts: "fact-bad" };
// Problems first: what the author has to look at.
const STATUS_ORDER: Record<FactStatus, number> = { contradicts: 0, not_found: 1, confirmed: 2 };

function ChapterFacts({
  chapter,
  claims,
  onDismiss,
  onOpenSettings,
}: {
  chapter: ScriptChapter;
  claims: FactClaim[];
  onDismiss: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation();
  const job = useJob(chapter.facts_job_id);
  const shown = claims.filter((c) => !c.dismissed).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  const hidden = claims.length - shown.length;
  if (!chapter.facts_job_id && !chapter.facts_error && !claims.length && !chapter.facts_checked) return null;
  return (
    <div className="chapter-facts">
      <JobLine job={job} error={chapter.facts_error} onOpenSettings={onOpenSettings} />
      {shown.map((claim) => {
        const Icon = STATUS_ICON[claim.status];
        const stale = isStale(claim, chapter);
        return (
          <div key={claim.id} className={`fact ${STATUS_CLASS[claim.status]}`} title={claim.claim}>
            <Icon size={14} className="fact-icon" />
            <div className="grow">
              <div>
                <span className="muted small">{t(`facts.status.${claim.status}`)}</span> «{claim.quote || claim.claim}»
                {stale && <span className="faint small"> · {t("facts.stale")}</span>}
              </div>
              {claim.found && (
                <div className="small">
                  {t("facts.found")}: {claim.found}
                </div>
              )}
              {claim.sources.map((source) => (
                <button key={source.url} className="btn ghost link small fact-source" onClick={() => void openUrl(source.url)}>
                  <ExternalLink size={12} />
                  {source.title}
                </button>
              ))}
            </div>
            <button className="btn ghost icon small" title={t("facts.dismiss")} onClick={() => onDismiss(claim.id)}>
              <EyeOff size={13} />
            </button>
          </div>
        );
      })}
      {!chapter.facts_job_id && claims.length === 0 && !chapter.facts_error && <p className="faint small">{t("facts.none")}</p>}
      {hidden > 0 && <p className="faint small">{t("facts.hidden", { count: hidden })}</p>}
    </div>
  );
}

function SourcesPanel({ sources }: { sources: FactSource[] }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  if (!sources.length) return null;
  const copy = async () => {
    await navigator.clipboard.writeText(sourcesText(sources));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <section className="sources-panel">
      <div className="chapter-head">
        <strong className="grow">{t("facts.sources", { count: sources.length })}</strong>
        <button className="btn ghost small" onClick={() => void copy()}>
          <Copy size={13} />
          {copied ? t("facts.copied") : t("facts.copy")}
        </button>
      </div>
      <p className="faint small">{t("facts.sourcesHint")}</p>
      <ol className="sources-list small">
        {sources.map((source) => (
          <li key={source.url}>
            <button className="btn ghost link small" onClick={() => void openUrl(source.url)}>
              {source.title}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function firstSentence(text: string): string {
  const match = /^.*?[.!?…](\s|$)/s.exec(text.trim());
  return (match ? match[0] : text).trim();
}
