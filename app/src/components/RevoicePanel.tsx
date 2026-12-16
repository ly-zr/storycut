import { Mic, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AudioAsset, Clip, Paragraph, VoiceSegment } from "../engine/types";
import { submitProjectJob, useJob } from "../lib/jobs";
import { markVoiceJob, segmentJob, segmentOfClip, spokenText, voiceContext, voiceSettingsOf } from "../lib/voice";
import { ClickableText, WordEditor } from "../screens/wizard/Pronunciation";
import { JobLine } from "../screens/wizard/JobLine";
import { useEditor } from "../state/editor";
import { useEngine } from "../state/engineStore";
import { usePronunciation } from "../state/pronunciationStore";
import { useProject } from "../state/projectStore";

/**
 * "Re-voice the fragment" (ADR 0100): the voice clip's text with clickable words to set their
 * stress or reading, the voice it was made with, and a button that voices it again. The new
 * audio replaces the clip on the timeline (lib/voice.ts withRevoicedClip).
 */
export function RevoicePanel({ clip, locked }: { clip: Clip; locked: boolean }) {
  const project = useProject((s) => s.project)!;
  const found = segmentOfClip(project, clip.id);
  const canVoice = useEngine((s) => s.client?.capabilities.voice ?? false);
  if (!found || !canVoice) return null;
  return <RevoiceFields clip={clip} paragraph={found.paragraph} segment={found.segment} locked={locked} />;
}

function RevoiceFields({ clip, paragraph, segment, locked }: { clip: Clip; paragraph: Paragraph; segment: VoiceSegment; locked: boolean }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const update = useProject((s) => s.update);
  const directory = useProject((s) => s.directory);
  const global = usePronunciation((s) => s.dictionaries[project.language]);
  const requested = useEditor((s) => s.revoicing === clip.id);
  const [open, setOpen] = useState(requested);
  const [word, setWord] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useJob(segment.job_id);
  const ref = useRef<HTMLDivElement>(null);

  // Opened from the clip's menu: show it and bring it into view.
  useEffect(() => {
    if (!requested) return;
    setOpen(true);
    ref.current?.scrollIntoView({ block: "nearest" });
    useEditor.getState().setRevoicing(null);
  }, [requested]);

  const asset = segment.asset_id ? (project.assets[segment.asset_id] as AudioAsset | undefined) : undefined;
  const madeWith = [asset?.origin.provider, asset?.origin.model].filter(Boolean).join(" · ");
  const ctx = voiceContext(project, directory ?? "", asset?.origin.url ?? null, global);
  // The fragment's own words; the dictionary entries are the paragraph's.
  const shown: Paragraph = { ...paragraph, text: segment.text };
  const spoken = spokenText(segment.text, ctx, paragraph);
  const working = Boolean(segment.job_id);

  const revoice = async () => {
    if (!directory) return;
    setError(null);
    try {
      const submitted = await submitProjectJob("voice.synthesize", segmentJob(paragraph, segment, ctx).params);
      update((p) => markVoiceJob(p, paragraph.id, submitted.id, segment.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  if (!open) {
    return (
      <button className="btn small" disabled={locked} onClick={() => setOpen(true)}>
        <Mic size={13} />
        {t("revoice.open")}
      </button>
    );
  }
  return (
    <div className="inspector-field revoice" ref={ref}>
      <div className="row">
        <strong className="small grow">{t("revoice.title")}</strong>
        <button className="btn ghost icon small" title={t("revoice.close")} onClick={() => setOpen(false)}>
          <X size={13} />
        </button>
      </div>
      {madeWith && (
        <div className="faint small">
          {t("revoice.voice")} {madeWith}
        </div>
      )}
      <span className="faint small">{t("revoice.pickWord")}</span>
      <ClickableText paragraph={shown} project={project} selected={word} onPick={setWord} />
      {word && <WordEditor word={word} paragraph={paragraph} project={project} settings={voiceSettingsOf(project)} onClose={() => setWord(null)} />}
      {spoken !== segment.text && (
        <div className="faint small" title={t("revoice.spokenHint")}>
          {t("revoice.spoken")} {spoken}
        </div>
      )}
      {segment.spoken === spoken && !working && <span className="faint small">{t("revoice.unchanged")}</span>}
      <button className="btn small primary" disabled={locked || working} onClick={() => void revoice()}>
        {working ? <span className="spinner small" /> : <Mic size={13} />}
        {working ? `${t("revoice.working")} ${Math.round((job?.progress ?? 0) * 100)}%` : t("revoice.start")}
      </button>
      <JobLine error={error ?? segment.error ?? null} />
    </div>
  );
}
