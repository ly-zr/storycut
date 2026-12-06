// Integrated loudness (ITU-R BS.1770-4, EBU R128) of a stereo mix, measured block by block:
// the web twin of the first pass of FFmpeg's loudnorm in the desktop export.

/** K-weighting at 48 kHz: a high shelf, then a high pass (coefficients from BS.1770). */
const STAGES_48K: [number[], number[]][] = [
  [
    [1.53512485958697, -2.69169618940638, 1.19839281085285],
    [1, -1.69065929318241, 0.73248077421585],
  ],
  [
    [1, -2, 1],
    [1, -1.99004745483398, 0.99007225036621],
  ],
];

class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(
    private readonly b: number[],
    private readonly a: number[],
  ) {}

  run(x: number): number {
    const y = this.b[0]! * x + this.b[1]! * this.x1 + this.b[2]! * this.x2 - this.a[1]! * this.y1 - this.a[2]! * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** Collects the mean square of K-weighted audio in 100 ms steps. */
export class LoudnessMeter {
  private readonly filters: Biquad[][];
  private readonly step: number;
  private sum = 0;
  private count = 0;
  private readonly steps: number[] = [];

  constructor(rate: number) {
    if (rate !== 48_000) throw new Error("the loudness meter works at 48 kHz");
    this.step = rate / 10;
    this.filters = [0, 1].map(() => STAGES_48K.map(([b, a]) => new Biquad(b, a)));
  }

  add(left: Float32Array, right: Float32Array): void {
    const [fl, fr] = this.filters as [Biquad[], Biquad[]];
    for (let i = 0; i < left.length; i++) {
      const l = fl[1]!.run(fl[0]!.run(left[i]!));
      const r = fr[1]!.run(fr[0]!.run(right[i]!));
      // Left and right channels both weigh 1.
      this.sum += l * l + r * r;
      if (++this.count === this.step) {
        this.steps.push(this.sum / this.step);
        this.sum = 0;
        this.count = 0;
      }
    }
  }

  /** Mean square of every 400 ms block, overlapping by 75 %. */
  energies(): number[] {
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= this.steps.length; i++) {
      blocks.push((this.steps[i]! + this.steps[i + 1]! + this.steps[i + 2]! + this.steps[i + 3]!) / 4);
    }
    return blocks;
  }
}

const loudness = (energy: number) => -0.691 + 10 * Math.log10(energy);

/** Integrated loudness in LUFS from block energies; -Infinity for silence. */
export function integratedLoudness(blocks: number[]): number {
  const absolute = blocks.filter((e) => e > 0 && loudness(e) > -70);
  if (!absolute.length) return -Infinity;
  const relativeGate = loudness(absolute.reduce((a, b) => a + b, 0) / absolute.length) - 10;
  const gated = absolute.filter((e) => loudness(e) > relativeGate);
  if (!gated.length) return -Infinity;
  return loudness(gated.reduce((a, b) => a + b, 0) / gated.length);
}
