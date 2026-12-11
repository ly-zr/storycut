// Silhouettes of army units by era (docs/motion-design.md#обозначения-армий): a matrix of eras
// and arms of service. A silhouette is a set of closed outlines in its own units: it stands on
// the ground at y = 0, faces right (+x), and a man is about 100 high. Filled outlines run
// clockwise and holes counter-clockwise (screen axes), so one non-zero fill draws the whole
// figure with its gaps (wheel spokes, gun ports). Themes fill, stroke or engrave the outline
// in their own way; the outline itself is content, like the words of a caption.

export const ERAS = ["ancient", "medieval", "earlyModern", "linear", "midCentury", "ww1", "ww2", "modern"] as const;
export type Era = (typeof ERAS)[number];

/** Infantry; cavalry (armour from the First World War); artillery; fleet; aviation. */
export const ARMS = ["infantry", "cavalry", "artillery", "fleet", "air"] as const;
export type Arm = (typeof ARMS)[number];

export type Pt = readonly [number, number];

export interface Part {
  pts: Pt[];
  hole: boolean;
}

export interface Silhouette {
  parts: Part[];
  /** Bounds of the outline: left, top, right, bottom. */
  box: [number, number, number, number];
}

/** What an outline is traced into: a Path2D or a canvas context. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
}

// -- geometry -------------------------------------------------------------------------------

/** Twice the signed area: positive when the points run clockwise on screen (y down). */
const area2 = (pts: readonly Pt[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return a;
};

const arcPts = (cx: number, cy: number, rx: number, ry: number, a0 = 0, a1 = Math.PI * 2, rot = 0): Pt[] => {
  const n = Math.max(6, Math.ceil((Math.abs(a1 - a0) / (Math.PI * 2)) * 28));
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const out: Pt[] = [];
  const full = Math.abs(a1 - a0) >= Math.PI * 2 - 1e-9;
  for (let i = 0; i < (full ? n : n + 1); i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry;
    out.push([cx + x * c - y * s, cy + x * s + y * c]);
  }
  return out;
};

/** Points of a quadratic curve from p0 to p2 bent towards p1 (p0 itself left out). */
const quad = (p0: Pt, p1: Pt, p2: Pt, n = 8): Pt[] => {
  const out: Pt[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
  }
  return out;
};

class Shape {
  readonly parts: Part[] = [];

  add(pts: Pt[], hole = false): this {
    const cw = area2(pts) > 0;
    this.parts.push({ pts: cw === !hole ? pts : [...pts].reverse(), hole });
    return this;
  }
  poly(...pts: Pt[]): this {
    return this.add(pts);
  }
  hole(...pts: Pt[]): this {
    return this.add(pts, true);
  }
  circle(cx: number, cy: number, r: number, hole = false): this {
    return this.add(arcPts(cx, cy, r, r), hole);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number, rot = 0): this {
    return this.add(arcPts(cx, cy, rx, ry, 0, Math.PI * 2, rot));
  }
  /** The upper half of an ellipse (a dome), closed along its base. */
  dome(cx: number, cy: number, rx: number, ry: number): this {
    return this.add(arcPts(cx, cy, rx, ry, Math.PI, Math.PI * 2));
  }
  /** A bar from (x1, y1) to (x2, y2), `w1` wide at its start and `w2` at its end. */
  stick(x1: number, y1: number, x2: number, y2: number, w1: number, w2 = w1): this {
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = -(y2 - y1) / len;
    const ny = (x2 - x1) / len;
    return this.poly(
      [x1 + (nx * w1) / 2, y1 + (ny * w1) / 2],
      [x2 + (nx * w2) / 2, y2 + (ny * w2) / 2],
      [x2 - (nx * w2) / 2, y2 - (ny * w2) / 2],
      [x1 - (nx * w1) / 2, y1 - (ny * w1) / 2],
    );
  }
  /** A box `len` long and `th` thick centred at (cx, cy), turned by `angle` (radians). */
  rbox(cx: number, cy: number, len: number, th: number, angle: number): this {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const pt = (x: number, y: number): Pt => [cx + x * c - y * s, cy + x * s + y * c];
    return this.poly(pt(-len / 2, -th / 2), pt(len / 2, -th / 2), pt(len / 2, th / 2), pt(-len / 2, th / 2));
  }
  /** A wheel with a rim, a hub and `spokes` spokes (0: a solid wheel with a hub hole). */
  wheel(cx: number, cy: number, r: number, spokes: number, rim = 2.2): this {
    this.circle(cx, cy, r);
    if (spokes === 0) return this.circle(cx, cy, r * 0.3, true);
    this.circle(cx, cy, r - rim, true);
    for (let i = 0; i < spokes / 2; i++) {
      const a = (i / spokes) * Math.PI * 2;
      const dx = Math.cos(a) * (r - rim / 2);
      const dy = Math.sin(a) * (r - rim / 2);
      this.stick(cx - dx, cy - dy, cx + dx, cy + dy, 1.3);
    }
    return this.circle(cx, cy, r * 0.22);
  }
  /** A row of small rectangular holes (gun ports, windows). */
  ports(x0: number, x1: number, y: number, step: number, w = 3, h = 2.6): this {
    for (let x = x0; x <= x1 + 1e-9; x += step) this.hole([x, y], [x + w, y], [x + w, y + h], [x, y + h]);
    return this;
  }
}

// -- people and horses -----------------------------------------------------------------------

type Torso = "plain" | "skirt" | "surcoat" | "coat" | "bulky";
type Helmet = "crest" | "greatHelm" | "morion" | "shako" | "kepi" | "brodie" | "steel" | "combat";

/** A helmet or hat on a head centred at (hx, hy) (head radius 6.5). */
function helmet(s: Shape, kind: Helmet, hx: number, hy: number): void {
  switch (kind) {
    case "crest":
      s.circle(hx, hy - 1, 7.8);
      s.poly([hx - 7, hy], [hx + 8, hy], [hx + 7, hy + 7], [hx + 2, hy + 7], [hx + 2, hy + 2], [hx - 7, hy + 5]);
      s.add(arcPts(hx - 2, hy - 7, 11, 8, Math.PI * 1.05, Math.PI * 1.95));
      s.poly([hx - 13, hy - 8], [hx - 8, hy - 8], [hx - 10, hy - 1]);
      break;
    case "greatHelm":
      s.poly([hx - 8, hy - 10], [hx + 8.5, hy - 10], [hx + 9, hy + 8], [hx - 8, hy + 8]);
      s.hole([hx + 1.5, hy - 2.5], [hx + 8, hy - 2.5], [hx + 8, hy - 1], [hx + 1.5, hy - 1]);
      break;
    case "morion":
      s.dome(hx, hy - 3, 7, 6);
      s.add([[hx - 13, hy - 6], ...quad([hx - 13, hy - 6], [hx, hy - 1], [hx + 14, hy - 6]), [hx + 12, hy - 2], ...quad([hx + 12, hy - 2], [hx, hy + 2], [hx - 11, hy - 2])]);
      s.poly([hx - 5, hy - 7], [hx, hy - 14], [hx + 5, hy - 7]);
      break;
    case "shako":
      s.poly([hx - 6, hy - 4], [hx + 7, hy - 4], [hx + 8.5, hy - 19], [hx - 5.5, hy - 19]);
      s.stick(hx + 5, hy - 4, hx + 12, hy - 2.5, 1.8);
      s.stick(hx - 3, hy - 18, hx - 3.5, hy - 29, 2.2, 3.4);
      break;
    case "kepi":
      s.poly([hx - 6.5, hy - 3.5], [hx + 7, hy - 3.5], [hx + 9, hy - 11], [hx - 4, hy - 10]);
      s.stick(hx + 4, hy - 3.6, hx + 12, hy - 2.4, 1.8);
      break;
    case "brodie":
      s.dome(hx, hy - 3, 6.8, 6);
      s.ellipse(hx, hy - 3, 12.5, 1.8);
      break;
    case "steel":
      s.dome(hx - 0.5, hy - 2, 8, 7.5);
      s.poly([hx - 8.5, hy - 2.2], [hx + 7.8, hy - 2.2], [hx + 8.5, hy + 1], [hx - 10.5, hy + 3]);
      break;
    case "combat":
      s.dome(hx - 0.5, hy - 2, 8.6, 8);
      s.poly([hx - 9, hy - 2.2], [hx + 8.2, hy - 2.2], [hx + 8, hy + 1.5], [hx - 9, hy + 1.5]);
      s.poly([hx + 6, hy - 6], [hx + 11, hy - 6], [hx + 11, hy - 1], [hx + 6, hy - 1]);
      break;
  }
}

/** A man on foot, facing right; arms and weapons are added by the caller. */
function man(s: Shape, torso: Torso, hat: Helmet): void {
  s.circle(1, -88, 6.5);
  s.stick(0, -83, 0.5, -77, 4.5);
  if (torso === "bulky") {
    s.poly([-9, -80], [10, -80], [9, -50], [-8, -50]);
    s.poly([-16, -78], [-8, -78], [-8, -56], [-15, -58]);
  } else s.poly([-7, -79], [8, -79], [7, -50], [-6, -50]);
  if (torso === "skirt") s.poly([-7, -53], [7, -53], [11, -38], [-10, -38]);
  if (torso === "surcoat") s.poly([-8, -60], [8, -60], [12, -30], [-11, -30]);
  if (torso === "coat") s.poly([-6, -58], [2, -58], [-5, -31], [-12, -33]);
  s.stick(-2, -52, -8, -3, 6.2, 4.6);
  s.stick(3, -52, 9, -3, 6.2, 4.6);
  s.poly([-12, -5], [-4, -5], [-3, 0], [-13, 0]);
  s.poly([6, -5], [13, -5], [15, 0], [5, 0]);
  helmet(s, hat, 1, -88);
}

/** A horse, facing right; `cloth` drapes it in a caparison. */
function horse(s: Shape, cloth = false): void {
  s.ellipse(0, -46, 30, 12.5);
  s.ellipse(20, -48, 11, 12);
  s.ellipse(-20, -47, 12, 13);
  s.poly([18, -55], [30, -81], [39, -78], [31, -47]);
  s.poly([29, -83], [36, -87], [51, -71], [49, -65], [42, -66], [32, -72]);
  s.poly([32, -85], [33.5, -93], [36.5, -86]);
  s.poly([25, -80], [20, -66], [16, -56], [22, -58], [28, -72]);
  s.stick(23, -40, 27, -4, 5, 3.2);
  s.stick(15, -40, 10, -16, 5, 3.6);
  s.stick(10, -16, 14, -4, 3.6, 3.2);
  s.stick(-22, -40, -29, -4, 5.5, 3.2);
  s.stick(-15, -40, -11, -4, 5.5, 3.2);
  for (const x of [27, 14, -29, -11]) s.poly([x - 3, -4], [x + 3, -4], [x + 3.5, 0], [x - 3.5, 0]);
  s.poly([-30, -54], [-38, -50], [-43, -26], [-36, -34], [-31, -46]);
  if (cloth) {
    const hem: Pt[] = [];
    for (let i = 0; i <= 11; i++) hem.push([32 - i * 6, -28 + (i % 2) * 3]);
    s.add([[-34, -60], [32, -60], ...hem]);
  }
}

/** A rider sitting on a horse (head centred at (1, -91)). */
function rider(s: Shape, hat: Helmet): void {
  s.stick(-2, -58, 9, -49, 6.5, 5.5);
  s.stick(9, -49, 7, -35, 5, 4);
  s.poly([-7, -60], [5, -60], [5, -84], [-5, -84]);
  s.circle(1, -91, 6.2);
  helmet(s, hat, 1, -91);
}

/** A leaf-shaped spearhead at the end of a shaft from (x1, y1) to (x2, y2). */
function spearhead(s: Shape, x1: number, y1: number, x2: number, y2: number, len = 9): void {
  const l = Math.hypot(x2 - x1, y2 - y1);
  const ux = (x2 - x1) / l;
  const uy = (y2 - y1) / l;
  s.poly([x2 - uy * 2.4, y2 + ux * 2.4], [x2 + ux * len, y2 + uy * len], [x2 + uy * 2.4, y2 - ux * 2.4], [x2 - ux * 2, y2 - uy * 2]);
}

// -- the matrix ----------------------------------------------------------------------------

type Draw = (s: Shape) => void;

const INFANTRY: Record<Era, Draw> = {
  ancient: (s) => {
    man(s, "skirt", "crest");
    s.stick(-4, -76, -8, -56, 4.5);
    s.stick(13, -116, 11, 0, 2.2);
    spearhead(s, 11, 0, 13, -116);
    s.circle(8, -63, 15);
  },
  medieval: (s) => {
    man(s, "surcoat", "greatHelm");
    s.stick(-3, -76, -6, -64, 4.5);
    s.stick(-6, -64, -2, -110, 2.6, 1.2);
    s.stick(-10, -68, -2, -66, 1.8);
    s.poly([0, -79], [17, -79], [17, -63], [8.5, -40], [0, -63]);
  },
  earlyModern: (s) => {
    man(s, "plain", "morion");
    s.poly([-7, -80], [9, -80], [10, -60], [-6, -58]);
    s.stick(3, -76, 14, -67, 4.5);
    s.stick(-3, -76, -12, -63, 4.5);
    s.stick(-30, -59, 64, -80, 2.2, 1.6);
    spearhead(s, -30, -59, 64, -80, 8);
  },
  linear: (s) => {
    man(s, "coat", "shako");
    s.stick(4, -77, 9, -59, 4.5);
    s.stick(-3, -76, -6, -56, 4.5);
    s.stick(5, -48, 12, -112, 3.6, 2.2);
    s.stick(12, -112, 13.2, -127, 1.2, 0.5);
    s.stick(-6, -78, 7, -52, 1.8);
  },
  midCentury: (s) => {
    man(s, "plain", "kepi");
    s.stick(5, -77, 11, -63, 4.5);
    s.stick(-3, -76, 0, -58, 4.5);
    s.stick(-9, -50, 22, -98, 3.6, 2.2);
    s.poly([-15, -77], [-8, -77], [-8, -60], [-14, -60]);
  },
  ww1: (s) => {
    man(s, "plain", "brodie");
    s.stick(4, -77, 15, -64, 4.5);
    s.stick(-3, -76, -1, -60, 4.5);
    s.stick(-8, -56, 31, -71, 3.6, 2.4);
    s.stick(31, -71, 44, -76, 1.2, 0.5);
    s.poly([-15, -78], [-7, -78], [-7, -58], [-14, -60]);
  },
  ww2: (s) => {
    man(s, "plain", "steel");
    s.stick(4, -77, 14, -68, 4.5);
    s.stick(-3, -76, 2, -62, 4.5);
    s.stick(-8, -60, 28, -73, 3.8, 2.6);
    s.stick(10, -66, 12, -57, 2.6);
    s.poly([-15, -76], [-7, -76], [-7, -60], [-15, -62]);
  },
  modern: (s) => {
    man(s, "bulky", "combat");
    s.stick(5, -77, 13, -70, 4.8);
    s.stick(-3, -76, 4, -66, 4.8);
    s.stick(-4, -66, 10, -70, 4.6, 3.6);
    s.stick(9, -70, 33, -72, 3.6, 2.6);
    s.poly([14, -76.5], [23, -76.5], [23, -72.5], [14, -72.5]);
    s.stick(17, -70, 19, -62, 2.6);
  },
};

const CAVALRY: Record<Era, Draw> = {
  ancient: (s) => {
    horse(s);
    rider(s, "crest");
    s.stick(2, -80, 11, -75, 4);
    s.stick(-20, -66, 44, -104, 2.1);
    spearhead(s, -20, -66, 44, -104);
  },
  medieval: (s) => {
    horse(s, true);
    rider(s, "greatHelm");
    s.stick(2, -80, 9, -73, 4);
    s.stick(-26, -72, 82, -77, 3.2, 1.2);
    s.poly([-12, -82], [0, -82], [0, -70], [-6, -58], [-12, -70]);
  },
  earlyModern: (s) => {
    horse(s);
    rider(s, "morion");
    s.poly([-7, -84], [6, -84], [7, -66], [-6, -64]);
    s.stick(2, -80, 9, -87, 4);
    s.stick(9, -88, 24, -116, 2.2, 1);
  },
  linear: (s) => {
    horse(s);
    rider(s, "shako");
    s.stick(2, -80, 7, -92, 4);
    s.add([[6, -92], ...quad([6, -92], [-2, -112], [-14, -122], 8), [-13, -120], ...quad([-13, -120], [-1, -110], [8, -93], 8)]);
    s.poly([-5, -84], [-12, -76], [-10, -64], [-5, -66]);
  },
  midCentury: (s) => {
    horse(s);
    rider(s, "kepi");
    s.stick(2, -80, 12, -78, 4);
    s.stick(12, -78, 46, -88, 2.2, 1);
  },
  ww1: (s) => {
    // A rhomboid tank of 1916.
    s.poly([-46, -20], [-34, -2], [36, -2], [56, -40], [47, -47], [-37, -37]);
    s.hole([-28, -27], [30, -27], [40, -34], [-28, -32]);
    s.poly([-12, -31], [12, -31], [14, -14], [-10, -14]);
    s.stick(12, -23, 28, -23, 2.6);
    s.poly([-9, -37], [8, -37], [8, -44], [-6, -44]);
    s.stick(-46, -20, -58, -12, 1.6);
    s.wheel(-56, -10, 5, 0);
  },
  ww2: (s) => {
    s.poly([-41, -16], [38, -16], [45, -10], [38, -2], [-36, -2], [-45, -9]);
    for (let x = -30; x <= 30; x += 12) s.circle(x, -8.5, 4, true);
    s.poly([-38, -16], [41, -16], [37, -27], [-36, -27]);
    s.poly([-17, -27], [15, -27], [11, -40], [-13, -40]);
    s.stick(12, -33, 54, -34, 3.4, 2.6);
    s.stick(52, -34, 56, -34, 4.4);
    s.stick(-10, -40, -12, -46, 4);
  },
  modern: (s) => {
    s.poly([-46, -14], [44, -14], [50, -9], [44, -2], [-42, -2], [-50, -8]);
    for (let x = -36; x <= 36; x += 12) s.circle(x, -7.5, 3.6, true);
    s.poly([-46, -14], [46, -14], [52, -22], [-43, -24]);
    s.poly([-24, -24], [16, -24], [28, -30], [16, -37], [-22, -36]);
    s.stick(24, -30, 78, -31.5, 3.2, 2.6);
    s.stick(-18, -36, -21, -56, 0.9);
    s.poly([-6, -37], [4, -37], [3, -41], [-5, -41]);
  },
};

const ARTILLERY: Record<Era, Draw> = {
  ancient: (s) => {
    // An onager: a torsion frame throwing from a sling cup.
    s.poly([-38, -14], [36, -14], [36, -7], [-38, -7]);
    s.poly([-36, -7], [-30, -7], [-30, 0], [-36, 0]);
    s.poly([28, -7], [34, -7], [34, 0], [28, 0]);
    s.stick(8, -14, 10, -44, 4.2);
    s.stick(3, -43, 17, -43, 4);
    s.stick(-14, -13, 21, -55, 3.8, 2.6);
    s.circle(22, -58, 4.6);
    s.stick(-24, -14, -24, -24, 5);
  },
  medieval: (s) => {
    // A counterweight trebuchet, just thrown.
    s.stick(-30, -3, 30, -3, 5);
    s.stick(-20, -3, 0, -72, 4.2, 3.4);
    s.stick(20, -3, 0, -72, 4.2, 3.4);
    s.stick(-10, -36, 10, -36, 3);
    s.stick(-20, -59, 44, -101, 3.8, 2.4);
    s.circle(0, -72, 3.2);
    s.stick(-20, -59, -20, -50, 1.6);
    s.poly([-30, -50], [-10, -50], [-12, -32], [-28, -32]);
    s.stick(44, -101, 50, -82, 1);
    s.circle(50, -80, 3.4);
  },
  earlyModern: (s) => {
    s.poly([-38, -3], [-30, -3], [6, -20], [-4, -24]);
    s.stick(-16, -25, 34, -31, 10, 6.5);
    s.stick(32, -31, 38, -31.6, 8.5);
    s.circle(-18, -25, 4.2);
    s.wheel(2, -11, 11, 0);
  },
  linear: (s) => {
    s.stick(-42, -3, 0, -16, 5, 6.5);
    s.stick(-9, -21, 38, -25, 7, 4.6);
    s.stick(36, -25, 41, -25.3, 6.4);
    s.circle(-11, -21, 3.6);
    s.wheel(0, -15, 15, 12);
  },
  midCentury: (s) => {
    s.stick(-44, -3, 0, -16, 4.6, 6);
    s.stick(-11, -21, 48, -25, 6, 3.6);
    s.stick(-9, -21, 6, -22, 8.6);
    s.circle(-13, -21, 3.4);
    s.wheel(0, -15, 15, 14, 1.8);
  },
  ww1: (s) => {
    s.stick(-46, -3, -2, -14, 4.6, 5.6);
    s.stick(-7, -26, 46, -34, 4.8, 3.6);
    s.poly([-5, -9], [10, -9], [12, -40], [-2, -38]);
    s.wheel(0, -13, 13, 12, 1.8);
  },
  ww2: (s) => {
    s.stick(-56, -2, -4, -14, 4, 5.8);
    s.stick(-50, -3, -40, -3, 4);
    s.stick(-10, -21, 40, -55, 5.6, 4.2);
    s.rbox(40, -55, 7, 7.5, Math.atan2(-34, 50));
    s.poly([-4, -12], [12, -12], [12, -34], [0, -32]);
    s.wheel(0, -12, 12, 0);
  },
  modern: (s) => {
    // A rocket launcher on a truck.
    s.stick(-46, -13, 50, -13, 7);
    s.poly([30, -10], [50, -10], [52, -22], [46, -34], [30, -34]);
    s.hole([35, -30], [45, -30], [49, -22], [35, -22]);
    s.rbox(-14, -28, 58, 15, -0.36);
    s.stick(-14, -16, -8, -26, 5);
    for (const x of [-36, -21, 38]) s.wheel(x, -7, 7, 0);
  },
};

const FLEET: Record<Era, Draw> = {
  ancient: (s) => {
    // A trireme: a long low hull with a ram, oars and one square sail.
    s.poly([-64, -32], [-57, -27], [-48, -13], [46, -13], [52, -9], [66, -3], [50, 0], [-44, 0], [-54, -8], [-66, -28]);
    for (let x = -38; x <= 38; x += 7.6) s.stick(x, -6, x - 7, 9, 1.4);
    s.stick(0, -13, 0, -72, 2.4);
    s.stick(-19, -66, 19, -66, 2);
    s.add([[-18, -66], [18, -66], ...quad([18, -66], [22, -50], [17, -34]), ...quad([-17, -34], [-14, -50], [-18, -66])]);
  },
  medieval: (s) => {
    // A cog: castles fore and aft, one mast, a big billowing sail.
    s.poly([-40, -26], [40, -26], [36, -6], [26, 0], [-28, 0], [-38, -8]);
    s.poly([-43, -26], [-22, -26], [-22, -37], [-43, -37]);
    s.poly([26, -26], [43, -26], [44, -35], [26, -35]);
    s.stick(0, -26, 0, -100, 2.8);
    s.stick(-27, -92, 27, -92, 2.2);
    s.add([[-25, -92], [25, -92], ...quad([25, -92], [34, -66], [26, -42]), ...quad([-26, -42], [-20, -66], [-25, -92])]);
    s.stick(0, -100, 9, -104, 3);
  },
  earlyModern: (s) => {
    // A galleon: a high stern castle, three masts, a bowsprit.
    s.poly([-54, -48], [-30, -48], [-26, -30], [40, -24], [52, -30], [46, -8], [30, 0], [-40, 0], [-52, -14]);
    s.stick(46, -27, 72, -43, 1.8);
    for (const [x, h] of [
      [-30, 92],
      [0, 116],
      [26, 98],
    ] as const) {
      s.stick(x, -30, x, -h, 2.2);
      const top = -h + 6;
      const mid = -30 - (h - 30) * 0.5;
      s.add([[x - 14, top], [x + 14, top], ...quad([x + 14, top], [x + 18, (top + mid) / 2], [x + 13, mid - 3]), [x - 13, mid - 3], ...quad([x - 13, mid - 3], [x - 10, (top + mid) / 2], [x - 14, top])]);
      s.add([[x - 18, mid + 1], [x + 18, mid + 1], ...quad([x + 18, mid + 1], [x + 23, mid + 13], [x + 17, -38]), [x - 17, -38], ...quad([x - 17, -38], [x - 13, mid + 13], [x - 18, mid + 1])]);
    }
  },
  linear: (s) => {
    // A ship of the line: three masts of square sails, two decks of gun ports.
    s.poly([-60, -40], [-50, -40], [-46, -32], [50, -28], [60, -32], [54, -8], [40, 0], [-50, 0], [-58, -14]);
    s.ports(-44, 40, -24, 9.2);
    s.ports(-40, 36, -15, 9.2);
    s.stick(56, -30, 80, -46, 1.8);
    for (const [x, h] of [
      [-32, 106],
      [0, 128],
      [30, 112],
    ] as const) {
      s.stick(x, -32, x, -h, 2.2);
      const span = h - 38;
      for (let k = 0; k < 3; k++) {
        const top = -h + 4 + (span / 3) * k;
        const bot = top + span / 3 - 3;
        const w = 11 + k * 4;
        s.add([[x - w, top], [x + w, top], ...quad([x + w, top], [x + w + 4, (top + bot) / 2], [x + w - 1, bot]), [x - w + 1, bot], ...quad([x - w + 1, bot], [x - w + 3, (top + bot) / 2], [x - w, top])]);
      }
    }
    s.poly([-32, -106], [-20, -103], [-32, -100]);
  },
  midCentury: (s) => {
    // An ironclad: a low hull, an armoured casemate, a funnel.
    s.poly([-58, -9], [52, -9], [62, 0], [-52, 0]);
    s.poly([-28, -9], [24, -9], [17, -22], [-21, -22]);
    s.ports(-16, 10, -17, 9, 3.4, 3);
    s.poly([-4, -22], [5, -22], [5, -40], [-4, -40]);
    s.stick(-20, -22, -20, -56, 1.6);
    s.stick(-26, -48, -14, -48, 1.2);
    s.stick(30, -9, 34, -26, 1.4);
  },
  ww1: (s) => {
    // A dreadnought: tripod mast, two funnels, four turrets.
    s.poly([-68, -11], [58, -12], [72, -16], [64, 0], [-62, 0]);
    s.poly([-20, -12], [24, -12], [22, -24], [-18, -24]);
    s.poly([-6, -24], [2, -24], [2, -42], [-6, -42]);
    s.poly([8, -24], [16, -24], [16, -40], [8, -40]);
    s.stick(26, -24, 30, -66, 2);
    s.stick(34, -24, 30, -66, 2);
    s.poly([25, -66], [35, -66], [35, -72], [25, -72]);
    for (const [x, d] of [
      [-52, -1],
      [-36, -1],
      [40, 1],
      [54, 1],
    ] as const) {
      s.poly([x - 6, -12], [x + 6, -12], [x + 5, -18], [x - 5, -18]);
      s.stick(x, -15.5, x + d * 16, -16.5, 1.6);
    }
    s.stick(-30, -24, -30, -54, 1.6);
  },
  ww2: (s) => {
    // A battleship: a tower superstructure, one raked funnel, long guns.
    s.poly([-72, -10], [62, -10], [76, -17], [68, 0], [-66, 0]);
    s.poly([-22, -10], [28, -10], [24, -22], [-18, -22]);
    s.poly([10, -22], [24, -22], [22, -40], [18, -48], [12, -48]);
    s.poly([14, -48], [20, -48], [20, -58], [14, -58]);
    s.poly([-12, -22], [0, -22], [-4, -42], [-14, -42]);
    s.stick(18, -58, 18, -70, 1.4);
    for (const [x, d, h] of [
      [-54, -1, 0],
      [36, 1, 0],
      [50, 1, 4],
    ] as const) {
      s.poly([x - 7, -10 - h], [x + 7, -10 - h], [x + 6, -17 - h], [x - 6, -17 - h]);
      s.stick(x, -14 - h, x + d * 22, -15.5 - h, 1.8, 1.4);
    }
    s.stick(-40, -10, -42, -20, 1.4);
  },
  modern: (s) => {
    // A destroyer: an angular stealth superstructure, a mast, a bow gun.
    s.poly([-64, -10], [58, -10], [72, -17], [62, 0], [-60, 0]);
    s.poly([-34, -10], [22, -10], [18, -26], [2, -32], [-28, -27]);
    s.poly([-2, -32], [8, -32], [5, -56], [1, -56]);
    s.stick(3, -56, 3, -66, 1);
    s.stick(-4, -46, 10, -46, 1.2);
    s.poly([36, -10], [46, -10], [44, -15], [38, -15]);
    s.stick(42, -13, 56, -15, 1.4, 1);
    s.poly([-28, -27], [-16, -27], [-17, -36], [-26, -36]);
  },
};

const balloon: Draw = (s) => {
  s.circle(0, -74, 22);
  s.poly([-17, -60], [17, -60], [6, -42], [-6, -42]);
  s.stick(-6, -43, -5, -31, 1);
  s.stick(6, -43, 5, -31, 1);
  s.poly([-7, -31], [7, -31], [6, -21], [-6, -21]);
};

const AIR: Partial<Record<Era, Draw>> = {
  linear: balloon,
  midCentury: balloon,
  ww1: (s) => {
    // A biplane.
    s.poly([-44, -32], [-36, -36], [20, -38], [30, -36], [30, -28], [20, -26], [-36, -29]);
    s.poly([-44, -32], [-48, -48], [-39, -47], [-34, -34]);
    s.stick(-48, -31, -30, -31, 2);
    s.stick(-10, -52, 24, -52, 3.4);
    s.stick(-8, -27, 22, -27, 3);
    s.stick(0, -52, 2, -28, 1.2);
    s.stick(18, -52, 18, -28, 1.2);
    s.stick(32, -48, 32, -16, 2.2);
    s.stick(12, -26, 14, -14, 1.3);
    s.wheel(14, -12, 4.5, 0);
  },
  ww2: (s) => {
    s.poly([-48, -33], [-20, -36], [14, -39], [30, -37], [36, -33], [30, -28], [-20, -28], [-48, -31]);
    s.dome(4, -38, 10, 5.5);
    s.poly([-48, -32], [-52, -52], [-42, -50], [-32, -35]);
    s.stick(-52, -31, -36, -31, 2.2);
    s.poly([-6, -31], [18, -31], [20, -27.5], [-8, -26.5]);
    s.ellipse(37, -33, 3.6, 3);
    s.stick(39, -48, 39, -18, 1.8);
  },
  modern: (s) => {
    s.poly([-52, -31], [-44, -37], [10, -39], [32, -37], [62, -33], [32, -29], [-44, -26]);
    s.dome(20, -38.5, 11, 4.5);
    s.poly([-50, -35], [-58, -60], [-46, -60], [-30, -37]);
    s.poly([-28, -30], [10, -30], [-18, -21], [-36, -23]);
    s.stick(-58, -31, -50, -31, 6, 5);
    s.poly([-2, -30], [8, -30], [6, -26], [-2, -26]);
  },
};

const TABLE: Record<Arm, Partial<Record<Era, Draw>>> = {
  infantry: INFANTRY,
  cavalry: CAVALRY,
  artillery: ARTILLERY,
  fleet: FLEET,
  air: AIR,
};

/** Whether an arm has a sign in an era (no aircraft before balloons). */
export const hasSilhouette = (arm: Arm, era: Era): boolean => TABLE[arm][era] !== undefined;

const cache = new Map<string, Silhouette>();

/** The outline of `arm` in `era`, or the nearest later era's when that one has none. */
export function silhouette(arm: Arm, era: Era): Silhouette {
  const from = ERAS.indexOf(era);
  const at = ERAS.slice(from).find((e) => hasSilhouette(arm, e)) ?? era;
  const key = `${arm}/${at}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const s = new Shape();
  TABLE[arm][at]!(s);
  let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of s.parts)
    for (const [x, y] of p.pts) {
      l = Math.min(l, x);
      t = Math.min(t, y);
      r = Math.max(r, x);
      b = Math.max(b, y);
    }
  const sil: Silhouette = { parts: s.parts, box: [l, t, r, b] };
  cache.set(key, sil);
  return sil;
}

/**
 * Traces an outline into `sink`: `scale` design px per unit, its ground point at (x, y), turned
 * to face left when `flip`.
 */
export function traceSilhouette(sink: PathSink, sil: Silhouette, x: number, y: number, scale: number, flip = false): void {
  const fx = flip ? -scale : scale;
  for (const { pts } of sil.parts) {
    pts.forEach(([px, py], i) => (i ? sink.lineTo(x + px * fx, y + py * scale) : sink.moveTo(x + px * fx, y + py * scale)));
    sink.closePath();
  }
}

/** Where an outline fitted into a `w` × `h` box centred at (cx, cy) has its ground point, and its scale. */
export function fitSilhouette(sil: Silhouette, cx: number, cy: number, w: number, h: number, flip = false): { x: number; y: number; scale: number } {
  const [l, t, r, b] = sil.box;
  const scale = Math.min(w / (r - l || 1), h / (b - t || 1));
  const bx = (l + r) / 2;
  const by = (t + b) / 2;
  return { x: flip ? cx + bx * scale : cx - bx * scale, y: cy - by * scale, scale };
}

/** Traces an outline fitted into a `w` × `h` box centred at (cx, cy) (see fitSilhouette). */
export function traceFitted(sink: PathSink, sil: Silhouette, cx: number, cy: number, w: number, h: number, flip = false): void {
  const f = fitSilhouette(sil, cx, cy, w, h, flip);
  traceSilhouette(sink, sil, f.x, f.y, f.scale, flip);
}
