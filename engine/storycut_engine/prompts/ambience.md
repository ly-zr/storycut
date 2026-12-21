Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{style}} style.
Chapter: "{{chapter_title}}"

You are the sound designer of this documentary. Under the voice-over a quiet background
ambience can place the viewer in the scene: the wind of the steppe, the rain on a camp, the
noise of a distant battle. Read the voice-over of the chapter below, split into {{count}}
numbered scenes, and choose the stretches of scenes that get an ambience.

Scenes:
{{scenes}}

Ambiences (id — when to use):
{{kinds}}

Rules:
- Give an ambience only where the narration clearly takes the viewer to a place or an event
  that can be heard. Analysis, dates, numbers, causes and consequences get none.
- A stretch is consecutive scenes, from "from" to "to" (the same number for one scene).
  Prefer few long stretches to many short ones; at most {{max_beds}} stretches, not
  overlapping.
- Follow the era: no gunfire before firearms, no city traffic before cars.
- A calm or abstract chapter may get an empty list.

Answer in JSON:
{"beds": [{"from": 3, "to": 7, "kind": "rain"}]}
