import { Check, Combine, MessageSquareText, Plus, Sparkles, Trash2, Wand2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Concept } from "../../engine/types";
import { submitProjectJob, useJob, waitForJob } from "../../lib/jobs";
import { ManualPromptDialog } from "../../components/ManualPromptDialog";
import { briefOf, narrationOf, withBrief } from "../../lib/wizard";
import { snapshotBefore, useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { ReaderButton, ReaderText } from "../../components/ReaderTranslation";

const outlineText = (c: Concept["chapters"][number]) => (c.beats.length ? `${c.title} — ${c.beats.join("; ")}` : c.title);

export function PlotStep({ onOpenSettings, onGoTo }: { onOpenSettings: () => void; onGoTo: (step: "direction") => void }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const brief = briefOf(project);
  const [marked, setMarked] = useState<number[]>([]);
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const conceptsJob = useJob(brief.jobs?.concepts);
  const conceptJob = useJob(brief.jobs?.concept);
  const concepts = brief.concepts ?? [];

  if (!brief.topic) {
    return (
      <div className="step">
        <p className="note warn">{t("plot.needTopic")}</p>
        <div className="row">
          <button className="btn" onClick={() => onGoTo("direction")}>
            {t("wizard.steps.direction")}
          </button>
        </div>
      </div>
    );
  }

  const base = () => ({ language: project.language, topic: brief.topic, narration: narrationOf(project) });

  const run = async (purpose: "concepts" | "concept", kind: string, params: Record<string, unknown>) => {
    setError(null);
    try {
      if (purpose === "concepts" && concepts.length) await snapshotBefore("concepts");
      const job = await submitProjectJob(kind, { ...base(), ...params });
      update((p) =>
        withBrief(p, (b) => ({ ...b, jobs: { ...b.jobs, [purpose]: job.id }, errors: { ...b.errors, [purpose]: undefined } })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Manual mode: the concepts prompt goes to the user's own web chat, the answer is pasted back.
  const insertManual = async (answer: string) => {
    if (concepts.length) await snapshotBefore("concepts");
    const job = await submitProjectJob("script.concepts", { ...base(), count: 5, manual_answer: answer });
    update((p) => withBrief(p, (b) => ({ ...b, jobs: { ...b.jobs, concepts: job.id }, errors: { ...b.errors, concepts: undefined } })));
    const done = await waitForJob(job.id);
    if (done.status !== "done") throw new Error(done.error ?? done.status);
  };

  const choose = (concept: Concept) => update((p) => withBrief(p, (b) => ({ ...b, concept: structuredClone(concept) })));
  const toggleMark = (i: number) =>
    setMarked((m) => (m.includes(i) ? m.filter((x) => x !== i) : [...m, i].slice(-2)));

  return (
    <div className="step">
      <p className="muted">
        {t("plot.topic")}: <strong>{brief.topic.title}</strong>
      </p>
      <div className="row">
        <button className="btn primary" disabled={!!brief.jobs?.concepts} onClick={() => void run("concepts", "script.concepts", { count: 5 })}>
          <Sparkles size={15} />
          {concepts.length ? t("plot.regenerate") : t("plot.generate")}
        </button>
        <button className="btn" disabled={!!brief.jobs?.concepts} onClick={() => setManual(true)} title={t("plot.manualHint")}>
          <MessageSquareText size={15} />
          {t("manualScript.button")}
        </button>
        {marked.length === 2 && (
          <button
            className="btn"
            disabled={!!brief.jobs?.concept}
            onClick={() => void run("concept", "script.merge_concepts", { concepts: marked.map((i) => concepts[i]) })}
          >
            <Combine size={15} />
            {t("plot.merge")}
          </button>
        )}
        {concepts.length > 1 && <span className="faint small">{t("plot.mergeHint")}</span>}
        {concepts.length > 0 && (
          <ReaderButton
            section="plot"
            source={project.language}
            texts={() => concepts.flatMap((c) => [c.title, c.logline, c.angle, ...c.chapters.map(outlineText)])}
          />
        )}
      </div>
      <JobLine job={conceptsJob} error={error ?? brief.errors?.concepts} onOpenSettings={onOpenSettings} />
      {manual && (
        <ManualPromptDialog
          title={t("plot.manualTitle")}
          hint={t("plot.manualDialogHint")}
          promptJob={() => submitProjectJob("script.concepts", { ...base(), count: 5, manual: "prompt" })}
          insert={insertManual}
          onClose={() => setManual(false)}
        />
      )}

      <div className="concept-list">
        {concepts.map((concept, i) => {
          const selected = brief.concept?.title === concept.title;
          return (
            <div key={`${i}-${concept.title}`} className={`concept-card ${selected ? "selected" : ""}`}>
              <div className="row">
                <input type="checkbox" checked={marked.includes(i)} onChange={() => toggleMark(i)} title={t("plot.markForMerge")} />
                <strong className="grow">{concept.title}</strong>
                <button className={`btn ${selected ? "" : "primary"}`} onClick={() => choose(concept)}>
                  {selected && <Check size={14} />}
                  {selected ? t("plot.chosen") : t("plot.choose")}
                </button>
              </div>
              <ReaderText section="plot" text={concept.title} />
              <p>{concept.logline}</p>
              <ReaderText section="plot" text={concept.logline} />
              {concept.angle && <p className="muted">{concept.angle}</p>}
              {concept.angle && <ReaderText section="plot" text={concept.angle} />}
              <ol className="chapter-outline">
                {concept.chapters.map((c, j) => (
                  <li key={j}>
                    <span>{c.title}</span>
                    {c.beats.length > 0 && <span className="faint"> — {c.beats.join("; ")}</span>}
                    <ReaderText section="plot" text={outlineText(c)} />
                  </li>
                ))}
              </ol>
            </div>
          );
        })}
      </div>

      {brief.concept && (
        <div className="card">
          <h3>{t("plot.editor")}</h3>
          <ConceptEditor concept={brief.concept} onChange={(concept) => update((p) => withBrief(p, (b) => ({ ...b, concept })))} />
          <div className="row">
            <Wand2 size={15} className="faint" />
            <input
              className="input grow"
              placeholder={t("plot.refinePlaceholder")}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
            <button
              className="btn"
              disabled={!instruction.trim() || !!brief.jobs?.concept}
              onClick={() =>
                void run("concept", "script.refine_concept", { concept: brief.concept, instruction: instruction.trim() }).then(() =>
                  setInstruction(""),
                )
              }
            >
              {t("plot.refine")}
            </button>
          </div>
          <JobLine job={conceptJob} error={brief.errors?.concept} onOpenSettings={onOpenSettings} />
        </div>
      )}
    </div>
  );
}

function ConceptEditor({ concept, onChange }: { concept: Concept; onChange: (c: Concept) => void }) {
  const { t } = useTranslation();
  const setChapter = (index: number, change: Partial<Concept["chapters"][number]>) =>
    onChange({ ...concept, chapters: concept.chapters.map((c, i) => (i === index ? { ...c, ...change } : c)) });

  return (
    <div className="concept-editor">
      <label className="field">
        <span>{t("plot.title")}</span>
        <input className="input" value={concept.title} onChange={(e) => onChange({ ...concept, title: e.target.value })} />
      </label>
      <label className="field">
        <span>{t("plot.logline")}</span>
        <textarea className="input textarea" rows={2} value={concept.logline} onChange={(e) => onChange({ ...concept, logline: e.target.value })} />
      </label>
      <label className="field">
        <span>{t("plot.angle")}</span>
        <textarea className="input textarea" rows={2} value={concept.angle} onChange={(e) => onChange({ ...concept, angle: e.target.value })} />
      </label>
      <span className="muted">{t("plot.chapters")}</span>
      {concept.chapters.map((chapter, i) => (
        <div className="chapter-edit" key={i}>
          <span className="step-num">{i + 1}</span>
          <div className="grow column">
            <input className="input" value={chapter.title} onChange={(e) => setChapter(i, { title: e.target.value })} />
            <textarea
              className="input textarea"
              rows={Math.max(2, chapter.beats.length)}
              placeholder={t("plot.beatsPlaceholder")}
              value={chapter.beats.join("\n")}
              onChange={(e) => setChapter(i, { beats: e.target.value.split("\n") })}
              onBlur={() => setChapter(i, { beats: chapter.beats.map((b) => b.trim()).filter(Boolean) })}
            />
          </div>
          <button
            className="btn ghost icon"
            disabled={concept.chapters.length <= 1}
            title={t("plot.removeChapter")}
            onClick={() => onChange({ ...concept, chapters: concept.chapters.filter((_, j) => j !== i) })}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <div className="row">
        <button className="btn" onClick={() => onChange({ ...concept, chapters: [...concept.chapters, { title: t("plot.newChapter"), beats: [] }] })}>
          <Plus size={14} />
          {t("plot.addChapter")}
        </button>
      </div>
    </div>
  );
}
