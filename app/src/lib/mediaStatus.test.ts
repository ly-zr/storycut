import { describe, expect, it, vi } from "vitest";
import type { TFunction } from "i18next";
import { clearMediaStates, mediaFailed, mediaLoading, mediaReady, mediaState, mediaStateText, mediaStatesVersion, onMediaStates } from "./mediaStatus";

const t = ((key: string, o?: { percent?: number }) => (o?.percent !== undefined ? `${key}:${o.percent}` : key)) as unknown as TFunction;

describe("media states (ADR 0091)", () => {
  it("say loading with its share, not loaded, or nothing once ready", () => {
    clearMediaStates();
    expect(mediaStateText(mediaState("a.jpg"), t)).toBeNull();
    mediaLoading("a.jpg");
    expect(mediaStateText(mediaState("a.jpg"), t)).toBe("media.loading");
    mediaLoading("a.jpg", 0.426);
    expect(mediaStateText(mediaState("a.jpg"), t)).toBe("media.loadingShare:43");
    mediaFailed("a.jpg", new Error("404"));
    expect(mediaState("a.jpg")).toEqual({ state: "failed", error: "404" });
    expect(mediaStateText(mediaState("a.jpg"), t)).toBe("media.notLoaded");
    mediaReady("a.jpg");
    expect(mediaStateText(mediaState("a.jpg"), t)).toBeNull();
    clearMediaStates("a.jpg");
    expect(mediaState("a.jpg")).toBeUndefined();
  });

  it("tell listeners once for many changes, and not for the same state", async () => {
    clearMediaStates();
    await new Promise((r) => setTimeout(r, 20));
    const heard = vi.fn();
    const off = onMediaStates(heard);
    const v = mediaStatesVersion();
    mediaLoading("b.mp4", 0.1);
    mediaLoading("b.mp4", 0.2);
    mediaLoading("b.mp4", 0.2);
    expect(mediaStatesVersion()).toBe(v + 2);
    await new Promise((r) => setTimeout(r, 40));
    expect(heard).toHaveBeenCalledTimes(1);
    off();
  });
});
