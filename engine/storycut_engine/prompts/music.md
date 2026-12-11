Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{style}} style.
{{genre_music}}
You are the music editor of this documentary, in the manner of history channels with
orchestral scores. Read the chapters below and choose the background music of each one:
its mood and its musical style.

Chapters:
{{chapters}}

Moods (id — when to use):
{{moods}}

Styles (id — when to use):
{{styles}}

Rules:
- Follow the story: the mood of a chapter is what the viewer should feel during it.
- Vary the moods; give two chapters in a row the same mood only when the story stays there.
- Keep one style for the whole video unless a chapter clearly moves to another world.
- Return every chapter once, by its number.

Answer in JSON:
{"chapters": [{"chapter": 1, "mood": "calm", "style": "orchestral"}]}
