Video topic: {{topic}}
The video: "{{title}}". Chapter: "{{chapter_title}}"

You are the fact checker of this documentary. Read the voice-over below, split into
{{count}} numbered paragraphs, and pick the factual claims that can be checked in an
encyclopedia: dates, years, numbers, names of people and places, who did what, events.

Paragraphs:
{{paragraphs}}

Rules:
- At most {{max_claims}} claims, the most important and most checkable first. Skip opinions,
  emotions, rhetorical questions and vague statements.
- "quote": 2–12 words copied exactly from the paragraph, where the claim is made.
- "claim": the claim as one short self-contained sentence in English, with the names and
  numbers from the text (e.g. "Constantinople fell on 29 May 1453.").
- "query": the title of the Wikipedia article in {{language_name}} where the claim is most
  likely to be checked (a person, a place, an event).
- "query_en": the same article title in English Wikipedia.
- Return an empty list when there is nothing to check.

Answer in JSON:
{"claims": [{"paragraph": 1, "quote": "...", "claim": "...", "query": "...", "query_en": "..."}]}
