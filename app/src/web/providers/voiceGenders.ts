// The gender of every voice: the web twin of engine/storycut_engine/providers/tts/genders.py.
// Tables for voices whose list does not say it; the user's own choice for cloned and
// multi-speaker voices, remembered.

import type { TtsVoice } from "../../engine/types";

type Gender = "male" | "female";

const names = (text: string, gender: Gender): [string, Gender][] => text.split(" ").map((n) => [n, gender]);

/** Piper voices of the four content languages, by speaker name (ru_RU-<name>-medium). */
export const PIPER_GENDERS: Record<string, Gender> = Object.fromEntries([
  ...names("amy hfc_female kathleen kristin lessac ljspeech alba cori jenny_dioco southern_english_female", "female"),
  ...names("bryce danny hfc_male joe john kusal norman reza_ibrahim ryan alan northern_english_male", "male"),
  ...names("irina", "female"),
  ...names("denis dmitri ruslan", "male"),
  ...names("carlfm davefx ald claude", "male"),
  ...names("eva_k kerstin ramona", "female"),
  ...names("karlsson pavoque thorsten thorsten_emotional", "male"),
]);

/** Built-in voices of Chatterbox-TTS-Server, by file name without the extension. */
export const CHATTERBOX_GENDERS: Record<string, Gender> = Object.fromEntries([
  ...names("abigail alice cora elena emily gianna jade layla olivia taylor", "female"),
  ...names("adrian alexander austin axel connor eli everett gabriel henry ian jeremiah jordan julian leonardo michael miles ryan thomas", "male"),
]);

const PIPER_ID = /^[a-z]{2}_[A-Z]{2}-(.+)-(?:x_low|low|medium|high)$/;

export function tableGender(voice: Pick<TtsVoice, "provider" | "id" | "cloned">): Gender | null {
  if (voice.provider === "piper") {
    const name = PIPER_ID.exec(voice.id)?.[1];
    return (name && PIPER_GENDERS[name]) || null;
  }
  if (voice.provider === "chatterbox" && !voice.cloned) {
    const stem = (voice.id.split(":").pop() ?? "").split("/").pop()!.replace(/\.[^.]+$/, "").toLowerCase();
    return CHATTERBOX_GENDERS[stem] ?? null;
  }
  return null;
}

/** Fills in every voice's gender: the user's choice, the provider's, then a table's. */
export function applyGenders(voices: TtsVoice[], chosen: Record<string, Gender>): TtsVoice[] {
  for (const voice of voices) {
    const user = chosen[`${voice.provider}/${voice.id}`];
    voice.gender = user ?? voice.gender ?? tableGender(voice);
    voice.gender_set_by_user = user !== undefined;
  }
  return voices;
}
