import { Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Concept } from "../engine/types";
import { applyExtension, insertionContext, planExtension, shortfall, type ExtendStep } from "../lib/extend";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import { formatDuration } from "../lib/time";
import { briefOf, conceptForScript, narrationOf, scriptOf } from "../lib/wizard";
import { snapshotBefore, useProject } from "../state/projectStore";
import { Modal } from "./Modal";

/** The concept the new text is written against: the chosen one with the script's chapters. */
function conceptOf(): Concept | null {
  const project = useProject.getState().project;
  if (!project) return null;
  const script = scriptOf(project);
  const base: Concept = briefOf(project).concept ?? { title: project.title, logline: "", angle: "", chapters: [] };
  const concept = conceptForScript(base, script);
  return {
    ...concept,
    title: concept.title.trim() || project.title,
    chapters: concept.chapters.map((c) => ({ title: c.title.trim() || "…", beats: c.beats })),
  };
}

/**
 * "Extend to duration" (ADR 0091): shows where the missing time goes, writes it with
 * script.extend jobs one after another, and hands the new paragraphs to be voiced.
 */
export function ExtendDialog({ onClose, onVoice }: { onClose: () => void; onVoice: (paragraphIds: string[]) => Promise<void> }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const gap = useMemo(() => shortfall(project), [project]);
  const [plan] = useState(() => planExtension(project, gap.missingS));
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chapters = scriptOf(project).chapters;

  const describe = (step: ExtendStep): string =>
    step.kind === "chapter"
      ? t("extend.stepChapter", {
          a: step.afterChapterIndex + 1,
          b: step.afterChapterIndex + 2,
          words: step.words,
        })
      : t("extend.stepParagraphs", {
          chapter: step.chapterIndex + 1,
          title: chapters[step.chapterIndex]?.title ?? "",
          count: step.count,
          words: step.words,
        });

  const run = async () => {
    setRunning(true);
    setError(null);
    const created: string[] = [];
    try {
      await snapshotBefore("script");
      for (const step of plan.steps) {
        const fresh = useProject.getState().project;
        const concept = conceptOf();
        if (!fresh || !concept) break;
        const context = insertionContext(fresh, step);
        const brief = briefOf(fresh);
        const job = await submitProjectJob("script.extend", {
          language: fresh.language,
          topic: brief.topic ?? { title: fresh.title, summary: "", hook: "" },
          narration: narrationOf(fresh),
          concept,
          words: step.words,
          ...(step.kind === "chapter"
            ? { mode: "chapter", after_chapter_index: chapters.findIndex((c) => c.id === step.afterChapterId) }
            : { mode: "paragraphs", chapter_index: scriptOf(fresh).chapters.findIndex((c) => c.id === step.chapterId), count: step.count }),
          ...context,
        });
        const finished = await waitForJob(job.id);
        if (finished.status !== "done") throw new Error(finished.error || finished.status);
        const answer = (finished.result ?? {}) as { paragraphs?: string[]; title?: string; beats?: string[] };
        let ids: string[] = [];
        useProject.getState().update((p) => {
          const out = applyExtension(p, step, { paragraphs: answer.paragraphs ?? [], title: answer.title, beats: answer.beats });
          ids = out.paragraphIds;
          return out.project;
        });
        created.push(...ids);
        setDone((n) => n + 1);
      }
      // Only the new paragraphs are voiced; the rest of the voice-over stays as it is.
      if (created.length) await onVoice(created);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (created.length) await onVoice(created).catch(() => undefined);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal title={t("extend.title")} onClose={() => !running && onClose()}>
      <p>
        {t("extend.summary", {
          voiced: formatDuration(gap.voicedS * 1_000_000),
          target: formatDuration(gap.targetS * 1_000_000),
          missing: formatDuration(gap.missingS * 1_000_000),
          words: plan.missingWords,
        })}
      </p>
      <p className="muted small">{plan.mode === "chapters" ? t("extend.modeChapters") : t("extend.modeParagraphs")}</p>
      {plan.steps.length ? (
        <ol className="extend-plan">
          {plan.steps.map((step, i) => (
            <li key={i} className={i < done ? "faint" : ""}>
              {describe(step)}
            </li>
          ))}
        </ol>
      ) : (
        <p className="note">{t("extend.nothing")}</p>
      )}
      <p className="faint small">{t("extend.finaleKept")}</p>
      {error && <p className="error-text small">{error}</p>}
      <div className="row">
        <span className="grow faint small">{running ? t("extend.progress", { done, total: plan.steps.length }) : ""}</span>
        <button className="btn" disabled={running} onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button className="btn primary" disabled={running || !plan.steps.length} onClick={() => void run()}>
          <Sparkles size={15} />
          {t("extend.run")}
        </button>
      </div>
    </Modal>
  );
}
