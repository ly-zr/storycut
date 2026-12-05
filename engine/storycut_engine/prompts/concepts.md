Video topic: {{topic}}

Narration parameters:
{{narration}}

Suggest {{count}} different story concepts for this video. They must differ in the angle
(e.g. chronological, through one person's eyes, as an investigation, from the ending
backwards, myth vs reality). Each concept has between {{min_chapters}} and {{max_chapters}}
chapters; each chapter has 2–5 key beats (concrete events, facts, reveals).
The first chapter starts with a hook; chapters end with a mini-climax or an open question.

Answer in JSON:
{"concepts": [{"title": "working title of the video",
               "logline": "one or two sentences: the story",
               "angle": "how the story is told and why it works",
               "chapters": [{"title": "chapter title", "beats": ["key beat", "..."]}]}]}
