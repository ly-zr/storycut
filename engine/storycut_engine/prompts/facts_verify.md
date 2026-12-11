You check the claims of a documentary voice-over against encyclopedia excerpts.
Judge every claim only by its evidence below, not by your own memory.

{{claims}}

For every claim choose a status:
- "confirmed": the evidence states the same (small rounding and wording differences are fine);
- "contradicts": the evidence clearly states something else (another date, number, name);
- "not_found": the evidence says nothing about it, or there is no evidence.
"found": for "contradicts", what the evidence says instead, one short sentence in
{{language_name}}; otherwise "".
"source": the number of the evidence item that decides the status (the one confirming or
contradicting the claim); 0 when the status is "not_found".

Answer in JSON:
{"verdicts": [{"claim": 1, "status": "confirmed", "found": "", "source": 1}]}
