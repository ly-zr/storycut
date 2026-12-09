// CLIP's byte-level BPE tokenizer (ADR 0050), the twin of
// engine/storycut_engine/providers/ranking/clip_tokenizer.py. The fixture
// engine/tests/fixtures/clip_tokens.json keeps both equal to the reference tokenizer.

export const START = 49406;
export const END = 49407;
export const CONTEXT = 77;

const SPLIT = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/gu;

/** GPT-2's map of the 256 bytes to printable characters. */
function bytesToUnicode(): string[] {
  const printable: number[] = [];
  for (let b = 0x21; b <= 0x7e; b++) printable.push(b);
  for (let b = 0xa1; b <= 0xac; b++) printable.push(b);
  for (let b = 0xae; b <= 0xff; b++) printable.push(b);
  const map: string[] = new Array(256);
  for (const b of printable) map[b] = String.fromCodePoint(b);
  let extra = 0;
  for (let b = 0; b < 256; b++) {
    if (map[b] === undefined) map[b] = String.fromCodePoint(256 + extra++);
  }
  return map;
}

const BYTES = bytesToUnicode();
const encoder = new TextEncoder();

export const normalize = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").toLowerCase();

export class ClipTokenizer {
  private readonly ranks = new Map<string, number>();
  private readonly memo = new Map<string, string[]>();

  constructor(
    private readonly vocab: Record<string, number>,
    merges: string[],
  ) {
    let rank = 0;
    for (const line of merges) {
      if (!line || line.startsWith("#version")) continue;
      const [a, b] = line.split(" ");
      this.ranks.set(`${a} ${b}`, rank++);
    }
  }

  private bpe(token: string): string[] {
    const cached = this.memo.get(token);
    if (cached) return cached;
    const chars = [...token];
    let word = [...chars.slice(0, -1), `${chars[chars.length - 1]}</w>`];
    while (word.length > 1) {
      let best = -1;
      let bestRank = Infinity;
      for (let i = 0; i < word.length - 1; i++) {
        const rank = this.ranks.get(`${word[i]} ${word[i + 1]}`);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          best = i;
        }
      }
      if (best < 0) break;
      const first = word[best]!;
      const second = word[best + 1]!;
      const merged: string[] = [];
      for (let i = 0; i < word.length; ) {
        if (i < word.length - 1 && word[i] === first && word[i + 1] === second) {
          merged.push(first + second);
          i += 2;
        } else {
          merged.push(word[i]!);
          i += 1;
        }
      }
      word = merged;
    }
    if (this.memo.size > 20_000) this.memo.clear();
    this.memo.set(token, word);
    return word;
  }

  /** Token ids of a text, without the start and end tokens. */
  tokens(text: string): number[] {
    const ids: number[] = [];
    for (const piece of normalize(text).match(SPLIT) ?? []) {
      if (piece === "<|startoftext|>") ids.push(START);
      else if (piece === "<|endoftext|>") ids.push(END);
      else {
        const mapped = Array.from(encoder.encode(piece), (b) => BYTES[b]!).join("");
        for (const part of this.bpe(mapped)) ids.push(this.vocab[part] ?? END);
      }
    }
    return ids;
  }

  /** Model input: start, at most 75 tokens, end. */
  encode(text: string): number[] {
    return [START, ...this.tokens(text).slice(0, CONTEXT - 2), END];
  }
}
