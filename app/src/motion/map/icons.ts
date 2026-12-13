// Signs on maps (ADR 0090): a place of a map may carry a sign — a battle, a fortress, a port —
// written before its name in brackets: "[battle] Waterloo". The sign is drawn in the theme's
// ink on the theme's own plate (so it looks different in every theme), over the place's marker.

import type { Ctx2D } from "../scene";

export const MAP_ICONS = ["battle", "flag", "fort", "capital", "port", "death", "fire", "danger", "treaty", "star"] as const;
export type MapIcon = (typeof MAP_ICONS)[number];

/** Names of the signs in the content languages, folded to lower case. */
const ALIASES: Record<string, MapIcon> = {
  battle: "battle", битва: "battle", сражение: "battle", batalla: "battle", schlacht: "battle",
  flag: "flag", флаг: "flag", bandera: "flag", flagge: "flag", fahne: "flag",
  fort: "fort", fortress: "fort", castle: "fort", крепость: "fort", замок: "fort", fortaleza: "fort", castillo: "fort", festung: "fort", burg: "fort",
  capital: "capital", столица: "capital", capitál: "capital", hauptstadt: "capital",
  port: "port", harbour: "port", harbor: "port", порт: "port", гавань: "port", puerto: "port", hafen: "port",
  death: "death", гибель: "death", смерть: "death", muerte: "death", tod: "death",
  fire: "fire", пожар: "fire", огонь: "fire", fuego: "fire", incendio: "fire", feuer: "fire", brand: "fire",
  danger: "danger", hazard: "danger", опасность: "danger", peligro: "danger", gefahr: "danger",
  treaty: "treaty", договор: "treaty", мир: "treaty", tratado: "treaty", vertrag: "treaty",
  star: "star", звезда: "star", estrella: "star", stern: "star",
};

/** The sign of a place line and the rest of the line: "[battle] Waterloo" → battle, "Waterloo". */
export function splitIcon(line: string): { icon?: MapIcon; rest: string } {
  const m = /^\s*\[([^\]]{1,20})\]\s*/u.exec(line);
  if (!m) return { rest: line };
  const icon = ALIASES[m[1]!.trim().toLowerCase()];
  return icon ? { icon, rest: line.slice(m[0].length) } : { rest: line };
}

/** Draws a sign centred on (x, y), `size` design px across, in `ink`. */
export function drawIcon(c: Ctx2D, icon: MapIcon, x: number, y: number, size: number, ink: string): void {
  c.save();
  c.translate(x, y);
  c.scale(size / 2, size / 2);
  c.strokeStyle = ink;
  c.fillStyle = ink;
  c.lineWidth = 0.14;
  c.lineCap = "round";
  c.lineJoin = "round";
  const line = (pts: [number, number][]) => {
    c.beginPath();
    pts.forEach(([px, py], i) => (i ? c.lineTo(px, py) : c.moveTo(px, py)));
    c.stroke();
  };
  switch (icon) {
    case "battle":
      for (const s of [1, -1]) {
        line([[-0.75 * s, -0.75], [0.6 * s, 0.6]]);
        line([[0.3 * s, 0.75], [0.75 * s, 0.3]]);
        line([[0.62 * s, 0.62], [0.85 * s, 0.85]]);
      }
      break;
    case "flag":
      line([[-0.6, 0.9], [-0.6, -0.85]]);
      c.beginPath();
      c.moveTo(-0.6, -0.85);
      c.bezierCurveTo(-0.1, -1.05, 0.2, -0.55, 0.8, -0.75);
      c.lineTo(0.8, 0.05);
      c.bezierCurveTo(0.2, 0.25, -0.1, -0.25, -0.6, -0.05);
      c.closePath();
      c.fill();
      break;
    case "fort":
      c.beginPath();
      c.moveTo(-0.8, 0.85);
      c.lineTo(-0.8, -0.7);
      for (const [a, b] of [[-0.8, -0.45], [-0.25, 0.05], [0.3, 0.6]] as const) {
        c.lineTo(a, -0.7);
        c.lineTo(a, -0.45);
        c.lineTo(b, -0.45);
        c.lineTo(b, -0.7);
      }
      c.lineTo(0.8, -0.7);
      c.lineTo(0.8, 0.85);
      c.closePath();
      c.fill();
      break;
    case "capital":
      c.beginPath();
      c.moveTo(-0.85, 0.6);
      c.lineTo(-0.85, -0.5);
      c.lineTo(-0.42, -0.05);
      c.lineTo(0, -0.75);
      c.lineTo(0.42, -0.05);
      c.lineTo(0.85, -0.5);
      c.lineTo(0.85, 0.6);
      c.closePath();
      c.fill();
      break;
    case "port":
      c.beginPath();
      c.arc(0, -0.65, 0.18, 0, Math.PI * 2);
      c.stroke();
      line([[0, -0.47], [0, 0.85]]);
      line([[-0.4, -0.2], [0.4, -0.2]]);
      c.beginPath();
      c.arc(0, 0.15, 0.7, 0.15 * Math.PI, 0.85 * Math.PI);
      c.stroke();
      break;
    case "death":
      c.lineWidth = 0.24;
      line([[0, -0.9], [0, 0.9]]);
      line([[-0.5, -0.35], [0.5, -0.35]]);
      break;
    case "fire":
      c.beginPath();
      c.moveTo(0, -0.95);
      c.bezierCurveTo(0.35, -0.45, 0.8, -0.15, 0.65, 0.35);
      c.bezierCurveTo(0.55, 0.75, 0.2, 0.92, 0, 0.92);
      c.bezierCurveTo(-0.45, 0.92, -0.75, 0.6, -0.65, 0.2);
      c.bezierCurveTo(-0.58, -0.08, -0.35, -0.2, -0.3, -0.45);
      c.bezierCurveTo(-0.1, -0.3, -0.05, -0.15, -0.05, 0);
      c.bezierCurveTo(0.15, -0.3, 0.1, -0.65, 0, -0.95);
      c.fill();
      break;
    case "danger":
      c.beginPath();
      c.moveTo(0, -0.88);
      c.lineTo(0.92, 0.75);
      c.lineTo(-0.92, 0.75);
      c.closePath();
      c.stroke();
      line([[0, -0.3], [0, 0.2]]);
      c.beginPath();
      c.arc(0, 0.45, 0.08, 0, Math.PI * 2);
      c.fill();
      break;
    case "treaty":
      c.beginPath();
      c.rect(-0.6, -0.85, 1.2, 1.7);
      c.stroke();
      for (const ly of [-0.45, -0.15, 0.15]) line([[-0.32, ly], [0.32, ly]]);
      c.beginPath();
      c.arc(0.25, 0.55, 0.16, 0, Math.PI * 2);
      c.fill();
      break;
    case "star":
      c.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 0.4 : 0.95;
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      c.closePath();
      c.fill();
      break;
  }
  c.restore();
}
