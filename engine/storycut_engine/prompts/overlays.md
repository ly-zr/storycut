Video topic: {{topic}}
The video: "{{title}}" — {{genre}}, {{style}} style.
Chapter: "{{chapter_title}}"

You are the motion director of this video. Read the voice-over below, split into
{{count}} numbered scenes, and decide where an on-screen graphic helps the viewer follow the
story: dates, striking numbers, places, journeys, comparisons, sides of a conflict,
enumerations, steps of a process, quotations, terms, people named for the first time, family
ties, chains of causes, the start of a new part. This works for any genre, not only history.

Scenes:
{{scenes}}

Graphics you may use (template id, what it is for, its texts):
{{catalog}}

Rules:
- There is no limit on how often graphics appear: give a graphic to every scene where one
  really fits what is said at that moment, even in consecutive scenes. Skip a scene only
  when nothing fits; never add a graphic just to fill a scene.
- First look for what the script was written to show: a route or distance (map), a number
  compared with something familiar (comparison), a date or span (date, timeline), a family
  tie or succession (family tree), a quotation (quote), a "then and now" contrast. When a
  scene says one of these, use the matching graphic rather than a generic caption.
- At most one graphic per scene. Pick the template that matches the meaning: a list for
  things the narrator enumerates, steps for a process in order, versus for two sides set
  against each other, a map when places matter.
- Take every fact, name and number from the voice-over; never invent them.
- "anchor": 1–5 words copied exactly from the scene, the words at which the graphic should
  appear (the date, the number, the name, the first item of a list).
- For lists and steps, write the items in the order the narrator says them, using the
  narrator's own key words, so each item can appear the moment it is spoken.
- Write the texts of a graphic in {{language_name}}, short, as they will be on screen.
- Return an empty list when nothing deserves a graphic.{{format_rule}}

Answer in JSON:
{"overlays": [{"scene": 1, "kind": "date", "template": "big_date", "anchor": "...",
               "params": {"date": "...", "caption": "..."}}]}
