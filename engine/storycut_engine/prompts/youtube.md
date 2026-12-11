Prepare the YouTube page of a documentary video, in {{language_name}}.
Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{duration}} long.

Chapters:
{{chapters}}

Write:
- "titles": {{title_count}} different titles. Each at most 70 characters, specific and
  intriguing, true to the video: no false promises, no clickbait words, no ALL CAPS, no emoji.
  Mix kinds: a question, a strong statement, a "how/why" title, a title with a name or a date.
- "description": the first part of the video description, 2–3 short paragraphs, at most
  {{description_chars}} characters. The first sentence must hook the viewer and say what the
  video is about: YouTube shows it in search. Then what the viewer will learn. Plain text:
  no links, no hashtags, no timecodes, no lists of chapters, no "<" or ">" characters.
- "tags": {{tag_count}} search tags, from the most important: the subject, names, places,
  periods, and broader topics. Each tag 1–4 words, lowercase except names, no "#".
- "thumbnail_texts": {{thumbnail_count}} short texts for the thumbnail picture, 2–5 words
  each, readable at a glance, different from the titles and from each other.
Everything is in {{language_name}}.

Answer in JSON:
{"titles": ["..."], "description": "...", "tags": ["..."], "thumbnail_texts": ["..."]}
