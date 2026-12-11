"""CLIP's byte-level BPE tokenizer (ADR 0050), without third-party libraries.

The same steps as the model's tokenizer.json: NFC, whitespace collapsed, lowercase; split into
letters, single digits and runs of other characters; bytes mapped to printable characters;
BPE with "</w>" at the end of every word. The web engine has the same code in TypeScript
(app/src/web/providers/clipTokenizer.ts); tests/fixtures/clip_tokens.json keeps both equal
to the reference tokenizer.
"""

from __future__ import annotations

import re
import unicodedata
from functools import lru_cache

START = 49406
END = 49407
CONTEXT = 77

# \p{L}+ | \p{N} | [^\s\p{L}\p{N}]+ — Python's re has no \p{…}: letters are word characters
# that are not digits or "_", numbers are decimal digits.
_SPLIT = re.compile(
    r"<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[^\W\d_]+|\d|(?:[^\w\s]|_)+"
)


def bytes_to_unicode() -> dict[int, str]:
    """GPT-2's map of the 256 bytes to printable characters."""
    printable = (
        list(range(ord("!"), ord("~") + 1))
        + list(range(ord("¡"), ord("¬") + 1))
        + list(range(ord("®"), ord("ÿ") + 1))
    )
    codes = printable[:]
    extra = 0
    for b in range(256):
        if b not in printable:
            printable.append(b)
            codes.append(256 + extra)
            extra += 1
    return {b: chr(c) for b, c in zip(printable, codes, strict=True)}


_BYTES = bytes_to_unicode()


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", text)).lower()


class ClipTokenizer:
    def __init__(self, vocab: dict[str, int], merges: list[str]) -> None:
        self.vocab = vocab
        self.ranks = {
            tuple(line.split()): i
            for i, line in enumerate(m for m in merges if m and not m.startswith("#version"))
        }
        self._bpe = lru_cache(maxsize=20_000)(self._bpe_uncached)

    def _bpe_uncached(self, token: str) -> tuple[str, ...]:
        word = [*token[:-1], token[-1] + "</w>"]
        while len(word) > 1:
            best: tuple[int, int] | None = None
            for i in range(len(word) - 1):
                rank = self.ranks.get((word[i], word[i + 1]))
                if rank is not None and (best is None or rank < best[0]):
                    best = (rank, i)
            if best is None:
                break
            first, second = word[best[1]], word[best[1] + 1]
            merged: list[str] = []
            i = 0
            while i < len(word):
                if i < len(word) - 1 and word[i] == first and word[i + 1] == second:
                    merged.append(first + second)
                    i += 2
                else:
                    merged.append(word[i])
                    i += 1
            word = merged
        return tuple(word)

    def tokens(self, text: str) -> list[int]:
        """Token ids of a text, without the start and end tokens."""
        ids: list[int] = []
        for piece in _SPLIT.findall(normalize(text)):
            if piece == "<|startoftext|>":
                ids.append(START)
                continue
            if piece == "<|endoftext|>":
                ids.append(END)
                continue
            mapped = "".join(_BYTES[b] for b in piece.encode("utf-8"))
            ids.extend(self.vocab.get(part, END) for part in self._bpe(mapped))
        return ids

    def encode(self, text: str) -> list[int]:
        """Model input: start, at most 75 tokens, end."""
        return [START, *self.tokens(text)[: CONTEXT - 2], END]
