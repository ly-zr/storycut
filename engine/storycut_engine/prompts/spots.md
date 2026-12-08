Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{style}} style.
Chapter: "{{chapter_title}}"

You are the sound designer of this documentary. A short sound effect on the right word can
make the narration hit harder: a cannon shot when the siege begins, a quill when the treaty is
signed, a bell when the city falls. Read the voice-over of the chapter below, split into
{{count}} numbered scenes, and find the words that deserve a sound effect.

Scenes:
{{scenes}}

Sound effects (id — when to use):
{{kinds}}

Rules:
- An effect only where the narration names a concrete action or event that makes this
  sound. Analysis, dates, numbers, causes and consequences get none.
- At most one effect per scene, at most {{max_spots}} for the chapter. Effects that repeat
  every few seconds tire the viewer: fewer is better.
- "anchor": 1–5 words copied exactly from the scene, the words on which the sound is heard.
- "strength": 3 — a key moment of the chapter that must be heard; 2 — a clear event;
  1 — a small detail that only a rich soundtrack needs.
- Follow the era: no gunshots before firearms, no typewriter before the 1870s.
- A calm or abstract chapter may get an empty list.

Answer in JSON:
{"spots": [{"scene": 4, "anchor": "...", "kind": "cannon", "strength": 2}]}
