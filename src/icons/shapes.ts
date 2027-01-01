/** Geometry helpers for the original icon set. */

/** Superellipse ("squircle") path, the continuous-corner tile shape. */
export function squircle(cx: number, cy: number, r: number, n = 5, steps = 120): string {
  let d = '';
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = cx + r * Math.sign(c) * Math.abs(c) ** (2 / n);
    const y = cy + r * Math.sign(s) * Math.abs(s) ** (2 / n);
    d += `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return d + 'Z';
}

/** Gear outline with trapezoid teeth and a centre hole (even-odd fill). */
export function gear(cx: number, cy: number, outer: number, inner: number, teeth: number, hole: number): string {
  const pts: string[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    const p = (ang: number, r: number) => `${(cx + Math.cos(ang) * r).toFixed(2)} ${(cy + Math.sin(ang) * r).toFixed(2)}`;
    pts.push(p(a - step * 0.5, inner), p(a - step * 0.26, inner), p(a - step * 0.17, outer), p(a + step * 0.17, outer), p(a + step * 0.26, inner));
  }
  const ring = `M${pts.join('L')}Z`;
  const h = `M${cx - hole} ${cy}a${hole} ${hole} 0 1 0 ${hole * 2} 0a${hole} ${hole} 0 1 0 ${-hole * 2} 0Z`;
  return ring + h;
}

export const TILE = squircle(50, 49, 41);
export const LOGO_PATH = 'M50 6C50 6 82 41 82 62C82 80 67.7 94 50 94C32.3 94 18 80 18 62C18 41 50 6 50 6Z';
