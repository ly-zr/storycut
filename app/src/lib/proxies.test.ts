import { describe, expect, it } from "vitest";
import type { Project } from "../engine/types";
import { applyProxies, assetsWithoutProxy } from "./proxies";

const project = {
  assets: {
    a: { id: "a", kind: "image", path: "media/a.jpg", proxy_path: null, width: 3000, height: 2000 },
    b: { id: "b", kind: "video", path: "media/b.mp4", proxy_path: "proxies/b.mp4", width: 1920, height: 1080 },
    c: { id: "c", kind: "audio", path: "generated/voice/c.mp3", proxy_path: null },
    d: { id: "d", kind: "video", path: "media/d.mp4", proxy_path: null, width: 1280, height: 720 },
  },
} as unknown as Project;

describe("proxies", () => {
  it("asks only for pictures and videos without a proxy, once", () => {
    expect(assetsWithoutProxy(project, new Set()).map((a) => a.id)).toEqual(["a", "d"]);
    expect(assetsWithoutProxy(project, new Set(["a"])).map((a) => a.id)).toEqual(["d"]);
  });

  it("writes proxy paths into the assets", () => {
    const next = applyProxies(project, { a: "proxies/a-1.jpg", d: null, gone: "proxies/x.jpg" })!;
    expect((next.assets.a as { proxy_path: string }).proxy_path).toBe("proxies/a-1.jpg");
    expect(next.assets.d).toBe(project.assets.d);
    expect(applyProxies(project, { d: null })).toBeNull();
  });
});
