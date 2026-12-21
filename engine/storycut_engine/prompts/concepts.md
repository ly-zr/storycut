Video topic: {{topic}}

Narration parameters:
{{narration}}

Suggest {{count}} different story concepts for this video.

Every concept must be genuinely different from the others: its own angle (e.g. chronological,
through one person's eyes, as an investigation, from the ending backwards, myth vs reality),
its own opening moment and its own structure. Do not reuse the same chapter list with new
titles.

Chapters: each concept has {{target_chapters}} chapters (at least {{min_chapters}}, at most
{{max_chapters}}). Each chapter is about {{chapter_minutes}} minutes of narration, so it needs
enough material: 3–6 key beats. A beat is a concrete event, fact or reveal with a date, a name,
a place or a number where the topic has one — never a vague line like "tension grows".
The first chapter starts with the hook; every chapter ends with a mini-climax or an open
question; the last one gives the payoff.

Every concept must have (this is what makes viewers stay):
- a cold open: the hook is one concrete scene in the middle of events (a place, a moment,
  a person doing something) or a sharp paradox, never "in this video" or a general intro;
- stakes: what is at risk and why it still matters today, said within the first 30 seconds;
- an open loop: one question asked at the start and answered only near the end;
- a ring: an image or place from the opening that comes back in the final scene with a new
  meaning, so the story feels closed;
- turns: a new turn, reveal or twist every 1–2 minutes of narration, spread over the chapters;
- geography and scale: places, routes and distances that explain why things happened, and
  numbers that can be compared with something familiar.

Answer in JSON:
{"concepts": [{"title": "working title of the video",
               "logline": "one or two sentences: the story",
               "angle": "how the story is told and why it works",
               "hook": "the moment, fact or question the first 30 seconds open with",
               "payoff": "what the viewer finally learns or feels at the end",
               "stakes": "what is at risk and why it matters today",
               "question": "the open question asked at the start and answered at the end",
               "ring": "the opening image that returns in the final scene, and its new meaning",
               "chapters": [{"title": "chapter title", "beats": ["key beat", "..."]}]}]}
