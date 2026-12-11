from storycut_engine.pipeline import genres, music, writing


def test_every_genre_has_the_parts_the_llm_reads():
    assert sorted(genres.genres()) == [
        "biography",
        "documentary",
        "explainer",
        "investigation",
        "story",
        "top_n",
    ]
    for genre_id, g in genres.genres().items():
        for key in ("structure", "opening", "ending", "music"):
            assert g[key].strip(), (genre_id, key)
        assert g["theme"] in {"cinematic", "staff", "analytic", "noir", "science", "legend"}
        assert g["narration"].get("pace", "medium") in writing.WORDS_PER_MINUTE


def test_narration_block_carries_the_genre_template():
    block = writing.narration_block(writing.Narration(genre="investigation"))
    assert "- structure: an investigation" in block
    assert block.splitlines()[-1].startswith("- ending: ")
    plain = writing.narration_block(writing.Narration(genre="custom"))
    assert "structure" not in plain


def test_music_prompt_names_the_genre_music():
    params = {"genre": "story", "chapters": [{"id": "c", "title": "A", "text": "B"}]}
    prompt = music.plan_prompt(params)
    assert "Music for this genre: atmospheric, intimate music" in prompt
    assert "Music for this genre" not in music.plan_prompt({**params, "genre": "custom"})
