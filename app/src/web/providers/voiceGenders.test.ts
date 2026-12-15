import { describe, expect, it } from "vitest";
import type { TtsVoice } from "../../engine/types";
import { applyGenders, tableGender } from "./voiceGenders";

const voice = (provider: TtsVoice["provider"], id: string, extra: Partial<TtsVoice> = {}): TtsVoice => ({
  id,
  provider,
  name: id,
  language: "ru",
  locale: "ru-RU",
  gender: null,
  quality: null,
  installed: true,
  size_mb: null,
  license_url: null,
  ...extra,
});

describe("voice genders", () => {
  it("knows Piper and Chatterbox voices", () => {
    expect(tableGender(voice("piper", "ru_RU-irina-medium"))).toBe("female");
    expect(tableGender(voice("piper", "en_US-libritts-high"))).toBeNull();
    expect(tableGender(voice("chatterbox", "p:Olivia.wav"))).toBe("female");
    expect(tableGender(voice("chatterbox", "c:Olivia.wav", { cloned: true }))).toBeNull();
  });

  it("puts the user's choice first", () => {
    const voices = applyGenders(
      [voice("chatterbox", "c:me.wav", { cloned: true }), voice("piper", "ru_RU-dmitri-medium"), voice("edge", "ru-RU-SvetlanaNeural", { gender: "female" })],
      { "chatterbox/c:me.wav": "male" },
    );
    expect(voices.map((v) => v.gender)).toEqual(["male", "male", "female"]);
    expect(voices[0]!.gender_set_by_user).toBe(true);
  });
});
