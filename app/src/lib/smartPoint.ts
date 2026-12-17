// "Smart point" (roadmap 2026-12-16, ADR 0116): finds the main thing of a picture — a face or
// the most striking object — to become the focus point of its motion. No neural network: a
// saliency map of a small copy (detail, colour that stands out, skin tones), a gentle pull to
// the centre, blurred, and the weighted centre of its brightest part. Same code on the
// desktop and in the web version.

/** Side of the copy the search works on, in pixels. */
export const SMART_SIZE = 96;

const isSkin = (r: number, g: number, b: number): boolean =>
  r > 95 && g > 40 && b > 20 && r > g && r > b && r - Math.min(g, b) > 15 && Math.abs(r - g) > 15;

function boxBlur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < w) {
          s += src[y * w + xx]!;
          n++;
        }
      }
      tmp[y * w + x] = s / n;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = y + k;
        if (yy >= 0 && yy < h) {
          s += tmp[yy * w + x]!;
          n++;
        }
      }
      out[y * w + x] = s / n;
    }
  return out;
}

/** The main point of RGBA pixels of a w×h picture, as shares 0..1 of its width and height. */
export function findMainPoint(data: Uint8ClampedArray | Uint8Array, w: number, h: number): { cx: number; cy: number } {
  const n = w * h;
  if (n === 0) return { cx: 0.5, cy: 0.5 };
  const lum = new Float32Array(n);
  let mr = 0;
  let mg = 0;
  let mb = 0;
  let skinCount = 0;
  const skin = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4]!;
    const g = data[i * 4 + 1]!;
    const b = data[i * 4 + 2]!;
    lum[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    mr += r;
    mg += g;
    mb += b;
    if (isSkin(r, g, b)) {
      skin[i] = 1;
      skinCount++;
    }
  }
  mr /= n;
  mg /= n;
  mb /= n;
  // Skin counts only as a patch, not when most of the picture is warm (sand, sunset).
  const skinShare = skinCount / n;
  const skinWeight = skinShare > 0.005 && skinShare < 0.35 ? 1.2 : 0;
  const local = boxBlur(lum, w, h, 2);
  const raw = new Float32Array(n);
  const sigma = 0.45;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const detail = Math.abs(lum[i]! - local[i]!) * 4;
      const r = data[i * 4]!;
      const g = data[i * 4 + 1]!;
      const b = data[i * 4 + 2]!;
      const colour = Math.hypot(r - mr, g - mg, b - mb) / 255;
      const dx = x / Math.max(1, w - 1) - 0.5;
      const dy = y / Math.max(1, h - 1) - 0.5;
      const centre = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
      raw[i] = (detail + colour + skinWeight * skin[i]!) * centre;
    }
  const map = boxBlur(raw, w, h, Math.max(2, Math.round(Math.min(w, h) / 16)));
  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, map[i]!);
  if (max <= 0) return { cx: 0.5, cy: 0.5 };
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = map[y * w + x]! - 0.75 * max;
      if (v <= 0) continue;
      sx += (x + 0.5) * v;
      sy += (y + 0.5) * v;
      sw += v;
    }
  const round = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  return { cx: round(sx / sw / w), cy: round(sy / sw / h) };
}

/** The main point of a picture file (any image the browser decodes). */
export async function findMainPointOf(blob: Blob): Promise<{ cx: number; cy: number }> {
  const bitmap = await createImageBitmap(blob);
  const k = SMART_SIZE / Math.max(bitmap.width, bitmap.height);
  const w = Math.max(1, Math.round(bitmap.width * k));
  const h = Math.max(1, Math.round(bitmap.height * k));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return findMainPoint(ctx.getImageData(0, 0, w, h).data, w, h);
}
