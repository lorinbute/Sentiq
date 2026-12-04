import { describe, expect, it } from 'vitest';
import { DRAWINGS_MAX, drawingsSchema, STROKE_POINTS_MAX } from './drawings.ts';

// FD-TVLAYOUT §3: the drawings kept per symbol.
const pt = (t: number, p: number) => ({ t, p });
describe('FD-TVLAYOUT: drawings', () => {
  it('each kind with its points, colour and size; unknown kinds, bad colours, empty texts refused', () => {
    const ok = [
      { kind: 'trend', id: 'aaaaaa', color: '#2962FF', width: 2, points: [pt(1, 10), pt(2, 11)] },
      { kind: 'brush', id: 'bbbbbb', color: '#2962FF', width: 2, points: [pt(1, 10), pt(2, 11), pt(3, 9)] },
      { kind: 'highlight', id: 'cccccc', color: '#FFEB3B66', width: 16, points: [pt(1, 10), pt(2, 11)] },
      { kind: 'ellipse', id: 'dddddd', color: '#9C27B0', width: 2, fill: '#9C27B033', points: [pt(1, 10), pt(5, 20)] },
      { kind: 'text', id: 'eeeeee', color: '#D1D4DC', size: 14, text: 'Suport', points: [pt(1, 10)] },
    ];
    expect(drawingsSchema.parse(ok)).toHaveLength(5);
    expect(drawingsSchema.safeParse([{ ...ok[0], kind: 'fib' }]).success).toBe(false);
    expect(drawingsSchema.safeParse([{ ...ok[0], color: 'blue' }]).success).toBe(false);
    expect(drawingsSchema.safeParse([{ ...ok[4], text: '   ' }]).success).toBe(false);
    expect(drawingsSchema.safeParse([{ ...ok[0], points: [pt(1, 1)] }]).success).toBe(false);
    expect(drawingsSchema.safeParse([ok[0], ok[0]]).success).toBe(false);
  });

  it('the limits: drawings per symbol, points per stroke', () => {
    const t = (i: number) => ({ kind: 'trend', id: `t${String(i).padStart(6, '0')}`, color: '#2962FF', width: 2, points: [pt(1, 1), pt(2, 2)] });
    expect(drawingsSchema.safeParse(Array.from({ length: DRAWINGS_MAX }, (_, i) => t(i))).success).toBe(true);
    expect(drawingsSchema.safeParse(Array.from({ length: DRAWINGS_MAX + 1 }, (_, i) => t(i))).success).toBe(false);
    const stroke = (n: number) => ({ kind: 'brush', id: 'ssssss', color: '#2962FF', width: 2, points: Array.from({ length: n }, (_, i) => pt(i, i)) });
    expect(drawingsSchema.safeParse([stroke(STROKE_POINTS_MAX)]).success).toBe(true);
    expect(drawingsSchema.safeParse([stroke(STROKE_POINTS_MAX + 1)]).success).toBe(false);
  });
});
