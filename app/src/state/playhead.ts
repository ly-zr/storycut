// The playhead shared by the preview and the timeline.

import { create } from "zustand";

interface PlayheadState {
  time_us: number;
  playing: boolean;
  seek: (time_us: number) => void;
  setPlaying: (playing: boolean) => void;
}

export const usePlayhead = create<PlayheadState>((set) => ({
  time_us: 0,
  playing: false,
  seek: (time_us) => set({ time_us: Math.max(0, Math.round(time_us)) }),
  setPlaying: (playing) => set({ playing }),
}));
