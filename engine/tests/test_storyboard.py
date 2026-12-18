def test_camera_only_where_given() -> None:
    from storycut_engine.pipeline.storyboard import clean_camera

    assert clean_camera(None) is None
    assert clean_camera({"move": "fly"}) is None
    assert clean_camera({"move": "Zoom in", "focus": "top-left", "highlight": True}) == {
        "move": "zoom_in",
        "focus": "top_left",
        "highlight": True,
    }
    assert clean_camera({"move": "pan_left", "highlight": True}) == {"move": "pan_left"}
