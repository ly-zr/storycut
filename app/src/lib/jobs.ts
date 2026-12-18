import { useEffect } from "react";
import { create } from "zustand";
import type { AutoStress, Job } from "../engine/types";
import { setBordersSource, type BordersSnapshot } from "../motion/map/history";
import { setPictureSource } from "../motion/pictures";
import { requireClient, useEngine } from "../state/engineStore";
import { useProject } from "../state/projectStore";
import { autoStressOn, uncheckedWords, withStressAnswer } from "./stress";
import { applyJobs } from "./wizard";
import { learnRate, withVoiceRate } from "./voiceRate";

/** Submits a job for the open project and puts it into the job list right away. */
export async function submitProjectJob(kind: string, params: Record<string, unknown>): Promise<Job> {
  const project = useProject.getState().project;
  const job = await requireClient().submitJob(kind, params, project?.id);
  useEngine.getState().upsertJob(job);
  return job;
}

export const useJob = (id: string | null | undefined): Job | undefined =>
  useEngine((s) => (id ? s.jobs[id] : undefined));

/** Writes results of finished jobs into the open project, whichever screen is shown. */
export function useApplyJobResults(): void {
  const jobs = useEngine((s) => s.jobs);
  const project = useProject((s) => s.project);
  useEffect(() => {
    if (!project) return;
    const next = applyJobs(project, jobs);
    if (next) useProject.getState().update(() => next);
  }, [jobs, project]);
}

/**
 * Keeps the narration's speech rate equal to the narrator's real rate (lib/voiceRate.ts), so
 * the script's target length follows the chosen voice and speed, and learns the rate of the
 * voice from the project's voice-over.
 */
export function useVoiceRate(): void {
  const project = useProject((s) => s.project);
  useEffect(() => {
    if (!project) return;
    learnRate(project);
    const next = withVoiceRate(project);
    if (next !== project) useProject.getState().update((p) => withVoiceRate(p));
  }, [project]);
}

/** Resolves when a job is done, failed or cancelled (from the live job list). */
export function waitForJob(id: string): Promise<Job> {
  return new Promise((resolve) => {
    const settled = (job: Job | undefined) => job && ["done", "failed", "cancelled"].includes(job.status);
    const now = useEngine.getState().jobs[id];
    if (settled(now)) return resolve(now!);
    const stop = useEngine.subscribe((state) => {
      const job = state.jobs[id];
      if (settled(job)) {
        stop();
        resolve(job!);
      }
    });
  });
}

/**
 * Historical borders of maps come from the open project (ADR 0025): the snapshot file if the
 * project has it, otherwise a maps.borders job fetches it first.
 */
export function useBordersSource(): void {
  const client = useEngine((s) => s.client);
  const directory = useProject((s) => s.directory);
  useEffect(() => {
    if (!client?.readMedia || !directory) {
      setBordersSource(null);
      setPictureSource(null);
      return;
    }
    const readMedia = client.readMedia.bind(client);
    // Pictures inside graphics clips (ADR 0110) come from the same project files.
    setPictureSource((path) => readMedia(directory, path));
    const read = async (path: string): Promise<BordersSnapshot> => JSON.parse(await (await readMedia(directory, path)).text()) as BordersSnapshot;
    setBordersSource(async (req) => {
      try {
        return await read(req.path);
      } catch {
        // Not in the project yet: fetched below.
      }
      const job = await submitProjectJob("maps.borders", { directory, path: req.path, area: req.area, dates: req.dates });
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      return read(req.path);
    });
  }, [client, directory]);
}

interface StressJobState {
  /** The running pronunciation.stress job, if any. */
  jobId: string | null;
  error: string | null;
}

export const useStressJob = create<StressJobState>(() => ({ jobId: null, error: null }));

let stressRun: Promise<void> | null = null;

/**
 * Looks up the script's new words for automatic stress (ADR 0041) and keeps the answer in the
 * project. Does nothing when automatic stress is off or every word is known; a second call
 * while one runs waits for it. A failure is kept in useStressJob, not thrown: voicing goes on
 * without the marks.
 */
export function checkStress(): Promise<void> {
  stressRun ??= (async () => {
    const project = useProject.getState().project;
    if (!project || !autoStressOn(project)) return;
    const words = uncheckedWords(project);
    if (!words.length) return;
    useStressJob.setState({ error: null });
    try {
      const job = await submitProjectJob("pronunciation.stress", { language: project.language, words });
      useStressJob.setState({ jobId: job.id });
      const done = await waitForJob(job.id);
      if (done.status !== "done") throw new Error(done.error || done.status);
      useProject.getState().update((p) => withStressAnswer(p, (done.result ?? {}) as Partial<AutoStress>));
    } catch (e) {
      useStressJob.setState({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      useStressJob.setState({ jobId: null });
    }
  })().finally(() => {
    stressRun = null;
  });
  return stressRun;
}
