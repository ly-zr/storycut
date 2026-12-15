from __future__ import annotations

from pathlib import Path

from storycut_engine.providers.tts import TtsVoice
from storycut_engine.providers.tts.genders import VoiceGenders, table_gender


def _voice(provider: str, voice_id: str, **extra: object) -> TtsVoice:
    return TtsVoice(
        id=voice_id, provider=provider, name=voice_id, language="ru", locale="ru-RU", **extra
    )  # type: ignore[arg-type]


def test_tables() -> None:
    assert table_gender(_voice("piper", "ru_RU-irina-medium")) == "female"
    assert table_gender(_voice("piper", "de_DE-thorsten_emotional-medium")) == "male"
    assert table_gender(_voice("piper", "en_US-libritts-high")) is None
    assert table_gender(_voice("chatterbox", "predefined:Olivia.wav")) == "female"
    assert table_gender(_voice("chatterbox", "cloned:Olivia.wav", cloned=True)) is None


def test_user_choice_wins_and_is_remembered(tmp_path: Path) -> None:
    genders = VoiceGenders(tmp_path / "g.json")
    genders.set("chatterbox", "cloned:me.wav", "male")
    voices = [
        _voice("chatterbox", "cloned:me.wav", cloned=True),
        _voice("piper", "ru_RU-dmitri-medium"),
        _voice("edge", "ru-RU-SvetlanaNeural", gender="female"),
    ]
    VoiceGenders(tmp_path / "g.json").apply(voices)
    assert [v.gender for v in voices] == ["male", "male", "female"]
    assert voices[0].gender_set_by_user and not voices[1].gender_set_by_user
    genders.set("chatterbox", "cloned:me.wav", None)
    assert genders.apply([_voice("chatterbox", "cloned:me.wav", cloned=True)])[0].gender is None
