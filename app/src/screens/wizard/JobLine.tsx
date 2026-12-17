import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Job } from "../../engine/types";
import { requireClient } from "../../state/engineStore";
import { fallbackDetails, jobMessage, workerText } from "../../lib/jobText";

/** A specific explanation for errors the user can act on, as an i18n key. */
function errorHintKey(error: string): string | null {
  if (error.includes("edge: unavailable") || error.includes("edge: bad_response")) return "voice.errors.edge";
  if (error.includes("Windows blocked a Piper module")) return "voice.errors.piperBlocked";
  if (error.includes("piper: unavailable")) return "voice.errors.piperDownload";
  if (error.includes("no media source is enabled")) return "visuals.errors.noSources";
  if (error === "nothing found") return "visuals.errors.nothing";
  if (error.includes("wikimedia: auth")) return "visuals.errors.wikimediaBlocked";
  if (/(pexels|pixabay): (quota|auth)/.test(error)) return "visuals.errors.stockLimit";
  if (error.includes("FFmpeg was not found")) return "export.errors.noFfmpeg";
  if (error.includes("is open in another program")) return "export.errors.fileOpen";
  if (error.includes("the timeline is empty")) return "export.errors.empty";
  if (error.includes("there is no voice-over on the timeline")) return "export.errors.noVoice";
  if (error.includes("the timeline has no sound")) return "export.errors.noSound";
  if (error.includes("missing file:")) return "export.errors.missingFile";
  return null;
}

const LLM_NAMES: Record<string, string> = { gemini: "Gemini", groq: "Groq", mistral: "Mistral", cerebras: "Cerebras", nvidia: "NVIDIA NIM", workers_ai: "Cloudflare Workers AI", openrouter: "OpenRouter", ollama: "Ollama" };
const LLM_KINDS = ["quota", "auth", "unavailable", "bad_response", "bad_request"];

/**
 * The providers of a failed text chain that had a key but did not answer, with the error kind:
 * "no text provider could answer: gemini: quota (HTTP 429 …); groq: no_key (…)".
 * Empty when every provider lacked a key or none was enabled.
 */
export function llmFailures(error: string): { provider: string; kind: string }[] {
  if (!error.includes("no text provider could answer:")) return [];
  const failures: { provider: string; kind: string }[] = [];
  for (const match of error.matchAll(/(?:^|[:;]\s)([a-z_]+): ([a-z_]+) \(/g)) {
    const [, provider, kind] = match;
    if (provider && kind && kind !== "no_key" && provider in LLM_NAMES) failures.push({ provider, kind });
  }
  return failures;
}

/** Progress of a running job, or the error of the last one, with a hint where to fix it. */
export function JobLine({
  job,
  error,
  onOpenSettings,
}: {
  job?: Job;
  error?: string | null;
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation();
  const errorHint = (e: string) => {
    const key = errorHintKey(e);
    return key ? t(key) : null;
  };
  if (job &&(job.status === "queued" || job.status === "running")) {
    return (
      <div className="job-line">
        <span className="spinner small" />
        <span className="grow">
          {job.status === "queued" ? t("jobs.status.queued") : (job.message && jobMessage(job.message, t)) || t("jobs.status.running")}
          {job.worker && (
            <span className="faint" title={fallbackDetails(job) || undefined}>
              {" "}
              · {workerText(job, t)}
            </span>
          )}
        </span>
        <button className="btn ghost icon" title={t("jobs.cancel")} onClick={() => void requireClient().cancelJob(job.id)}>
          <X size={14} />
        </button>
      </div>
    );
  }
  if (!error || error === "cancelled") return null;
  const failures = llmFailures(error);
  const noProvider = !failures.length && (error.includes("no text provider") || error.includes("no_key"));
  const reasons = failures
    .map(({ provider, kind }) =>
      t(`wizard.llmReason.${LLM_KINDS.includes(kind) ? kind : "other"}`, { name: LLM_NAMES[provider] ?? provider }),
    )
    .join("; ");
  const message = failures.length
    ? t("wizard.llmFailed", { reasons })
    : noProvider
      ? t("wizard.noProvider")
      : (errorHint(error) ?? t("wizard.failed"));
  return (
    <div className="job-line error">
      <span className="grow">{message}</span>
      {(noProvider || failures.length > 0) && onOpenSettings && (
        <button className="btn" onClick={onOpenSettings}>
          {t("wizard.openSettings")}
        </button>
      )}
      <details>
        <summary>{t("wizard.details")}</summary>
        <pre>{error}</pre>
      </details>
    </div>
  );
}
