import { AudioLines, Film, Gauge, MicOff, Sparkles, Zap } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { Project } from "../engine/types";
import { split } from "../lib/edit";
import { newId } from "../lib/editorActions";
import { replaceable } from "../lib/library";
import { closeSilence, voiceClipsIn, type PaceIssue, type PaceIssueKind } from "../lib/paceMap";
import { formatDuration } from "../lib/time";
import { useEditor } from "../state/editor";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

export const PACE_ICONS: Record<PaceIssueKind, ReactNode> = {
  no_hook: <Zap size={14} />,
  long_shot: <Film size={14} />,
  dense_speech: <AudioLines size={14} />,
  silence: <MicOff size={14} />,
  no_accents: <Sparkles size={14} />,
};

export interface PaceActions {
  /** Shows the graphics of the media library (a chapter without accents). */
  openGraphics: () => void;
}

const seek = (us: number) => {
  usePlayhead.getState().setPlaying(false);
  usePlayhead.getState().seek(us);
};

/** Splits the long shot in the middle and opens "Replace" for its second half. */
function splitShot(issue: PaceIssue): boolean {
  const { project, edit } = useProject.getState();
  if (!project || !issue.clip_id) return false;
  const mid = Math.round((issue.start_us + issue.end_us) / 2);
  let created: string | null = null;
  const ok = edit("history.split", (tl) => {
    const result = split(tl, mid, new Set([issue.clip_id!]), newId);
    created = result?.created[0] ?? null;
    return result?.timeline ?? null;
  });
  if (!ok || !created) return false;
  const after = useProject.getState().project!;
  useEditor.getState().select([created]);
  seek(mid);
  if (replaceable(after, created)) useEditor.getState().setReplacing(created);
  return true;
}

/** What an issue says and the fix it offers. */
export function PaceIssueCard({ issue, actions, onDone }: { issue: PaceIssue; actions: PaceActions; onDone?: () => void }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const project = useProject((s) => s.project);
  const seconds = Math.round((issue.end_us - issue.start_us) / 1e6);
  const fix = (): { label: string; run: () => boolean } | null => {
    switch (issue.kind) {
      case "long_shot":
        return { label: t("pace.fix.long_shot"), run: () => splitShot(issue) };
      case "silence":
        return {
          label: t("pace.fix.silence"),
          run: () => {
            const ok = useProject.getState().edit("history.closeSilence", (tl) => closeSilence(tl, issue));
            if (ok) seek(issue.start_us);
            return ok;
          },
        };
      case "dense_speech":
        return {
          label: t("pace.fix.dense_speech"),
          run: () => {
            if (!project) return false;
            useEditor.getState().select(voiceClipsIn(project.timeline, issue).map((c) => c.id));
            seek(issue.start_us);
            return true;
          },
        };
      case "no_accents":
        return {
          label: t("pace.fix.no_accents"),
          run: () => {
            seek(issue.start_us);
            actions.openGraphics();
            return true;
          },
        };
      default:
        return null;
    }
  };
  const action = fix();
  return (
    <div className="pace-card">
      <div className="row pace-card-title">
        <span className={`pace-icon pace-${issue.kind}`}>{PACE_ICONS[issue.kind]}</span>
        <span className="grow">{t(`pace.kind.${issue.kind}`)}</span>
        <span className="faint small mono">{formatDuration(issue.start_us)}</span>
      </div>
      <p className="small muted">
        {t(`pace.why.${issue.kind}`, { seconds, wpm: issue.wpm, target: issue.target, chapter: issue.label })}
      </p>
      <p className="small faint">{t(`pace.hint.${issue.kind}`)}</p>
      {failed && <p className="small error-text">{t(`pace.failed.${issue.kind}`, { defaultValue: t("pace.failed.generic") })}</p>}
      <div className="row">
        <button
          className="btn small"
          onClick={() => {
            seek(issue.start_us);
            onDone?.();
          }}
        >
          {t("pace.goTo")}
        </button>
        {action && (
          <button
            className="btn small primary"
            onClick={() => {
              if (action.run()) onDone?.();
              else setFailed(true);
            }}
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

/** A card of one issue at a screen point (a click on the pace band of the timeline). */
export function PacePopover({ issue, x, y, actions, onClose }: { issue: PaceIssue; x: number; y: number; actions: PaceActions; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPlace({ left: Math.max(4, Math.min(x, window.innerWidth - width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - height - 4)) });
  }, [x, y]);
  useEffect(() => {
    const away = (e: Event) => {
      if (!(e.target instanceof Node) || !box.current?.contains(e.target)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", away, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose]);
  return (
    <div className="context-menu pace-popover" ref={box} style={place}>
      <PaceIssueCard issue={issue} actions={actions} onDone={onClose} />
    </div>
  );
}

/** Every issue of the project, as a list. */
export function PaceList({ issues, actions, onDone }: { issues: PaceIssue[]; actions: PaceActions; onDone: () => void }) {
  const { t } = useTranslation();
  if (!issues.length) {
    return (
      <div className="panel-empty">
        <Gauge size={18} /> {t("pace.none")}
      </div>
    );
  }
  return (
    <div className="pace-list">
      <p className="small muted">{t("pace.intro")}</p>
      {issues.map((issue) => (
        <PaceIssueCard key={issue.id} issue={issue} actions={actions} onDone={onDone} />
      ))}
    </div>
  );
}

/** Counts of issues by kind, for the toolbar button's hint. */
export function paceSummary(project: Project | null, issues: PaceIssue[], t: TFunction): string {
  if (!project) return "";
  const counts = new Map<PaceIssueKind, number>();
  for (const i of issues) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  return [...counts].map(([kind, n]) => `${t(`pace.kind.${kind}`)}: ${n}`).join("\n") || t("pace.none");
}
