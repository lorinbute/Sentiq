// FD-TVLAYOUT §3: the drawings' geometry.
import { describe, expect, it } from 'vitest';
import type { Drawing } from '../../shared/drawings.ts';
import { hitDrawings, logicalToTime, measureLines, moveDrawing, spanText, timeToLogical, type ScreenDrawing } from './drawings.ts';

const H = 3_600_000;
const times = [0, H, 2 * H, 4 * H]; // a gap (a weekend, a night) between the 3rd and the 4th

describe('timeToLogical / logicalToTime', () => {
  it('a candle’s time is its index; between two candles, in proportion', () => {
    expect(timeToLogical(H, times, H)).toBe(1);
    expect(timeToLogical(3 * H, times, H)).toBe(2.5);
  });
  it('before the first and after the last: a candle length per place (the future too)', () => {
    expect(timeToLogical(-2 * H, times, H)).toBe(-2);
    expect(timeToLogical(6 * H, times, H)).toBe(5);
  });
  it('are each other’s inverse', () => {
    for (const t of [-H, 0, 0.5 * H, 3 * H, 4 * H, 7 * H]) expect(logicalToTime(timeToLogical(t, times, H), times, H)).toBeCloseTo(t, 6);
  });
  it('no candles: 0', () => {
    expect(timeToLogical(5, [], H)).toBe(0);
  });
});

describe('hitDrawings', () => {
  const trend: Drawing = { kind: 'trend', id: 'a', color: '#2962FF', width: 2, points: [{ t: 0, p: 1 }, { t: 1, p: 2 }] };
  const text: Drawing = { kind: 'text', id: 'b', color: '#2962FF', size: 14, text: 'x', points: [{ t: 0, p: 1 }] };
  const list: ScreenDrawing[] = [
    { d: trend, pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
    { d: text, pts: [{ x: 40, y: -5 }], box: { x: 40, y: -5, w: 20, h: 10 } },
  ];
  it('the topmost (last drawn) wins', () => {
    expect(hitDrawings(list, { x: 50, y: 0 }, 6, null)).toEqual({ id: 'b', part: 'body' });
  });
  it('a selected drawing first, its handles included', () => {
    expect(hitDrawings(list, { x: 50, y: 0 }, 6, 'a')).toEqual({ id: 'a', part: 'body' });
    expect(hitDrawings(list, { x: 100, y: 1 }, 6, 'a')).toEqual({ id: 'a', part: 'point', index: 1 });
  });
  it('nothing near: null', () => {
    expect(hitDrawings(list, { x: 50, y: 40 }, 6, null)).toBeNull();
  });
});

describe('moveDrawing', () => {
  const d: Drawing = { kind: 'trend', id: 'a', color: '#2962FF', width: 2, points: [{ t: 0, p: 1 }, { t: 10, p: 2 }] };
  it('all of it, or one point', () => {
    expect(moveDrawing(d, 5, 1, null).points).toEqual([{ t: 5, p: 2 }, { t: 15, p: 3 }]);
    expect(moveDrawing(d, 5, 1, 1).points).toEqual([{ t: 0, p: 1 }, { t: 15, p: 3 }]);
  });
});

describe('measureLines / spanText', () => {
  it('the difference, the percent, the bars and the time', () => {
    expect(measureLines({ t: 0, p: 100 }, { t: 2 * H, p: 110 }, 2, 2)).toEqual(['+10,00 (+10,00%)', '2 bare, 2h']);
    expect(measureLines({ t: 0, p: 100 }, { t: 60_000, p: 95 }, 1, 2)).toEqual(['−5,00 (−5,00%)', '1 bară, 1m']);
  });
  it('as TradingView writes a span', () => {
    expect(spanText(0)).toBe('0m');
    expect(spanText(26 * H)).toBe('1d 2h');
    expect(spanText(45 * 60_000)).toBe('45m');
  });
});
