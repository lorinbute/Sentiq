import { describe, expect, it } from 'vitest';
import { COVER_H, COVER_W, coverCurves, coverHue, coverSeed } from './news-cover.ts';

describe('FD-NEWSMAG §1.1: the cover of a story without a picture', () => {
  it('the same story, the same cover; another story, another', () => {
    expect(coverCurves('abc123')).toEqual(coverCurves('abc123'));
    expect(coverCurves('abc123')).not.toEqual(coverCurves('abc124'));
  });

  it('three curves across the whole box, inside it', () => {
    const curves = coverCurves('n-42');
    expect(curves.map((c) => c.opacity)).toEqual([0.55, 0.32, 0.18]);
    for (const c of curves) {
      expect(c.points[0]![0]).toBe(0);
      expect(c.points.at(-1)![0]).toBe(COVER_W);
      for (const [, y] of c.points) expect(y > 0 && y < COVER_H).toBe(true);
    }
  });

  it('the seed and the first point are fixed numbers (the iOS app draws the same: NewsCoverTests)', () => {
    expect(coverSeed('abc123')).toBe(951228933);
    expect(coverSeed('')).toBe(0x811c9dc5);
    const c = coverCurves('abc123');
    expect(c.map((x) => x.points[0])).toEqual([
      [0, 115.91],
      [0, 122.72],
      [0, 136.84],
    ]);
    expect(c.map((x) => x.points[16])).toEqual([
      [160, 87.62],
      [160, 97.08],
      [160, 131.94],
    ]);
  });

  it('the colour by category; an unknown one is the neutral', () => {
    expect(coverHue('crypto')).toBe('#F5A524');
    expect(coverHue('stocks')).toBe('#3D8BFD');
    expect(coverHue('whatever')).toBe('#8F9BB3');
  });
});
