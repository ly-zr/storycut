import { Check, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Topic } from "../../engine/types";
import { submitProjectJob, useJob } from "../../lib/jobs";
import { briefOf, withBrief } from "../../lib/wizard";
import { snapshotBefore, useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";
import { readerLanguage, readerTranslation, translateMissing, useReader } from "../../lib/readerTranslation";

export function DirectionStep({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t, i18n } = useTranslation();
  const project = useProject((s) => s.project)!;
  // Topics in another language than the interface: their translation shows on hover.
  const target = readerLanguage(i18n.language);
  const translateTopics = project.language !== target;
  const translatingTopics = useReader((s) => !!s.busy["topics"]);
  const update = useProject((s) => s.update);
  const brief = briefOf(project);
  const [query, setQuery] = useState(brief.query ?? "");
  const [custom, setCustom] = useState({ title: "", summary: "" });
  const [error, setError] = useState<string | null>(null);
  const job = useJob(brief.jobs?.topics);
  const busy = !!brief.jobs?.topics;
  const topics = brief.topics ?? [];

  const suggest = async (mode: "new" | "more" | "similar", similar?: Topic) => {
    setError(null);
    const q = query.trim() || similar?.title || "";
    if (!q) return;
    try {
      if (mode === "new" && topics.length) await snapshotBefore("topics");
      const submitted = await submitProjectJob("script.topics", {
        language: project.language,
        query: q,
        count: 12,
        avoid: mode === "new" ? [] : topics.map((x) => x.title),
        similar_to: similar ?? null,
        append: mode !== "new",
      });
      update((p) =>
        withBrief(p, (b) => ({
          ...b,
          query: q,
          jobs: { ...b.jobs, topics: submitted.id },
          errors: { ...b.errors, topics: undefined },
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const choose = (topic: Topic) => update((p) => withBrief(p, (b) => ({ ...b, topic })));

  return (
    <div className="step">
      <div className="row">
        <input
          className="input grow large"
          placeholder={t("direction.placeholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && void suggest("new")}
        />
        <button className="btn primary large" disabled={busy || !query.trim()} onClick={() => void suggest("new")}>
          <Sparkles size={15} />
          {t("direction.suggest")}
        </button>
      </div>
      <JobLine job={job} error={error ?? brief.errors?.topics} onOpenSettings={onOpenSettings} />

      {brief.topic && (
        <div className="chosen">
          <span className="faint">{t("direction.chosen")}</span>
          <strong>{brief.topic.title}</strong>
          {brief.topic.summary && <span className="muted">{brief.topic.summary}</span>}
        </div>
      )}

      {topics.length > 0 && (
        <>
          <div className="topic-grid">
            {topics.map((topic, i) => {
              const selected = brief.topic?.title === topic.title;
              const texts = [topic.title, topic.summary, topic.hook].filter((x) => x.trim());
              const translated = translateTopics ? texts.map((x) => readerTranslation(project, x, target)) : [];
              const tooltip = !translateTopics
                ? undefined
                : translated.every(Boolean)
                  ? translated.join("\n\n")
                  : translatingTopics
                    ? t("direction.translating")
                    : undefined;
              return (
                <div
                  key={`${i}-${topic.title}`}
                  className={`topic-card ${selected ? "selected" : ""}`}
                  title={tooltip}
                  onMouseEnter={() => {
                    if (translateTopics && !translated.every(Boolean)) {
                      void translateMissing("topics", topics.flatMap((x) => [x.title, x.summary, x.hook]), project.language, target);
                    }
                  }}
                  onClick={() => choose(topic)}
                >
                  <div className="row">
                    <strong className="grow">{topic.title}</strong>
                    {selected && <Check size={16} className="accent" />}
                  </div>
                  {topic.summary && <p>{topic.summary}</p>}
                  {topic.hook && <p className="muted">{topic.hook}</p>}
                  <div className="row">
                    <span className="richness" title={t("direction.richness")}>
                      {"●".repeat(topic.visual_richness)}
                      <span className="faint">{"●".repeat(5 - topic.visual_richness)}</span>
                    </span>
                    <span className="grow" />
                    <button
                      className="btn ghost small"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void suggest("similar", topic);
                      }}
                    >
                      {t("direction.similar")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="row">
            <button className="btn" disabled={busy || !query.trim()} onClick={() => void suggest("more")}>
              <Plus size={14} />
              {t("direction.more")}
            </button>
          </div>
        </>
      )}

      <div className="card">
        <h3>{t("direction.own")}</h3>
        <input
          className="input"
          placeholder={t("direction.ownTitle")}
          value={custom.title}
          onChange={(e) => setCustom({ ...custom, title: e.target.value })}
        />
        <textarea
          className="input textarea"
          rows={2}
          placeholder={t("direction.ownSummary")}
          value={custom.summary}
          onChange={(e) => setCustom({ ...custom, summary: e.target.value })}
        />
        <div className="row">
          <button
            className="btn"
            disabled={!custom.title.trim()}
            onClick={() => choose({ title: custom.title.trim(), summary: custom.summary.trim(), hook: "", visual_richness: 3 })}
          >
            {t("direction.useOwn")}
          </button>
        </div>
      </div>
    </div>
  );
}
