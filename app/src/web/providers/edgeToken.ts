// Sec-MS-GEC token, version 2, of the Microsoft Edge read-aloud service.
//
// A TypeScript port of src/edge_tts/drm.py (generate_sec_ms_gec_v2) of the edge-tts library
// 7.4.2, https://github.com/rany2/edge-tts, licensed under the LGPL-3.0 (see docs/licenses.md).
// The constants are copied as they are; the arithmetic uses BigInt so that every step matches
// the Python integers. Speed does not matter here: one token per request.
//
// The service refuses tokens of version 1 (plain SHA-256) since late 2026.


const SHA256_INITIAL: readonly bigint[] = [
  0x6A09E667n, 0xBB67AE85n, 0x3C6EF372n, 0xA54FF53An,
  0x510E527Fn, 0x9B05688Cn, 0x1F83D9ABn, 0x5BE0CD19n,
];

const SHA256_STATE: readonly bigint[] = [
  0xFD9FBEA2n, 0x91243CE7n, 0xBE499094n, 0xCD2E1E0An,
  0x6C006F49n, 0x04BD35ABn, 0xFEB0A7E4n, 0x03EFFBD2n,
];

const SHA256_SCHEDULE: readonly bigint[] = [
  0xEB24BF9En, 0x1558691Fn, 0xA0C09EE2n, 0x0CFA32BAn,
  0xA622EE8Cn, 0xD1DD9491n, 0xC0DD25A0n, 0xF9E70AB6n,
  0xF0C31573n, 0x7058CE4En, 0x7188E606n, 0x00E5AB33n,
  0xD258B060n, 0x72766564n,
];

const SHA256_ROUND_CONSTANTS: readonly bigint[] = [
  0x428A2F98n, 0x71374491n, 0xB5C0FBCFn, 0xE9B5DBA5n,
  0x3956C25Bn, 0x59F111F1n, 0x923F82A4n, 0xAB1C5ED5n,
  0xD807AA98n, 0x12835B01n, 0x243185BEn, 0x550C7DC3n,
  0x72BE5D74n, 0x80DEB1FEn, 0x9BDC06A7n, 0xC19BF174n,
  0xE49B69C1n, 0xEFBE4786n, 0x0FC19DC6n, 0x240CA1CCn,
  0x2DE92C6Fn, 0x4A7484AAn, 0x5CB0A9DCn, 0x76F988DAn,
  0x983E5152n, 0xA831C66Dn, 0xB00327C8n, 0xBF597FC7n,
  0xC6E00BF3n, 0xD5A79147n, 0x06CA6351n, 0x14292967n,
  0x27B70A85n, 0x2E1B2138n, 0x4D2C6DFCn, 0x53380D13n,
  0x650A7354n, 0x766A0ABBn, 0x81C2C92En, 0x92722C85n,
  0xA2BFE8A1n, 0xA81A664Bn, 0xC24B8B70n, 0xC76C51A3n,
  0xD192E819n, 0xD6990624n, 0xF40E3585n, 0x106AA070n,
  0x19A4C116n, 0x1E376C08n, 0x2748774Cn, 0x34B0BCB5n,
  0x391C0CB3n, 0x4ED8AA4An, 0x5B9CCA4Fn, 0x682E6FF3n,
  0x748F82EEn, 0x78A5636Fn, 0x84C87814n, 0x8CC70208n,
  0x90BEFFFAn, 0xA4506CEBn, 0xBEF9A3F7n, 0xC67178F2n,
];

const SHA256_ADJUSTMENT = 0xC9DC06A7n;

const SHA256_SIGMA0_ADJUSTMENT = 0x059C0B80n;

const SHA256_SIGMA1_ADJUSTMENT = 0x000B92C0n;

const SHA256_BLOCK_CONSTANTS: readonly bigint[] = [...SHA256_ROUND_CONSTANTS.slice(0, 14), SHA256_ADJUSTMENT, ...SHA256_ROUND_CONSTANTS.slice(15)];

const CS64_COEFFICIENTS: readonly [bigint, bigint][] = [
  [0xE82E91B1n, 0xB32700D0n],
  [0x44DE24C6n, 0x88DFF51Dn],
  [0x3BEB65BCn, 0x29514038n],
  [0xC89C5933n, 0xB328CBDFn],
  [0x8D1EC211n, 0xD405B4D5n],
  [0x314EF5D5n, 0x26E55F3Cn],
  [0xE92491B1n, 0x607801C6n],
  [0xF0A5B9D5n, 0x82B2C1FBn],
  [0x06064CF3n, 0xFA51A3DAn],
  [0xDA79FA60n, 0x207CC464n],
  [0xBED20560n, 0x3C3C74F3n],
  [0x89F9C9F8n, 0xD2D14B61n],
  [0x35FA38C6n, 0xBB04A2C1n],
  [0xCB49E3C6n, 0xC5626167n],
];

const CS64_FACTOR = 0x82893933n;
const CS64_ADJUSTMENT0 = 0xF2F90B1An;
const CS64_ADJUSTMENT1 = 0x0B1A0000n;

const MASK = 0xffffffffn;
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WIN_EPOCH_S = 11_644_473_600n;

const rol16 = (value: bigint): bigint => {
  const v = value & MASK;
  return ((v << 16n) | (v >> 16n)) & MASK;
};
const sigma0 = (v: bigint): bigint => ((v >> 7n) ^ (v << 25n) ^ (v >> 18n) ^ (v << 14n) ^ (v >> 3n)) & MASK;
const sigma1 = (v: bigint): bigint => ((v >> 17n) ^ (v << 15n) ^ (v >> 19n) ^ (v << 13n) ^ (v >> 10n)) & MASK;

/** Big-endian 32-bit word of `bytes` at `offset`, missing bytes read as zero. */
function wordBE(bytes: Uint8Array, offset: number, length = 4): bigint {
  let value = 0n;
  for (let i = 0; i < length; i++) value = (value << 8n) | BigInt(bytes[offset + i] ?? 0);
  return value;
}

/** SHA-256 rounds from `firstRound` (the drm.py version unrolls them; the result is the same). */
function rounds(state: readonly bigint[], words: readonly bigint[], firstRound = 0): bigint[] {
  let [a, b, c, d, e, f, g, h] = state as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i++) {
    const rotE = e * 0x100000001n;
    const rotA = a * 0x100000001n;
    const t1 = h + ((rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n)) + (g ^ (e & (f ^ g))) + constants[i]! + words[i]!;
    const t2 = ((rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n)) + ((a & b) | (c & (a | b)));
    [a, b, c, d, e, f, g, h] = [(t1 + t2) & MASK, a, b, c, (d + t1) & MASK, e, f, g];
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSchedule(words: bigint[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2]!;
    const y = words[i - 15]!;
    const s1 = (x >> 17n) ^ (x << 15n) ^ (x >> 19n) ^ (x << 13n) ^ (x >> 10n);
    const s0 = (y >> 7n) ^ (y << 25n) ^ (y >> 18n) ^ (y << 14n) ^ (y >> 3n);
    words.push((s1 + words[i - 7]! + s0 + words[i - 16]!) & MASK);
  }
}

/** The state after the first block, which holds a hidden prefix and the first 7 bytes of data. */
function initialState(data: Uint8Array): bigint[] {
  const words: bigint[] = [...Array<bigint>(14).fill(0n), wordBE(data, 0, 3), wordBE(data, 3, 4)];
  for (let i = 16; i < 30; i++) {
    let value = SHA256_SCHEDULE[i - 16]!;
    if (i - 2 >= 14) value += i === 16 ? sigma1(words[i - 2]!) ^ SHA256_SIGMA1_ADJUSTMENT : sigma1(words[i - 2]!);
    if (i - 7 >= 14) value += words[i - 7]!;
    if (i - 15 >= 14) value += i === 29 ? sigma0(words[i - 15]!) ^ SHA256_SIGMA0_ADJUSTMENT : sigma0(words[i - 15]!);
    words.push(value & MASK);
  }
  words.push(
    (sigma1(words[28]!) + words[23]! + sigma0(words[15]!) + words[14]! + SHA256_ADJUSTMENT - SHA256_ROUND_CONSTANTS[14]!) &
      MASK,
  );
  expandSchedule(words, 31);
  const working = rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, i) => (x + working[i]!) & MASK);
}

function sha256Digest(data: Uint8Array): Uint8Array {
  if (data.length < 7) throw new Error("token salt must contain at least seven bytes");
  const length = 57 + data.length;
  const zeros = (((55 - length) % 64) + 64) % 64;
  const padded = new Uint8Array(data.length - 7 + 1 + zeros + 8);
  padded.set(data.subarray(7));
  padded[data.length - 7] = 0x80;
  new DataView(padded.buffer).setBigUint64(padded.length - 8, BigInt(length * 8));
  let state = initialState(data.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words: bigint[] = [];
    for (let i = 0; i < 16; i++) words.push(wordBE(padded, offset + i * 4));
    expandSchedule(words);
    const working = rounds(state, words);
    state = state.map((x, i) => (x + working[i]!) & MASK);
  }
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  state.forEach((x, i) => view.setUint32(i * 4, Number(x)));
  return out;
}

/** Little-endian 32-bit words of `data`, zero-padded to an even count. */
function wordsLE4Even(data: Uint8Array): bigint[] {
  const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
  padded.set(data);
  const view = new DataView(padded.buffer);
  const words: bigint[] = [];
  for (let i = 0; i < padded.length; i += 4) words.push(BigInt(view.getUint32(i, true)));
  if (words.length % 2) words.push(0n);
  return words;
}

function cs64Digest(data: Uint8Array, digest: Uint8Array): [bigint, bigint] {
  const view = new DataView(digest.buffer, digest.byteOffset);
  const keyA = BigInt(view.getUint32(0, true)) | 1n;
  const keyB = BigInt(view.getUint32(4, true)) | 1n;
  const factors = [(keyA * CS64_FACTOR) & MASK, (keyB * CS64_FACTOR) & MASK] as const;
  const terms = CS64_COEFFICIENTS.map(([coefficient], i) => (coefficient * factors[i % 2]!) & MASK);
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);
  const prefixed = new Uint8Array(data.length + 1);
  prefixed.set(data, 1);
  wordsLE4Even(prefixed).forEach((word, i) => {
    let term = word * (i % 2 === 0 ? keyA : keyB);
    let offset = rol16(word) * (i % 2 === 0 ? 0xef0569fbn : 0xc31713dbn);
    if (i === 0) {
      term += CS64_ADJUSTMENT0 * factors[0];
      offset += CS64_ADJUSTMENT1;
    }
    terms.push(term & MASK);
    offsets.push(offset & MASK);
  });
  let swapAcc = 0n;
  let swapLast = 0n;
  let state = 0n;
  let acc = 0n;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i]!;
    const y = terms[i + 1]!;
    let t = rol16((offsets[i]! + x) & MASK);
    let q = (t * 0x76f50f34n) & MASK;
    swapAcc += (rol16(q) * 0xc3efea97n + q) & MASK;
    t = rol16((offsets[i + 1]! + y) & MASK);
    q = (t * 0x1881ce3cn) & MASK;
    swapLast = (rol16(q) * 0x35bd1ec9n + q) & MASK;
    swapAcc = (swapAcc + swapLast) & MASK;

    state = (state * keyA + x) & MASK;
    state = (rol16(state) * 0xcf98b111n) & MASK;
    state = (rol16(state) * 0x87085b9fn) & MASK;
    state = (rol16(state) * 0x12ceb96dn) & MASK;
    state = (rol16(state) * 0x257e1d83n) & MASK;
    acc += state;
    t = (state * keyB + y) & MASK;
    t = (rol16(t) * 0xa27416f5n) & MASK;
    t = (rol16(t) * 0xd38396ffn) & MASK;
    state = (rol16((rol16(t) * 0x7c932b89n) & MASK) * 0xbfa49f69n) & MASK;
    acc = (acc + state) & MASK;
  }
  return [swapLast ^ state, swapAcc ^ acc];
}

const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();

/** The token for a moment: "<16 hex>-<64 hex>", the same for each 5-minute window. */
export function secMsGecV2(nowMs = Date.now()): string {
  let seconds = BigInt(Math.floor(nowMs / 1000)) + WIN_EPOCH_S;
  seconds -= seconds % 300n;
  const data = new TextEncoder().encode(`${seconds * 10_000_000n}${TRUSTED_CLIENT_TOKEN}`);
  const digest = sha256Digest(data);
  const [low, high] = cs64Digest(data, digest);
  const cs = new Uint8Array(8);
  const view = new DataView(cs.buffer);
  view.setUint32(0, Number(low), true);
  view.setUint32(4, Number(high), true);
  return `${hex(cs)}-${hex(digest)}`;
}
