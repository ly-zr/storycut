import { Pause, Play, SkipBack } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { EngineApi } from "../engine/api";
import type { Clip, MediaAsset, Project } from "../engine/types";
import { stopPlayback } from "../lib/audioPlayer";
import { clipEnd, clipsAt, Compositor, sourceTime, type FrameSource } from "../lib/compositor";
import { formatTimecode } from "../lib/time";
import { useEngine } from "../state/engineStore";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";

/** Preview size: a quarter of 1080p keeps 60 fps on a laptop. */
const PREVIEW_W = 960;
const PREVIEW_H = 540;
/** Media loaded ahead of the playhead, and how many decoded pictures are kept. */
const LOOKAHEAD_US = 20_000_000;
const KEEP_IMAGES = 40;
const KEEP_VIDEOS = 6;
/** Larger drift between the clock and a video or the voice gets corrected. */
const DRIFT_S = 0.25;

type Entry =
  | { kind: "image"; bitmap: ImageBitmap | null; failed: boolean; used: number }
  | { kind: "video"; video: HTMLVideoElement; url: string; failed: boolean; used: number }
  | { kind: "audio"; url: string | null; failed: boolean; used: number };

/** Project media decoded for the preview, loaded lazily from the engine. */
class MediaCache {
  private entries = new Map<string, Entry>();
  private clock = 0;

  constructor(
    private readonly client: EngineApi,
    private readonly directory: string,
    private readonly onReady: () => void,
  ) {}

  private load(path: string): Promise<Blob> {
    if (!this.client.readMedia) return Promise.reject(new Error("no media in this engine"));
    return this.client.readMedia(this.directory, path);
  }

  frame(asset: MediaAsset | undefined): FrameSource | null {
    if (!asset) return null;
    const entry = this.ensure(asset.kind, previewPath(asset));
    if (entry.kind === "image" && entry.bitmap) return { image: entry.bitmap, width: entry.bitmap.width, height: entry.bitmap.height };
    if (entry.kind === "video" && entry.video.readyState >= 2) {
      return { image: entry.video, width: entry.video.videoWidth, height: entry.video.videoHeight };
    }
    return null;
  }

  video(path: string): HTMLVideoElement | null {
    const entry = this.entries.get(path);
    return entry?.kind === "video" ? entry.video : null;
  }

  audioUrl(path: string): string | null {
    const entry = this.ensure("audio", path);
    return entry.kind === "audio" ? entry.url : null;
  }

  ensure(kind: Entry["kind"], path: string): Entry {
    let entry = this.entries.get(path);
    if (entry) {
      entry.used = ++this.clock;
      return entry;
    }
    if (kind === "image") {
      const image: Entry = { kind: "image", bitmap: null, failed: false, used: ++this.clock };
      entry = image;
      this.load(path)
        .then((blob) => createImageBitmap(blob))
        .then((bitmap) => {
          if (this.entries.get(path) === image) image.bitmap = bitmap;
          else bitmap.close();
          this.onReady();
        })
        .catch(() => (image.failed = true));
    } else if (kind === "video") {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      const clip: Entry = { kind: "video", video, url: "", failed: false, used: ++this.clock };
      entry = clip;
      video.addEventListener("loadeddata", this.onReady);
      video.addEventListener("seeked", this.onReady);
      this.load(path)
        .then((blob) => {
          clip.url = URL.createObjectURL(blob);
          video.src = clip.url;
        })
        .catch(() => (clip.failed = true));
    } else {
      const audio: Entry = { kind: "audio", url: null, failed: false, used: ++this.clock };
      entry = audio;
      this.load(path)
        .then((blob) => (audio.url = URL.createObjectURL(blob)))
        .catch(() => (audio.failed = true));
    }
    this.entries.set(path, entry);
    this.evict();
    return entry;
  }

  private evict(): void {
    for (const kind of ["image", "video"] as const) {
      const own = [...this.entries].filter(([, e]) => e.kind === kind).sort((a, b) => a[1].used - b[1].used);
      const limit = kind === "image" ? KEEP_IMAGES : KEEP_VIDEOS;
      for (const [path, entry] of own.slice(0, Math.max(0, own.length - limit))) this.drop(path, entry);
    }
  }

  private drop(path: string, entry: Entry): void {
    this.entries.delete(path);
    if (entry.kind === "image") entry.bitmap?.close();
    if (entry.kind === "video") {
      entry.video.pause();
      entry.video.removeAttribute("src");
      if (entry.url) URL.revokeObjectURL(entry.url);
    }
    if (entry.kind === "audio" && entry.url) URL.revokeObjectURL(entry.url);
  }

  dispose(): void {
    for (const [path, entry] of [...this.entries]) this.drop(path, entry);
  }
}

/** The preview reads light proxies when there are; the export always reads the originals. */
const previewPath = (asset: MediaAsset): string => asset.proxy_path ?? asset.path;

const trackOf = (project: Project, kind: string) => project.timeline.tracks.find((t) => t.kind === kind);

/** Canvas preview of the assembled timeline: main video track and voice-over. */
export function PreviewPlayer({ inline = false }: { inline?: boolean }) {
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);
  const seek = usePlayhead((s) => s.seek);
  const setPlaying = usePlayhead((s) => s.setPlaying);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const compositor = useRef<Compositor | null>(null);
  const cache = useRef<MediaCache | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const voiceClip = useRef<string | null>(null);
  const clock = useRef(usePlayhead.getState().time_us);
  const projectRef = useRef(project);
  projectRef.current = project;

  const fps = project.settings.fps;
  const duration = project.timeline.duration_us;
  const main = trackOf(project, "main_video");
  const hasMedia = !!client?.readMedia;

  const draw = useCallback((at: number) => {
    const p = projectRef.current;
    const ctx = compositor.current;
    const media = cache.current;
    if (!ctx || !media) return;
    const track = trackOf(p, "main_video");
    const clips = track && !track.hidden ? track.clips : [];
    // Load what is about to be needed.
    for (const clip of clipsAt(clips, at + LOOKAHEAD_US / 2).concat(clipsAt(clips, at + LOOKAHEAD_US))) {
      const asset = p.assets[clip.asset_id ?? ""] as MediaAsset | undefined;
      if (asset) media.ensure(asset.kind, previewPath(asset));
    }
    ctx.draw(clips, at, (clip) => media.frame(p.assets[clip.asset_id ?? ""] as MediaAsset | undefined));
  }, []);

  // Media cache and compositor live as long as the project and engine.
  useEffect(() => {
    if (!client) return;
    const media = new MediaCache(client, directory, () => {
      if (!usePlayhead.getState().playing) draw(clock.current);
    });
    cache.current = media;
    const ctx = canvasRef.current?.getContext("2d");
    compositor.current = ctx ? new Compositor(ctx) : null;
    draw(clock.current);
    return () => {
      media.dispose();
      cache.current = null;
    };
  }, [client, directory, draw]);

  /** Keeps videos and the voice at the clock's time. */
  const sync = useCallback((at: number, running: boolean) => {
    const p = projectRef.current;
    const media = cache.current;
    if (!media) return;
    const track = trackOf(p, "main_video");
    for (const clip of clipsAt(track?.clips ?? [], at)) {
      const asset = p.assets[clip.asset_id ?? ""] as MediaAsset | undefined;
      const video = asset?.kind === "video" ? media.video(previewPath(asset)) : null;
      if (!video || video.readyState < 1) continue;
      // Past the end of the source the last frame holds.
      const want = Math.min(sourceTime(clip, at) / 1e6, Math.max(0, video.duration - 0.05));
      if (Math.abs(video.currentTime - want) > (running ? DRIFT_S : 0.04)) video.currentTime = want;
      if (running && video.paused && want < video.duration - 0.05) void video.play().catch(() => undefined);
      if (!running && !video.paused) video.pause();
    }

    const voice = trackOf(p, "voice");
    const el = (audio.current ??= new Audio());
    const clip: Clip | undefined = running && voice && !voice.muted ? clipsAt(voice.clips, at)[0] : undefined;
    const asset = clip ? (p.assets[clip.asset_id ?? ""] as { path: string } | undefined) : undefined;
    if (!clip || !asset) {
      if (!el.paused) el.pause();
      voiceClip.current = null;
      return;
    }
    const url = media.audioUrl(asset.path);
    // Prepare the next fragment while this one plays.
    const next = voice!.clips.find((c) => c.start_us > clip.start_us);
    const nextAsset = next ? (p.assets[next.asset_id ?? ""] as { path: string } | undefined) : undefined;
    if (nextAsset) media.audioUrl(nextAsset.path);
    if (!url) return;
    const want = sourceTime(clip, at) / 1e6;
    if (voiceClip.current !== clip.id) {
      voiceClip.current = clip.id;
      el.src = url;
      el.currentTime = want;
      void el.play().catch(() => undefined);
    } else if (Math.abs(el.currentTime - want) > DRIFT_S) {
      el.currentTime = want;
    }
    if (el.paused && !el.ended) void el.play().catch(() => undefined);
  }, []);

  // Playback: the clock runs on performance.now(); media follow it.
  useEffect(() => {
    if (!playing) {
      sync(clock.current, false);
      return;
    }
    stopPlayback();
    let frame = 0;
    let lastPush = 0;
    const startAt = clock.current >= duration ? 0 : clock.current;
    const startNow = performance.now();
    const tick = (now: number) => {
      const at = startAt + (now - startNow) * 1000;
      if (at >= duration) {
        clock.current = duration;
        seek(duration);
        setPlaying(false);
        return;
      }
      clock.current = at;
      draw(at);
      sync(at, true);
      if (now - lastPush > 100) {
        lastPush = now;
        seek(at);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      seek(clock.current);
      sync(clock.current, false);
    };
  }, [playing, duration, draw, sync, seek, setPlaying]);

  // Seeking while paused (from the slider or the timeline).
  useEffect(() => {
    if (usePlayhead.getState().playing) return;
    clock.current = time;
    draw(time);
    sync(time, false);
  }, [time, draw, sync, project]);

  useEffect(
    () => () => {
      audio.current?.pause();
      usePlayhead.getState().setPlaying(false);
    },
    [],
  );

  const empty = !main?.clips.length;
  const lastEnd = main?.clips.length ? clipEnd(main.clips[main.clips.length - 1]!) : 0;

  return (
    <div className={`player ${inline ? "inline" : ""}`}>
      <div className="player-stage">
        <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} className="player-canvas" />
        {empty && <div className="player-empty muted small">{t("player.empty")}</div>}
        {!empty && !hasMedia && <div className="player-empty muted small">{t("player.noMedia")}</div>}
      </div>
      <div className="player-controls">
        <button className="btn ghost icon" title={t("player.toStart")} onClick={() => { setPlaying(false); seek(0); }}>
          <SkipBack size={15} />
        </button>
        <button
          className="btn icon"
          title={playing ? t("player.pause") : t("player.play")}
          disabled={duration <= 0}
          onClick={() => setPlaying(!playing)}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <input
          className="player-seek grow"
          type="range"
          min={0}
          max={Math.max(duration, lastEnd, 1)}
          step={100_000}
          value={Math.min(time, Math.max(duration, 1))}
          onChange={(e) => {
            setPlaying(false);
            seek(Number(e.target.value));
          }}
        />
        <span className="timecode">
          {formatTimecode(time, fps)} / {formatTimecode(duration, fps)}
        </span>
      </div>
    </div>
  );
}
