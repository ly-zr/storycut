from storycut_engine.pipeline import genres, music, writing


def test_every_genre_has_the_parts_the_llm_reads():
    assert sorted(genres.genres()) == [
        "biography",
        "did_you_know",
        "documentary",
        "explainer",
        "fact_of_day",
        "investigation",
        "myth_or_truth",
        "story",
        "top_3",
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
    assert "- ending: " in block and block.splitlines()[-1].startswith("- rhythm of turns: ")
    plain = writing.narration_block(writing.Narration(genre="custom"))
    assert "structure" not in plain


def test_music_prompt_names_the_genre_music():
    params = {"genre": "story", "chapters": [{"id": "c", "title": "A", "text": "B"}]}
    prompt = music.plan_prompt(params)
    assert "Music for this genre: atmospheric, intimate music" in prompt
    assert "Music for this genre" not in music.plan_prompt({**params, "genre": "custom"})


def test_shorts_genres_add_their_structure_to_a_short_only():
    short = writing.Narration(genre="myth_or_truth", format="short", duration_s=40)
    block = writing.narration_block(short)
    assert "- format: YouTube Short" in block
    assert "- structure: myth or truth" in block
    # A long genre in a Short keeps only the Short's rules.
    assert "- structure:" not in writing.narration_block(
        writing.Narration(genre="top_n", format="short")
    )
    assert genres.genre("fact_of_day")["format"] == "short"
    assert "format" not in genres.genre("top_n")
