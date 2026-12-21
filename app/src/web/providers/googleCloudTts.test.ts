import { describe, expect, it } from "vitest";
import { googleCloudTts, googleDisplayName, wavFrames } from "./googleCloudTts";
import { pcmToWav } from "./geminiTts";

const wavBase64 = async (frames: number) => {
  const bytes = new Uint8Array(await pcmToWav(new Uint8Array(frames * 2), 24_000).arrayBuffer());
  return btoa(String.fromCharCode(...bytes));
};

describe("googleCloudTts", () => {
  it("names voices by type", () => {
    expect(googleDisplayName("en-US-Chirp3-HD-Charon", "en-US")).toBe("Charon · Chirp 3 HD");
    expect(googleDisplayName("de-DE-Wavenet-B", "de-DE")).toBe("B · Wavenet");
  });

  it("reads the frames of a WAV answer", async () => {
    const bytes = new Uint8Array(await pcmToWav(new Uint8Array(200), 24_000).arrayBuffer());
    const { pcm, rate } = wavFrames(bytes);
    expect(pcm.length).toBe(200);
    expect(rate).toBe(24_000);
  });

  it("lists voices best first and joins the audio of long texts", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const audio = await wavBase64(12_000);
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/voices"))
        return Response.json({
          voices: [
            { name: "ru-RU-Standard-A", languageCodes: ["ru-RU"], ssmlGender: "FEMALE" },
            { name: "ru-RU-Chirp3-HD-Charon", languageCodes: ["ru-RU"], ssmlGender: "MALE" },
          ],
        });
      return Response.json({ audioContent: audio });
    }) as typeof fetch;
    const provider = googleCloudTts(fetchFn, () => "k", []);
    const voices = await provider.voices("ru");
    expect(voices.map((v) => v.id)).toEqual(["ru-RU-Chirp3-HD-Charon", "ru-RU-Standard-A"]);
    expect(voices[0]!.gender).toBe("male");
    const result = await provider.synthesize("Первое предложение. ".repeat(150), "ru-RU-Chirp3-HD-Charon", 1.1);
    const synth = calls.filter((c) => c.url.endsWith("text:synthesize"));
    expect(synth).toHaveLength(2);
    expect(JSON.parse(String(synth[0]!.init!.body)).audioConfig.speakingRate).toBe(1.1);
    expect(result.duration_us).toBe(1_000_000);
  });

  it("needs a key", async () => {
    const provider = googleCloudTts(fetch, () => null);
    expect(await provider.voices("en")).toEqual([]);
    await expect(provider.synthesize("x", "en-US-Standard-A", 1)).rejects.toThrow(/Google Cloud key/);
    expect((await provider.health()).ok).toBe(false);
  });
});
