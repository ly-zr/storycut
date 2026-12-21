import { Loader2, Undo2, Waves } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Clip, MediaAsset } from "../engine/types";
import {
  applyCinemagraph,
  CINEMAGRAPH_AREAS,
  CINEMAGRAPH_KINDS,
  CINEMAGRAPH_STRENGTHS,
  cinemagraphAsset,
  cinemagraphOf,
  cinemagraphParams,
  removeCinemagraph,
  type CinemagraphArea,
  type CinemagraphKind,
  type CinemagraphResult,
  type CinemagraphStrength,
} from "../lib/cinemagraph";
import { submitProjectJob, waitForJob } from "../lib/jobs";
import { useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";

const newId = (): string => crypto.randomUUID().replaceAll("-", "");

/** "Animated photo": clouds, water or fire of a picture move by a colour mask (ADR 0105). */
export function CinemagraphFields({ clip, locked }: { clip: Clip; locked: boolean }) {
  const { t } = useTranslation();
  const available = useEngine((s) => !!s.client?.capabilities.cinemagraph);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory);
  const [kind, setKind] = useState<CinemagraphKind>("clouds");
  const [area, setArea] = useState<CinemagraphArea>("auto");
  const [strength, setStrength] = useState<CinemagraphStrength>("medium");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mark = cinemagraphOf(clip);
  const asset = clip.asset_id ? (project.assets[clip.asset_id] as MediaAsset | undefined) : undefined;
  if (!available || !directory || (!mark && asset?.kind !== "image")) return null;
  const resolution = project.settings.resolution;

  const make = async () => {
    const params = cinemagraphParams(project, directory, clip, kind, strength, area);
    if (!params || !asset) return;
    setBusy(true);
    setError(null);
    try {
      const job = await submitProjectJob("image.cinemagraph", params);
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      const video = cinemagraphAsset(newId(), asset, done.result as unknown as CinemagraphResult);
      const { update, edit } = useProject.getState();
      if (!applyCinemagraph(useProject.getState().project!.timeline, clip.id, video, resolution, kind, strength)) {
        throw new Error(t("cinemagraph.changed"));
      }
      update((p) => ({ ...p, assets: { ...p.assets, [video.id]: video } }));
      edit("history.cinemagraph", (tl) => applyCinemagraph(tl, clip.id, video, resolution, kind, strength));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const undo = () =>
    useProject
      .getState()
      .edit("history.cinemagraphOff", (tl) => removeCinemagraph(tl, clip.id, useProject.getState().project!.assets, resolution));

  return (
    <div className="inspector-field">
      <span className="faint small">{t("cinemagraph.title")}</span>
      {mark ? (
        <>
          <p className="small">
            {t("cinemagraph.made", {
              kind: t(`cinemagraph.kinds.${mark.kind}`),
              strength: t(`cinemagraph.strengths.${mark.strength}`),
            })}
          </p>
          <button className="btn small" disabled={locked} onClick={undo}>
            <Undo2 size={13} />
            {t("cinemagraph.remove")}
          </button>
        </>
      ) : (
        <>
          <select className="select small" value={kind} disabled={busy || locked} onChange={(e) => setKind(e.target.value as CinemagraphKind)}>
            {CINEMAGRAPH_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`cinemagraph.kinds.${k}`)}
              </option>
            ))}
          </select>
          <select className="select small" value={area} disabled={busy || locked} onChange={(e) => setArea(e.target.value as CinemagraphArea)}>
            {CINEMAGRAPH_AREAS.map((a) => (
              <option key={a} value={a}>
                {t(`cinemagraph.areas.${a}`)}
              </option>
            ))}
          </select>
          <select
            className="select small"
            value={strength}
            disabled={busy || locked}
            onChange={(e) => setStrength(e.target.value as CinemagraphStrength)}
          >
            {CINEMAGRAPH_STRENGTHS.map((s) => (
              <option key={s} value={s}>
                {t(`cinemagraph.strengths.${s}`)}
              </option>
            ))}
          </select>
          <button className="btn small" disabled={busy || locked} onClick={make} title={t("cinemagraph.hint")}>
            {busy ? <Loader2 size={13} className="spin" /> : <Waves size={13} />}
            {busy ? t("cinemagraph.making") : t("cinemagraph.make")}
          </button>
        </>
      )}
      {error && <p className="note warn small">{error}</p>}
    </div>
  );
}
