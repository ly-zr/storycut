import { describe, expect, it } from "vitest";
import { chatterbox, kokoro, kokoroLanguage, kokoroName } from "./localTts";

function wav(seconds: number): ArrayBuffer {
  const rate = 24000;
  const data = rate * 2 * seconds;
  const buffer = new ArrayBuffer(44 + data);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, data, true);
  return buffer;
}

describe("local voice servers", () => {
  it("lists nothing while disabled", async () => {
    const fail = (() => Promise.reject(new Error("no call"))) as unknown as typeof fetch;
    expect(await chatterbox(fail, () => null).voices("ru")).toEqual([]);
    expect(await kokoro(fail, () => null).voices("en")).toEqual([]);
  });

  it("speaks with Chatterbox in the project language", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      if (url.endsWith("/api/model-info")) return new Response(JSON.stringify({ loaded: true, supports_multilingual: true }));
      return new Response(wav(1));
    }) as unknown as typeof fetch;
    const audio = await chatterbox(fetchFn, () => ({ base_url: "" })).synthesize("Привет", "p:Emily.wav", 1, undefined, { language: "ru" });
    expect(audio.duration_us).toBe(1_000_000);
    const [url, init] = calls[calls.length - 1]!;
    expect(url).toBe("http://127.0.0.1:8004/tts");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ language: "ru", voice_mode: "predefined", predefined_voice_id: "Emily.wav" });
  });

  it("reads Kokoro voices of a language", async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ voices: ["af_heart", "em_alex", "zf_x"] }))) as unknown as typeof fetch;
    const voices = await kokoro(fetchFn, () => ({})).voices("es");
    expect(voices.map((v) => v.id)).toEqual(["em_alex"]);
    expect(kokoroLanguage("bf_emma")?.[1]).toBe("en-GB");
    expect(kokoroName("af_heart")).toBe("Heart");
  });
});
