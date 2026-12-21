"""Script craft (docs/script-craft.md): showable paragraphs, the whole script in one request."""

from storycut_engine.pipeline import writing

PARAMS = {
    "language": "ru",
    "topic": {"title": "1453"},
    "narration": {"duration_min": 9},
    "concept": {
        "title": "Fall",
        "hook": "Walls",
        "stakes": "An empire",
        "question": "Why did they fall?",
        "ring": "The walls today",
        "chapters": [{"title": "A", "beats": ["a"]}, {"title": "B"}, {"title": "C"}],
    },
}


def test_concept_prompt_asks_for_craft_fields():
    prompt = writing.concepts_prompt({"topic": {"title": "1453"}})
    assert '"ring"' in prompt and "cold open" in prompt and "open loop" in prompt


def test_first_and_last_chapters_get_the_ring_and_the_question():
    first, _ = writing.chapter_prompt({**PARAMS, "chapter_index": 0})
    last, _ = writing.chapter_prompt({**PARAMS, "chapter_index": 2})
    middle, _ = writing.chapter_prompt({**PARAMS, "chapter_index": 1})
    assert "Stakes (say them within the first 30 seconds): An empire" in first
    assert "Ring image" in first and "Ring image" in last and "Ring image" not in middle
    assert "close the ring" in last and "thing that can be shown on screen" in middle


def test_showable_rewrites_keep_valid_indexes_only():
    answer = writing.ShowableAnswer.model_validate(
        {"rewrites": [{"n": 2, "text": "new"}, {"n": 9, "text": "x"}, {"n": 1, "text": "a"}]}
    )
    assert writing.showable_rewrites(answer, ["a", "b"]) == [{"index": 1, "text": "new"}]


def test_full_prompt_and_plain_chapters():
    prompt, words = writing.full_prompt(PARAMS)
    assert "all 3 chapters" in prompt and words == 9 * 145
    pasted = "# A\nOne.\n\nTwo.\n\nГлава 2\nThree.\n\n**C**\nFour."
    chapters = writing.plain_chapters(pasted)["chapters"]
    assert [c["paragraphs"] for c in chapters] == [["One.", "Two."], ["Three."], ["Four."]]
