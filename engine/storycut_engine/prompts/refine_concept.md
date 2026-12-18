Video topic: {{topic}}

Narration parameters:
{{narration}}

Current concept:
{{concept}}

Change the concept as the user asks: "{{instruction}}"
Keep everything the request does not touch. Keep {{target_chapters}} chapters (at least
{{min_chapters}}, at most {{max_chapters}}) unless the user asks for another number; each
chapter is about {{chapter_minutes}} minutes and has 3–6 concrete beats (events, facts or
reveals with dates, names, places or numbers).

Answer in JSON with the full updated concept:
{"concept": {"title": "...", "logline": "...", "angle": "...", "hook": "...", "payoff": "...", "stakes": "...", "question": "...", "ring": "...",
             "chapters": [{"title": "...", "beats": ["..."]}]}}
