// YouTube Shorts (ADR 0087): a project made as a Short has a 9:16 frame and a narration counted
// in seconds. The frame comes from `settings.resolution`; the size of every output (preview,
// render presets) is turned to match it.

import type { Project } from "../engine/types";
import { presetStyle, subtitleTrack } from "./subtitles";
import { voiceSettingsOf, withVoiceSettings } from "./voice";
import { narrationOf, SHORT_NARRATION, withBrief } from "./wizard";

/** The frame of a Short. */
export const SHORT_RESOLUTION: [number, number] = [1080, 1920];
/** A Short's narrator speaks a little faster. */
export const SHORT_VOICE_SPEED = 1.1;

export { isShortProject, isVertical, oriented } from "./frame";

/** A new project made into a Short: its frame, narration, voice speed and subtitles. */
export function asShort(project: Project): Project {
  const narration = { ...narrationOf(project), ...SHORT_NARRATION };
  let out = withBrief({ ...project, settings: { ...project.settings, resolution: [...SHORT_RESOLUTION] } }, (b) => ({ ...b, narration }));
  out = withVoiceSettings(out, { ...voiceSettingsOf(out), speed: SHORT_VOICE_SPEED });
  const track = subtitleTrack(out.timeline);
  if (track) {
    const style = presetStyle("shorts");
    out = { ...out, timeline: { ...out.timeline, tracks: out.timeline.tracks.map((t) => (t === track ? { ...t, params: { ...t.params, style } } : t)) } };
  }
  return out;
}
