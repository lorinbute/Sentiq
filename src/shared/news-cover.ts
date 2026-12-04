// FD-NEWSMAG §1.1: the cover of a story without a picture: its category's colour, three soft curves drawn from the
// story's id (the same story, the same cover, on the site and in the iOS app: NewsCover.swift has the same numbers),
// its symbol's logo or its topic's icon. Pure, no randomness at run time.

/** The cover's colour by the story's category. */
export const COVER_HUE: Record<string, string> = {
  crypto: '#F5A524',
  stocks: '#3D8BFD',
  macro: '#2EC4B6',
  geopolitics: '#B07CFF',
  other: '#8F9BB3',
};
export const coverHue = (category: string): string => COVER_HUE[category] ?? COVER_HUE.other!;

/** The drawing's box: the curves are in these units, stretched to the picture's place. */
export const COVER_W = 320;
export const COVER_H = 180;

export interface CoverCurve {
  /** [x, y] in the 320 × 180 box. */
  points: [number, number][];
  /** Of the category's colour. */
  opacity: number;
  width: number;
}

/** FNV-1a, 32 bits. */
export function coverSeed(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a number in [0, 1) each call, from the seed. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
    t = (t ^ (t + (Math.imul(t ^ (t >>> 7), t | 61) >>> 0))) >>> 0;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const OPACITY = [0.55, 0.32, 0.18];
const WIDTH = [1.6, 1.3, 1.1];

/** The cover's three curves for a story (the first one's area is filled under it). */
export function coverCurves(id: string): CoverCurve[] {
  const rnd = random(coverSeed(id));
  return [0, 1, 2].map((k) => {
    const base = COVER_H * (0.5 + 0.13 * k);
    const amp = COVER_H * (0.07 + 0.05 * rnd());
    const freq = 0.7 + 0.9 * rnd();
    const phase = 2 * Math.PI * rnd();
    const points: [number, number][] = [];
    for (let x = 0; x <= COVER_W; x += 10) {
      const u = (2 * Math.PI * freq * x) / COVER_W;
      const y = base + amp * Math.sin(u + phase) + amp * 0.35 * Math.sin(u * 2.3 + phase * 1.7);
      points.push([x, Math.round(y * 100) / 100]);
    }
    return { points, opacity: OPACITY[k]!, width: WIDTH[k]! };
  });
}
