// One shared player for voice previews and fragments: starting a new playback stops the old one.

import { create } from "zustand";

interface PlayerState {
  /** What is playing (a paragraph, fragment or voice sample id), or null. */
  playing: string | null;
}

export const usePlayer = create<PlayerState>(() => ({ playing: null }));

const urls = new Map<string, string>();
let audio: HTMLAudioElement | null = null;
let session = 0;

/** Object URL of a project file, kept for the session so repeated plays are instant. */
export async function cachedUrl(key: string, load: () => Promise<Blob>): Promise<string> {
  let url = urls.get(key);
  if (!url) {
    url = URL.createObjectURL(await load());
    urls.set(key, url);
  }
  return url;
}

export function stopPlayback(): void {
  session++;
  audio?.pause();
  usePlayer.setState({ playing: null });
}

/** Plays tracks one after another; resolves when done or stopped. */
export async function play(id: string, tracks: { url: () => Promise<string>; pauseAfterUs?: number }[]): Promise<void> {
  stopPlayback();
  const mine = ++session;
  usePlayer.setState({ playing: id });
  try {
    for (const track of tracks) {
      const url = await track.url();
      if (mine !== session) return;
      audio ??= new Audio();
      audio.src = url;
      await new Promise<void>((resolve, reject) => {
        const el = audio!;
        el.onended = () => resolve();
        el.onpause = () => resolve();
        el.onerror = () => reject(new Error("cannot play the audio"));
        void el.play().catch(reject);
      });
      if (mine !== session) return;
      if (track.pauseAfterUs) await new Promise((r) => setTimeout(r, track.pauseAfterUs! / 1000));
    }
  } finally {
    if (mine === session) usePlayer.setState({ playing: null });
  }
}
