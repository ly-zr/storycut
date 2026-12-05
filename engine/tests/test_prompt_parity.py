import json

from .prompt_cases import FIXTURE, build


def test_prompt_fixture_is_current() -> None:
    # If this fails, regenerate: uv run python -m tests.prompt_cases
    assert json.loads(FIXTURE.read_text("utf-8")) == build()
