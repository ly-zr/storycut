import { Check, ExternalLink, Sparkles } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip } from "../engine/types";
import { submitProjectJob } from "../lib/jobs";
import { downloadRequest, markMusicJob, musicMarkOf, musicOf } from "../lib/music";
import { openUrl } from "../lib/platform";
import { formatDuration } from "../lib/time";
import { scriptOf } from "../lib/wizard";
import { useProject } from "../state/projectStore";
import { canGenerateMusic, generateFor, useAutoMusic } from "./AutoMusic";

/** Another piece for a music clip laid by chapter (ADR 0033): the chapter's other candidates. */
export function MusicChoice({ clip }: { clip: Clip }) {
  const { t } = useTranslation();
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const update = useProject((s) => s.update);
  const [error, setError] = useState<string | null>(null);
  const mark = musicMarkOf(clip);
  const chapter = mark ? scriptOf(project).chapters.find((c) => c.id === mark.chapter_id) : undefined;
  if (!mark || !chapter) return null;
  const music = musicOf(chapter);
  const slot = Math.max(0, music.tracks.findIndex((tr) => tr.asset_id === clip.asset_id));
  const current = music.tracks[slot]?.candidate_id;
  const busy = !!music.job_id;

  const choose = async (index: number) => {
    if (!directory) return;
    setError(null);
    try {
      const job = await submitProjectJob("music.download", downloadRequest(directory, music.candidates[index]!, slot));
      update((p) => markMusicJob(p, [chapter.id], job.id));
      // Laid again when the piece is downloaded.
      useAutoMusic.getState().set({ waiting: true, report: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const make = async () => {
    if (!directory) return;
    setError(null);
    try {
      await generateFor(chapter, directory);
      useAutoMusic.getState().set({ waiting: true, report: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="inspector-field">
      <span className="faint small">
        {t("music.chapterOf", {
          title: chapter.title,
          mood: music.mood ? t(`music.moods.${music.mood}`) : "—",
        })}
      </span>
      {busy && <span className="faint small">{t("music.searching")}</span>}
      {music.candidates.map((candidate, index) => (
        <div key={candidate.id} className="row small" title={(candidate.tags ?? []).join(", ")}>
          <button
            className={`btn small ${candidate.id === current ? "primary" : ""}`}
            disabled={busy || candidate.id === current}
            title={t("music.use")}
            onClick={() => void choose(index)}
          >
            {candidate.id === current ? <Check size={12} /> : index + 1}
          </button>
          <span className="grow">
            {candidate.title}
            <span className="faint">
              {" · "}
              {[candidate.author, candidate.license, candidate.duration_us ? formatDuration(candidate.duration_us) : ""].filter(Boolean).join(" · ")}
            </span>
          </span>
          {candidate.page_url && (
            <button className="btn ghost icon small" title={t("visuals.openPage")} onClick={() => void openUrl(candidate.page_url)}>
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      ))}
      {canGenerateMusic() && (
        <button className="btn small" disabled={busy || !directory} title={t("music.generateHint")} onClick={() => void make()}>
          <Sparkles size={12} />
          {t("music.generateOne")}
        </button>
      )}
      {error && <p className="note warn small">{error}</p>}
    </div>
  );
}
