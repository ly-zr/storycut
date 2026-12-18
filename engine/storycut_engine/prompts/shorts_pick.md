Find moments for YouTube Shorts in a long {{genre}} video, in {{language_name}}.
Video topic: {{topic}}
The video: "{{title}}".

Its scenes in order — number, start time, length, words:
{{scenes}}

Pick {{count}} different moments. Each moment is a run of consecutive scenes that makes a good
Short on its own:
- {{min_s}}–{{max_s}} seconds long (add up the scenes' lengths); it may run a little longer
  rather than stop in the middle of a thought;
- its first scene opens with a phrase that hooks without context: a surprising fact, a
  question, a strong statement — not "and", "but", "then" or a reference to earlier scenes;
- it tells one complete thing — a fact, a twist, a small story — and ends on a strong line;
- moments do not overlap.{{taken}}
Prefer the most surprising, emotional and visual parts of the video.

For each moment write:
- "first", "last": the numbers of its first and last scene;
- "title": a title for the Short, at most 60 characters, intriguing and true, no emoji;
- "description": one or two sentences for the Short's description;
- "hashtags": 3–5 hashtags without "#".
Everything is in {{language_name}}.

Answer in JSON:
{"shorts": [{"first": 1, "last": 6, "title": "...", "description": "...", "hashtags": ["..."]}]}
