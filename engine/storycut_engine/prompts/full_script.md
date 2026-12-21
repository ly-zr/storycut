Video topic: {{topic}}

Narration parameters:
{{narration}}

The video: "{{title}}" — {{logline}}
Angle: {{angle}}
{{hook_payoff}}
Chapters and their key beats:
{{outline}}

Write the whole narration of the video, all {{total}} chapters, in this one answer.

Requirements:
- Length: about {{target_words}} words in all, about {{chapter_words}} words per chapter
  (it is read aloud at {{wpm}} words per minute). Do not stop early and do not shorten the
  last chapters: a short script breaks the timing of the video.
- The first chapter starts cold with a concrete scene in the middle of events (no greeting,
  no "in this video"), hooks the viewer within 30 seconds, says what is at stake and asks
  the open question the video answers at the end.
- Every chapter ends with a turn or an open question that leads to the next one; give the
  viewer a turn every 1–2 minutes.
- The last chapter answers the open question, gives the payoff and closes the ring: it
  returns to the image of the opening, now with a new meaning.
- Every paragraph must contain at least one thing that can be shown on screen: a number
  compared with something familiar, a place, route, distance or time span, a date, a family
  tie or alliance, a short quotation, a "then and now" contrast, or a concrete detail of a
  picture, object or document. No paragraph made only of abstractions.
- Give scale through comparisons, not bare numbers; geography is part of the story.
- Where it fits naturally (not required): tell the story through one or two people; quote
  contemporaries in short lines; after several heavy paragraphs give a human, everyday or
  ironic detail.
- Spoken language for a voice-over: clear sentences, no lists, stage directions or emojis.
  Write numbers and dates the way they are read. No clichés and filler, such as "let's dive
  in" or "but that's not all", or their equivalents in {{language_name}}.
- Each chapter tells only its own beats, without retelling earlier chapters.
- Paragraphs of 2–5 sentences; one paragraph is one thought.
- When a person or a document is quoted word for word, wrap only the quoted words in
  [[voice:quote]]…[[/voice]]: another voice reads them. Use it for real quotations only.

Answer in JSON with exactly {{total}} chapters, in order:
{"chapters": [{"title": "chapter title", "paragraphs": ["first paragraph", "..."]}]}
If you cannot answer in JSON, write each chapter under a heading line "# chapter title"
and separate paragraphs with a blank line.
