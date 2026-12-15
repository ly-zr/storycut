"""The gender of every voice (docs/audio.md): tables for voices whose list does not say it,
and the user's own choice for cloned and multi-speaker voices (remembered).

The web engine keeps the same tables in app/src/web/providers/voiceGenders.ts.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Literal

from .base import TtsVoice

Gender = Literal["male", "female"]

# Piper voices of the four content languages, by speaker name (ru_RU-<name>-medium).
# Multi-speaker models (arctic, libritts, vctk, mls, sharvard…) are left to the user.
PIPER: dict[str, Gender] = {
    # English
    "amy": "female",
    "bryce": "male",
    "danny": "male",
    "hfc_female": "female",
    "hfc_male": "male",
    "joe": "male",
    "john": "male",
    "kathleen": "female",
    "kristin": "female",
    "kusal": "male",
    "lessac": "female",
    "ljspeech": "female",
    "norman": "male",
    "reza_ibrahim": "male",
    "ryan": "male",
    "alan": "male",
    "alba": "female",
    "cori": "female",
    "jenny_dioco": "female",
    "northern_english_male": "male",
    "southern_english_female": "female",
    # Russian
    "denis": "male",
    "dmitri": "male",
    "irina": "female",
    "ruslan": "male",
    # Spanish
    "carlfm": "male",
    "davefx": "male",
    "ald": "male",
    "claude": "male",
    # German
    "eva_k": "female",
    "karlsson": "male",
    "kerstin": "female",
    "pavoque": "male",
    "ramona": "female",
    "thorsten": "male",
    "thorsten_emotional": "male",
}

# Built-in voices of Chatterbox-TTS-Server, by file name without the extension.
_CHATTERBOX_FEMALE = "abigail alice cora elena emily gianna jade layla olivia taylor"
_CHATTERBOX_MALE = (
    "adrian alexander austin axel connor eli everett gabriel henry ian jeremiah"
    " jordan julian leonardo michael miles ryan thomas"
)
CHATTERBOX: dict[str, Gender] = {
    **dict.fromkeys(_CHATTERBOX_FEMALE.split(), "female"),
    **dict.fromkeys(_CHATTERBOX_MALE.split(), "male"),
}

_PIPER_ID = re.compile(r"^[a-z]{2}_[A-Z]{2}-(?P<name>.+)-(?:x_low|low|medium|high)$")


def table_gender(voice: TtsVoice) -> Gender | None:
    """The gender a table knows for a voice, or None."""
    if voice.provider == "piper" and (match := _PIPER_ID.match(voice.id)):
        return PIPER.get(match.group("name"))
    if voice.provider == "chatterbox" and not voice.cloned:
        stem = voice.id.rsplit(":", 1)[-1].rsplit("/", 1)[-1]
        return CHATTERBOX.get(Path(stem).stem.lower())
    return None


class VoiceGenders:
    """The genders the user set, kept in the engine's data folder."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()

    def _read(self) -> dict[str, Gender]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        return {k: v for k, v in data.items() if v in ("male", "female")}

    def set(self, provider: str, voice: str, gender: Gender | None) -> None:
        with self._lock:
            data = self._read()
            key = f"{provider}/{voice}"
            if gender is None:
                data.pop(key, None)
            else:
                data[key] = gender
            self._path.parent.mkdir(parents=True, exist_ok=True)
            self._path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def apply(self, voices: list[TtsVoice]) -> list[TtsVoice]:
        """Fills in every voice's gender: the user's choice, the provider's, then a table's."""
        with self._lock:
            chosen = self._read()
        for voice in voices:
            user = chosen.get(f"{voice.provider}/{voice.id}")
            voice.gender = user or voice.gender or table_gender(voice)
            voice.gender_set_by_user = user is not None
        return voices
