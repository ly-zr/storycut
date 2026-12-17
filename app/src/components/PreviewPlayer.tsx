import { Pause, Play, SkipBack, SplitSquareHorizontal, Focus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { EngineApi } from "../engine/api";
import type { MediaAsset, Project } from "../engine/types";
import { mixItems } from "../lib/audioMix";
import { timelineDuck } from "../lib/ducking";
import { AudioMixer } from "../lib/audioMixer";
import { stopPlayback } from "../lib/audioPlayer";
import { clipEnd, clipsAt, Compositor, sourceTime, type FrameSource } from "../lib/compositor";
import { LutCache } from "../lib/filters";
import { bareClip } from "../lib/bareClip";
import { sceneWindow } from "../lib/sceneWindow";
import { GlCompositor, type PictureCompositor } from "../lib/glCompositor";
import { drawSubtitles, hasSubtitles, loadSubtitleFonts } from "../lib/subtitles";
import { onPicturesChange } from "../motion/pictures";
import { drawGraphics, graphicClips, hasGraphics, loadMaps, loadThemeFonts, themeOf, usesMaps } from "../motion/graphics";
import { onBordersChange } from "../motion/map/history";
import { formatTimecode } from "../lib/time";
import { useEngine } from "../state/engineStore";
import { usePlayhead } from "../state/playhead";
import { useProject } from "../state/projectStore";
import { ExactPreview } from "./ExactPreview";
import { FocusPicker } from "./FocusPicker";
import { AreaEditor } from "./AreaEditor";
import { FramesEditor } from "./FramesEditor";
import { TransformFrame } from "./TransformFrame";
import { isVertical, oriented } from "../lib/frame";
import { isSoundPath, soundFile } from "../motion/sound/sound";
import { clearMediaStates, mediaFailed, mediaLoading, mediaReady } from "../lib/mediaStatus";
import { MediaStateOverlay } from "./MediaStateOverlay";

/** Preview size: a quarter of 1080p keeps 60 fps on a laptop (turned for a Short, ADR 0087). */
const PREVIEW_SIZE: [number, number] = [960, 540];
/** Graphics and subtitles are drawn over the picture at the render's size, so letters stay sharp. */
const SUBS_SIZE: [number, number] = [1920, 1080];
/** Media loaded ahead of the playhead, and how many decoded pictures are kept. */
const LOOKAHEAD_US = 20_000_000;
const KEEP_IMAGES = 40;
const KEEP_VIDEOS = 6;
/** Larger drift between the clock and a video or the voice gets corrected. */
const DRIFT_S = 0.25;

type Entry =
  | { kind: "image"; bitmap: ImageBitmap | null; failed: boolean; used: number }
  | { kind: "video"; video: HTMLVideoElement; url: string; failed: boolean; used: number };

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
    mediaLoading(path);
    return this.client.readMedia(this.directory, path, (share) => mediaLoading(path, share));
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
          mediaReady(path);
          this.onReady();
        })
        .catch((e: unknown) => {
          image.failed = true;
          mediaFailed(path, e);
        });
    } else {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      const clip: Entry = { kind: "video", video, url: "", failed: false, used: ++this.clock };
      entry = clip;
      video.addEventListener("loadeddata", () => {
        mediaReady(path);
        this.onReady();
      });
      video.addEventListener("seeked", this.onReady);
      video.addEventListener("error", () => {
        clip.failed = true;
        mediaFailed(path, video.error?.message || "video");
      });
      this.load(path)
        .then((blob) => {
          clip.url = URL.createObjectURL(blob);
          video.src = clip.url;
        })
        .catch((e: unknown) => {
          clip.failed = true;
          mediaFailed(path, e);
        });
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

  /** Loads a file again (after "Replace" or when it may have arrived since). */
  retry(path: string): void {
    const entry = this.entries.get(path);
    if (entry) this.drop(path, entry);
    clearMediaStates(path);
  }

  private drop(path: string, entry: Entry): void {
    this.entries.delete(path);
    if (entry.kind === "image") entry.bitmap?.close();
    if (entry.kind === "video") {
      entry.video.pause();
      entry.video.removeAttribute("src");
      if (entry.url) URL.revokeObjectURL(entry.url);
    }
  }

  dispose(): void {
    for (const [path, entry] of [...this.entries]) this.drop(path, entry);
  }
}

/** The preview reads light proxies when there are; the export always reads the originals. */
const previewPath = (asset: MediaAsset): string => asset.proxy_path ?? asset.path;

const trackOf = (project: Project, kind: string) => project.timeline.tracks.find((t) => t.kind === kind);

/** Canvas preview of the assembled timeline: main video track and voice-over. */
/** The player, made anew when the frame turns (a Short is 9:16): its canvases keep their size. */
export function PreviewPlayer({ inline = false }: { inline?: boolean }) {
  const resolution = useProject((s) => s.project!.settings.resolution);
  const vertical = isVertical(resolution);
  return <Player key={vertical ? "v" : "h"} inline={inline} vertical={vertical} />;
}

function Player({ inline, vertical }: { inline: boolean; vertical: boolean }) {
  const res: [number, number] = vertical ? [9, 16] : [16, 9];
  const [PREVIEW_W, PREVIEW_H] = oriented(PREVIEW_SIZE, res);
  const [SUBS_W, SUBS_H] = oriented(SUBS_SIZE, res);
  const { t } = useTranslation();
  const client = useEngine((s) => s.client);
  const project = useProject((s) => s.project)!;
  const directory = useProject((s) => s.directory)!;
  const time = usePlayhead((s) => s.time_us);
  const playing = usePlayhead((s) => s.playing);
  const seek = usePlayhead((s) => s.seek);
  const setPlaying = usePlayhead((s) => s.setPlaying);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subsRef = useRef<HTMLCanvasElement>(null);
  const subsDrawn = useRef(false);
  const compositor = useRef<PictureCompositor | null>(null);
  const cache = useRef<MediaCache | null>(null);
  const luts = useRef<LutCache | null>(null);
  const mixer = useRef<AudioMixer | null>(null);
  const clock = useRef(usePlayhead.getState().time_us);
  const projectRef = useRef(project);
  projectRef.current = project;

  const fps = project.settings.fps;
  const duration = project.timeline.duration_us;
  const main = trackOf(project, "main_video");
  const hasMedia = !!client?.readMedia;

  // "Before and after" (ADR 0117): while held, the picture is drawn without its effects.
  const [bare, setBare] = useState(false);
  const bareRef = useRef(false);
  // "This scene only" (ADR 0118): plays ~5 s around the playhead, then returns to it.
  const sceneRef = useRef<{ anchor: number; end: number } | null>(null);
  const playScene = () => {
    const at = clock.current;
    const { start, end } = sceneWindow(at, duration);
    setPlaying(false);
    sceneRef.current = { anchor: at, end };
    clock.current = start;
    seek(start);
    requestAnimationFrame(() => setPlaying(true));
  };

  const draw = useCallback((at: number) => {
    const p = projectRef.current;
    const ctx = compositor.current;
    const media = cache.current;
    if (!ctx || !media) return;
    const track = trackOf(p, "main_video");
    const shown = track && !track.hidden ? track.clips : [];
    const clips = bareRef.current ? shown.map(bareClip) : shown;
    // Load what is about to be needed.
    for (const clip of clipsAt(clips, at + LOOKAHEAD_US / 2).concat(clipsAt(clips, at + LOOKAHEAD_US))) {
      const asset = p.assets[clip.asset_id ?? ""] as MediaAsset | undefined;
      if (asset) media.ensure(asset.kind, previewPath(asset));
    }
    const lutCache = luts.current;
    ctx.draw(
      clips,
      at,
      (clip) => media.frame(p.assets[clip.asset_id ?? ""] as MediaAsset | undefined),
      lutCache ? (path) => lutCache.get(path) : undefined,
    );
    // Graphics and subtitles: a transparent canvas over the picture, cleared only when it held
    // something. Graphics lie under the subtitles, as in the render.
    const subs = subsRef.current?.getContext("2d");
    const overlays = hasSubtitles(p.timeline) || hasGraphics(p.timeline);
    if (subs && (subsDrawn.current || overlays)) {
      subs.clearRect(0, 0, SUBS_W, SUBS_H);
      drawGraphics(subs, p.timeline, p.language, at, p.settings.fps, SUBS_W, SUBS_H);
      drawSubtitles(subs, p.timeline, at, SUBS_W, SUBS_H);
      subsDrawn.current = overlays;
    }
  }, []);

  // The fonts of the subtitles and of the graphics theme (and the map data, when a map is on
  // the timeline) arrive once; the frame is drawn again.
  const theme = themeOf(project.timeline);
  const maps = usesMaps(graphicClips(project.timeline));
  useEffect(() => {
    let alive = true;
    void Promise.all([loadSubtitleFonts(), loadThemeFonts(theme), maps ? loadMaps() : null]).then(() => {
      if (alive && !usePlayhead.getState().playing) draw(clock.current);
    });
    return () => {
      alive = false;
    };
  }, [draw, theme, maps]);

  // Historical borders of maps arrive later than the frame that asked for them (ADR 0025).
  useEffect(
    () =>
      onBordersChange(() => {
        if (!usePlayhead.getState().playing) draw(clock.current);
      }),
    [draw],
  );

  // So do the pictures of graphics clips (ADR 0110).
  useEffect(
    () =>
      onPicturesChange(() => {
        if (!usePlayhead.getState().playing) draw(clock.current);
      }),
    [draw],
  );

  // Media cache and compositor live as long as the project and engine.
  useEffect(() => {
    if (!client) return;
    clearMediaStates();
    const media = new MediaCache(client, directory, () => {
      if (!usePlayhead.getState().playing) draw(clock.current);
    });
    cache.current = media;
    luts.current = new LutCache(
      (path) => (client.readMedia ? client.readMedia(directory, path) : Promise.reject(new Error("no media in this engine"))),
      () => {
        if (!usePlayhead.getState().playing) draw(clock.current);
      },
    );
    const canvas = canvasRef.current;
    if (!compositor.current && canvas) {
      // WebGL 2 where available; the canvas compositor draws the same frames otherwise.
      const gl = GlCompositor.create(canvas);
      const ctx = gl ? null : canvas.getContext("2d");
      compositor.current = gl ?? (ctx ? new Compositor(ctx) : null);
    }
    // Sounds of graphics are synthesized here; everything else is a file of the project.
    const sound = new AudioMixer((path) =>
      isSoundPath(path)
        ? soundFile(path)
        : client.readMedia
          ? client.readMedia(directory, path)
          : Promise.reject(new Error("no media in this engine")),
    );
    mixer.current = sound;
    draw(clock.current);
    return () => {
      media.dispose();
      sound.dispose();
      cache.current = null;
      luts.current = null;
      mixer.current = null;
    };
  }, [client, directory, draw]);

  /** Keeps video elements at the clock's time (their sound comes from the mixer). */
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
  }, []);

  // What sounds: rebuilt when the project changes (the mixer restarts what it scheduled).
  useEffect(() => {
    mixer.current?.setItems(mixItems(project), timelineDuck(project.timeline));
  }, [project, client, directory]);

  // Playback: the clock is the sound's (Web Audio) once it runs, performance.now() before
  // that and without sound; pictures and video elements follow it.
  useEffect(() => {
    if (!playing) {
      sync(clock.current, false);
      return;
    }
    stopPlayback();
    const sound = mixer.current;
    sound?.start();
    let frame = 0;
    let lastPush = 0;
    const startAt = clock.current >= duration ? 0 : clock.current;
    const startNow = performance.now();
    const tick = (now: number) => {
      const at = sound ? sound.now(startAt + (now - startNow) * 1000) : startAt + (now - startNow) * 1000;
      const scene = sceneRef.current;
      if (scene && at >= scene.end) {
        sceneRef.current = null;
        clock.current = scene.anchor;
        seek(scene.anchor);
        setPlaying(false);
        return;
      }
      if (at >= duration) {
        clock.current = duration;
        seek(duration);
        setPlaying(false);
        return;
      }
      clock.current = at;
      sound?.update(at);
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
      sound?.stop();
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
      usePlayhead.getState().setPlaying(false);
    },
    [],
  );

  useEffect(() => {
    bareRef.current = bare;
    if (!usePlayhead.getState().playing) draw(clock.current);
  }, [bare, draw]);

  // The backslash key holds "before" too, as in photo editors.
  useEffect(() => {
    if (inline) return;
    const typing = (e: KeyboardEvent) =>
      e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    const down = (e: KeyboardEvent) => {
      if (e.key === "\\" && !e.repeat && !typing(e)) setBare(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "\\") setBare(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    const blur = () => setBare(false);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [inline]);

  const empty = !main?.clips.length;
  const lastEnd = main?.clips.length ? clipEnd(main.clips[main.clips.length - 1]!) : 0;

  return (
    <div className={`player ${inline ? "inline" : ""}`}>
      <div className="player-stage">
        <div className={`player-frame${vertical ? " vertical" : ""}`}>
          <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} className="player-canvas" />
          <canvas ref={subsRef} width={SUBS_W} height={SUBS_H} className="player-subtitles" />
          {!inline && <TransformFrame w={PREVIEW_W} h={PREVIEW_H} />}
          {!inline && <FocusPicker w={PREVIEW_W} h={PREVIEW_H} />}
          {!inline && <FramesEditor w={PREVIEW_W} h={PREVIEW_H} />}
          {!inline && <AreaEditor w={PREVIEW_W} h={PREVIEW_H} />}
          {hasMedia && (
            <MediaStateOverlay
              time={time}
              onRetry={(path) => {
                cache.current?.retry(path);
                draw(clock.current);
              }}
            />
          )}
        </div>
        {bare && <div className="player-before muted small">{t("player.before")}</div>}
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
          onClick={() => {
            sceneRef.current = null;
            setPlaying(!playing);
          }}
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
        {!inline && !empty && (
          <button className="btn ghost icon" title={t("player.sceneOnly")} disabled={duration <= 0} onClick={playScene}>
            <Focus size={15} />
          </button>
        )}
        {!inline && !empty && (
          <button
            className={`btn ghost icon${bare ? " active" : ""}`}
            title={t("player.beforeAfter")}
            onPointerDown={() => setBare(true)}
            onPointerUp={() => setBare(false)}
            onPointerLeave={() => setBare(false)}
          >
            <SplitSquareHorizontal size={15} />
          </button>
        )}
        {!inline && !empty && <ExactPreview fps={fps} />}
      </div>
    </div>
  );
}
