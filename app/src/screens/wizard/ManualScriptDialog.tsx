import { Check, ClipboardPaste, ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Job, ScriptChapter } from "../../engine/types";
import { Modal } from "../../components/Modal";
import { waitForJob } from "../../lib/jobs";
import { MANUAL_TEXT_SERVICES, manualService } from "../../lib/manualAi";
import { openUrl } from "../../lib/platform";
import { scriptOf } from "../../lib/wizard";
import { useProject } from "../../state/projectStore";

const SERVICE_KEY = "storycut.manualTextService";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function savedService(): string {
  try {
    return localStorage.getItem(SERVICE_KEY) ?? MANUAL_TEXT_SERVICES[0]!.id;
  } catch {
    return MANUAL_TEXT_SERVICES[0]!.id;
  }
}

interface Props {
  startIndex: number;
  /** Submits script.chapter for the current chapters with extra params (manual mode). */
  chapterJob: (
    chapters: ScriptChapter[],
    index: number,
    extra: Record<string, unknown>,
  ) => Promise<Job>;
  /** Puts the job on the chapter, so its result is written in like any other answer. */
  onAnswerJob: (index: number, job: Job) => void;
  /** Switches to the whole script in one request. */
  onWhole?: () => void;
  onClose: () => void;
}

/**
 * Manual script (ADR 0070): StoryCut copies a ready prompt for one chapter and opens a web chat
 * (claude.ai, ChatGPT…) in the user's own account; the user pastes the answer back. The sites
 * are not automated: their terms forbid it.
 */
export function ManualScriptDialog({
  startIndex,
  chapterJob,
  onAnswerJob,
  onWhole,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const chapters = useProject((s) => scriptOf(s.project!).chapters);
  const [index, setIndex] = useState(startIndex);
  const [serviceId, setServiceId] = useState(savedService);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"prompt" | "insert" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const service = manualService(serviceId, MANUAL_TEXT_SERVICES);
  const previousEnding = chapters[index - 1]?.paragraphs.at(-1)?.text ?? "";

  // The prompt depends on the chapter and on the end of the previous one.
  useEffect(() => {
    let live = true;
    setPrompt(null);
    setCopied(false);
    setBusy("prompt");
    void (async () => {
      try {
        const job = await waitForJob(
          (await chapterJob(chapters, index, { manual: "prompt" })).id,
        );
        if (!live) return;
        if (job.status !== "done") throw new Error(job.error ?? job.status);
        setPrompt(
          String(
            (job.result as { manual_prompt?: string } | null)?.manual_prompt ??
              "",
          ),
        );
      } catch (e) {
        if (live) setError(message(e));
      } finally {
        if (live) setBusy(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [index, previousEnding, chapters.length]);

  const chooseService = (id: string) => {
    setServiceId(id);
    try {
      localStorage.setItem(SERVICE_KEY, id);
    } catch {
      // a per-viewer convenience only
    }
  };

  const copyAndOpen = async () => {
    if (!prompt) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      await openUrl(service.url);
    } catch (e) {
      setError(message(e));
    }
  };

  const insert = async () => {
    setError(null);
    setBusy("insert");
    try {
      const job = await chapterJob(chapters, index, { manual_answer: answer });
      onAnswerJob(index, job);
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error ?? done.status);
      setAnswer("");
      if (index + 1 < chapters.length) setIndex(index + 1);
      else onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title={t("manualScript.title")} onClose={onClose} wide>
      <div className="column">
        <p className="small">{t("manualScript.hint")}</p>
        {onWhole && (
          <div className="row">
            <button className="btn small" onClick={onWhole} title={t("manualScript.wholeButtonHint")}>
              {t("manualScript.wholeButton")}
            </button>
          </div>
        )}
        <div className="row">
          <select
            className="input grow"
            value={index}
            onChange={(e) => setIndex(Number(e.target.value))}
          >
            {chapters.map((c, i) => (
              <option key={c.id} value={i}>
                {i + 1}. {c.title} {c.paragraphs.length ? "✓" : ""}
              </option>
            ))}
          </select>
          <select
            className="input"
            value={serviceId}
            onChange={(e) => chooseService(e.target.value)}
          >
            {MANUAL_TEXT_SERVICES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            className="btn primary"
            disabled={!prompt}
            onClick={() => void copyAndOpen()}
          >
            {busy === "prompt" ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <ExternalLink size={14} />
            )}
            {t("manualScript.open", { service: service.name })}
          </button>
          {copied && (
            <span className="faint small">{t("manualScript.copied")}</span>
          )}
        </div>
        <textarea
          className="input textarea"
          readOnly
          rows={5}
          value={prompt ?? ""}
          onFocus={(e) => e.currentTarget.select()}
        />
        <label className="small">
          <ClipboardPaste size={13} /> {t("manualScript.answer")}
        </label>
        <textarea
          className="input textarea"
          rows={10}
          value={answer}
          placeholder={t("manualScript.answerPlaceholder")}
          onChange={(e) => setAnswer(e.target.value)}
        />
        <div className="row">
          <span className="faint small grow">{t("manualScript.limits")}</span>
          <button
            className="btn primary"
            disabled={!answer.trim() || !!busy}
            onClick={() => void insert()}
          >
            {busy === "insert" ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <Check size={14} />
            )}
            {index + 1 < chapters.length
              ? t("manualScript.insertNext")
              : t("manualScript.insert")}
          </button>
        </div>
        {error && <p className="note warn small pre">{error}</p>}
      </div>
    </Modal>
  );
}
