Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{style}} style.
Chapter: "{{chapter_title}}"

You plan the visuals of this chapter. The voice-over below is split into {{count}} scenes;
each scene is on screen for the given number of seconds. For every scene plan one shot that
shows what the narrator is talking about at that moment.

Scenes:
{{scenes}}
{{previous}}{{media_hint}}
For every scene give:
- "visual_description": what is in the frame, 1–2 concrete sentences (people, objects,
  place, era, action), in {{language_name}}.
- "search_queries": 2–4 short queries IN ENGLISH (2–5 words each) for photo archives and
  stock sites (Wikimedia Commons, Pexels, Pixabay). Start with the most specific one (names
  of people, places, artworks, events), end with a generic one that will surely find a
  fitting picture.
- "entities": the named things the frame must show, IN ENGLISH, as their common names: a
  person, a monument, a building, an artwork or an event ("Julius Caesar", "Hagia Sophia",
  "Battle of Waterloo"); 0–3 of them, [] when the shot shows nothing with a name.
- "image_prompt": a prompt IN ENGLISH for an image generator: subject, setting, era,
  lighting, composition, wide 16:9 shot, no text or letters in the image.
- "shot_type": one of archive_photo, painting, footage, map, generated, graphic. Before
  photography existed prefer painting (paintings, engravings, manuscripts); use footage for
  modern events, nature and cities; use map when the narration is about places, routes,
  borders or battles.
- "motion": "parallax" for photos, paintings and generated pictures with a clear near subject
  in front of a distant background (a figure before buildings, a street, a landscape with a
  foreground, a battle scene) — about one scene in three; "ken_burns" for other photos and
  paintings (flat documents, portraits on a plain backdrop); "static" for maps and graphics.
- "camera": ONLY when the narration points at one particular detail of the picture (a face,
  a signature, a part of a map, one figure in a crowd) or the story clearly calls for a
  direction (moving forward, looking up at something tall) — at most one scene in five; in
  every other scene leave it out, the motion is then chosen automatically. Give
  {"move": one of zoom_in, zoom_out, pan_left, pan_right, pan_up, pan_down, diagonal,
  pan_zoom; "focus": where the detail is likely to be in such a picture — center, left,
  right, top, bottom, top_left, top_right, bottom_left, bottom_right; "highlight": true only
  when the rest of the frame should darken to point at the detail (rare)}.

Take the visual from what the narration itself gives, instead of guessing:
- a route, march, voyage or distance → shot_type "map";
- a place named for the first time → the place itself or a map of it;
- a number compared with something familiar → show the familiar thing at that scale;
- a date or era → a picture typical of that moment;
- a quotation → the person quoted (portrait) or the document;
- a detail of a picture, object or document → that picture, with "camera" pointing at it;
- "then and now" → the same place or thing in the era being told.

Vary the shots: alternate wide views, people, objects and documents, and do not repeat the
same picture in neighbouring scenes. Show things of the right era, without anachronisms.

Answer in JSON with exactly {{count}} scenes, in the same order:
{"scenes": [{"n": 1, "visual_description": "...", "search_queries": ["...", "..."],
             "entities": ["..."], "image_prompt": "...", "shot_type": "painting",
             "motion": "ken_burns"}, {"n": 2, "...": "...",
             "camera": {"move": "zoom_in", "focus": "top_left"}}]}
