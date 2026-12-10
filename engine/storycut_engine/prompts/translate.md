Translate {{what}} of a documentary video from {{source_name}} into {{language_name}}.
Video: {{context}}

{{style}}

Rules:
- Every item is split into parts. Translate each part so that the parts of an item, joined
  with spaces, read as one natural text. Keep every item id and the number of its parts.
- Keep markup in double square brackets exactly as it is, for example [[voice:quote]],
  [[/voice]] or [[pause:600]]; translate only the text around it.
- Names, dates and numbers must stay correct. Write numbers and dates the way
  {{language_name}} speakers write them.
- Use these translations of names and terms:
{{glossary}}
{{title}}
Items:
{{items}}

Answer in JSON:
{"title": "{{title_hint}}",
 "items": [{"id": "the item id", "parts": ["translated part", "..."]}],
 "terms": [{"source": "a name or term in {{source_name}}", "target": "its translation"}]}
In "terms" list the proper names and special terms of this text (people, places, peoples,
titles, institutions) with the translation you used.
