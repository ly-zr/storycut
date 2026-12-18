Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{style}} style.
Chapter: "{{chapter_title}}"

You are the music editor of this documentary, in the manner of history channels with
orchestral scores. Read the voice-over of the chapter below, split into {{count}} numbered
scenes, and find the moments where the background music should act:
- "swell": the climax of the chapter, the moment the story has been building up to (the
  decisive assault, the turn of fortune, the great discovery). The music grows during the
  seconds before it and peaks on it.
- "pause": the one line that must be heard in silence (a death, a betrayal, a shocking
  number, a fateful decision). The music stops right before it and returns a few seconds later.

Scenes:
{{scenes}}

Rules:
- At most one swell and at most one pause, in different scenes. Use them only for moments
  that really are the strongest of the chapter; return an empty list for a calm chapter.
- "anchor": 1–5 words copied exactly from the scene, the words on which the music peaks
  or falls silent.

Answer in JSON:
{"moments": [{"scene": 7, "kind": "swell", "anchor": "..."}]}
