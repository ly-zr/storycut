import { Check, ClipboardPaste, ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Job } from "../engine/types";
import { Modal } from "./Modal";
import { waitForJob } from "../lib/jobs";
import { MANUAL_TEXT_SERVICES, manualService } from "../lib/manualAi";
import { openUrl } from "../lib/platform";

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
  title: string;
  hint: string;
  /** Submits the job with manual: "prompt"; its result carries the prompt text. */
  promptJob: () => Promise<Job>;
  /** Submits the job with the pasted answer and waits for it; throws on failure. */
  insert: (answer: string) => Promise<void>;
  onClose: () => void;
}

/**
 * One manual request (ADR 0070): StoryCut copies a ready prompt, opens a web chat in the user's
 * own account, and the user pastes the answer back. Used for the concepts of the plot step and
 * for the whole script in one request. The sites are not automated: their terms forbid it.
 */
export function ManualPromptDialog({ title, hint, promptJob, insert, onClose }: Props) {
  const { t } = useTranslation();
  const [serviceId, setServiceId] = useState(savedService);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"prompt" | "insert" | null>("prompt");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const service = manualService(serviceId, MANUAL_TEXT_SERVICES);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const job = await waitForJob((await promptJob()).id);
        if (!live) return;
        if (job.status !== "done") throw new Error(job.error ?? job.status);
        setPrompt(String((job.result as { manual_prompt?: string } | null)?.manual_prompt ?? ""));
      } catch (e) {
        if (live) setError(message(e));
      } finally {
        if (live) setBusy(null);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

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

  const submit = async () => {
    setError(null);
    setBusy("insert");
    try {
      await insert(answer);
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="column">
        <p className="small">{hint}</p>
        <div className="row">
          <select className="input" value={serviceId} onChange={(e) => chooseService(e.target.value)}>
            {MANUAL_TEXT_SERVICES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button className="btn primary" disabled={!prompt} onClick={() => void copyAndOpen()}>
            {busy === "prompt" ? <Loader2 size={14} className="spin" /> : <ExternalLink size={14} />}
            {t("manualScript.open", { service: service.name })}
          </button>
          {copied && <span className="faint small">{t("manualScript.copied")}</span>}
        </div>
        <textarea className="input textarea" readOnly rows={5} value={prompt ?? ""} onFocus={(e) => e.currentTarget.select()} />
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
          <button className="btn primary" disabled={!answer.trim() || !!busy} onClick={() => void submit()}>
            {busy === "insert" ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
            {t("manualScript.insert")}
          </button>
        </div>
        {error && <p className="note warn small pre">{error}</p>}
      </div>
    </Modal>
  );
}
