import { describe, expect, it } from "vitest";
import type { VoiceProviderId } from "../../engine/types";
import type { JobContext } from "../jobQueue";
import { displayName, isEdgeBrowser, rateOf, secMsGec, splitBytes, ssml, wavDurationUs, type TtsProvider } from "../providers/tts";
import { MemoryStore } from "../storage";
import { SequenceMatcher } from "./difflib";
import { alignWords, normalize, voiceHandlers } from "./voice";

describe("difflib port", () => {
  it("gives Python's opcodes", () => {
    // difflib.SequenceMatcher(None, "a b c d e".split(), "a x c e f".split(), autojunk=False).get_opcodes()
    expect(new SequenceMatcher("a b c d e".split(" "), "a x c e f".split(" ")).opcodes()).toEqual([
      ["equal", 0, 1, 0, 1],
      ["replace", 1, 2, 1, 2],
      ["equal", 2, 3, 2, 3],
      ["delete", 3, 4, 3, 3],
      ["equal", 4, 5, 3, 4],
      ["insert", 5, 5, 4, 5],
    ]);
  });
});

describe("word alignment", () => {
  it("normalizes words like the Python engine", () => {
    expect(normalize("Ёлка,")).toBe("елка");
    expect(normalize("don't_")).toBe("dont");
  });

  it("keeps the script's words and interpolates unheard ones", () => {
    const heard = [
      { text: "In", start_us: 0, end_us: 200_000 },
      { text: "fourteen", start_us: 200_000, end_us: 600_000 },
      { text: "fifty-three", start_us: 600_000, end_us: 1_000_000 },
      { text: "the", start_us: 1_000_000, end_us: 1_100_000 },
      { text: "city", start_us: 1_100_000, end_us: 1_500_000 },
    ];
    const [words, match] = alignWords("In 1453 the city fell.", heard);
    expect(words.map((w) => w.text)).toEqual(["In", "1453", "the", "city", "fell."]);
    expect(words[1]).toEqual({ text: "1453", start_us: 200_000, end_us: 1_000_000 });
    expect(words[4]).toEqual({ text: "fell.", start_us: 1_500_000, end_us: 1_500_000 });
    expect(match).toBeCloseTo(0.6);
  });
});

describe("Edge TTS", () => {
  it("computes the Sec-MS-GEC v2 token like edge-tts 7.4.2", async () => {
    // Values of edge_tts.drm.generate_sec_ms_gec_v2 for the same Unix times.
    expect(await secMsGec(0)).toBe(
      "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6",
    );
    expect(await secMsGec(1_800_000_000_500)).toBe(
      "99E54519B490BE5C-E162DB0977FBDCB9B86DD8148BF1BCDC3C0303176CE39852A42B415935C20654",
    );
    expect(await secMsGec(2_000_000_000_000)).toBe(
      "2D62557F1142BC5D-FD9C30C68FF194A5EE6B45FEFC5E2BA1D1239F88A90569AB55CFFFAA7799F40E",
    );
    // Rounded down to five minutes: the same token for the whole window.
    const token = "DF50052DC716B05A-369E82618095A6A9405C2157F9F5D262C1E5E2EEA4E0D0451A1CC03FE1B9999B";
    expect(await secMsGec(1_796_515_200_000)).toBe(token);
    expect(await secMsGec(1_796_515_499_900)).toBe(token);
  });

  it("tells Microsoft Edge from other browsers by the User-Agent", () => {
    const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    expect(isEdgeBrowser(`${chrome} Edg/143.0.0.0`)).toBe(true);
    expect(isEdgeBrowser(chrome)).toBe(false);
    expect(isEdgeBrowser("")).toBe(false);
  });

  it("builds SSML with the long voice name, rate and escaped text", () => {
    const text = ssml("Tom & <Jerry>", "ru-RU-DmitryNeural", 1.15);
    expect(text).toContain("Microsoft Server Speech Text to Speech Voice (ru-RU, DmitryNeural)");
    expect(text).toContain("rate='+15%'");
    expect(text).toContain("Tom &amp; &lt;Jerry&gt;");
    expect(rateOf(0.9)).toBe("-10%");
    expect(displayName("en-US-AvaMultilingualNeural", "en-US")).toBe("Ava · multilingual (en-US)");
  });

  it("splits long text at spaces under the byte limit", () => {
    const parts = splitBytes("ааа ббб ввв", 8);
    expect(parts).toEqual(["ааа", "ббб", "ввв"]);
  });
});

describe("Piper audio", () => {
  it("reads the duration of a WAV file", () => {
    const rate = 22050;
    const samples = rate / 2;
    const buffer = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buffer);
    const ascii = (offset: number, s: string) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    ascii(0, "RIFF");
    view.setUint32(4, 36 + samples * 2, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    ascii(36, "data");
    view.setUint32(40, samples * 2, true);
    expect(wavDurationUs(buffer)).toBe(500_000);
  });
});

describe("voice.synthesize", () => {
  it("voices a fragment with its own voice (ADR 0039) and downloads every voice it needs", async () => {
    const calls: string[] = [];
    const fake = (id: VoiceProviderId, ext: "mp3" | "wav"): TtsProvider =>
      ({
        info: { id },
        needsDownload: async (voice: string) => voice === "piper-voice",
        download: async (voice: string) => void calls.push(`download ${voice}`),
        synthesize: async (text: string, voice: string, speed: number) => {
          calls.push(`${id} ${voice} ${speed} ${text}`);
          return { blob: new Blob(["x"]), ext, duration_us: 1 };
        },
      }) as unknown as TtsProvider;
    const providers = new Map<VoiceProviderId, TtsProvider>([
      ["edge", fake("edge", "mp3")],
      ["piper", fake("piper", "wav")],
    ]);
    const handler = voiceHandlers(providers, new MemoryStore(), () => "proj")["voice.synthesize"]!;
    const ctx = (params: Record<string, unknown>): JobContext => ({
      jobId: "job123456789abc",
      params,
      checkpoint: null,
      signal: new AbortController().signal,
      progress: () => undefined,
      saveCheckpoint: async () => undefined,
    });
    const params = {
      directory: "/p",
      voice: { provider: "edge", voice: "edge-voice", speed: 1 },
      items: [
        { id: "a", text: "Один." },
        { id: "b", text: "Два.", voice: { provider: "piper", voice: "piper-voice", speed: 1.1 } },
      ],
    };
    const result = await handler(ctx(params));
    expect(calls).toEqual(["download piper-voice", "edge edge-voice 1 Один.", "piper piper-voice 1.1 Два."]);
    expect((result.items as { provider: string; format: string }[]).map((i) => [i.provider, i.format])).toEqual([
      ["edge", "mp3"],
      ["piper", "wav"],
    ]);
    expect(result.provider).toBe("edge");
    const bad = { ...params, items: [{ id: "c", text: "Три.", voice: { provider: "chatterbox", voice: "v" } }] };
    await expect(handler(ctx(bad))).rejects.toThrow("unknown voice provider");
  });
});
