import { describe, expect, it } from 'vitest';
import type { CandlesResult } from '../../shared/api-types.ts';
import { withLiveTail } from './live.ts';

// FD-YAHOOLIVE: a share chart's last candles read every second, over the full read of every 5 s.
const c = (t: number, close: number, v = 10) => ({ t, o: close, h: close, l: close, c: close, v });
const full: CandlesResult = { exchange: 'cnbc', symbol: 'ANT', tf: '1m', candles: [c(1, 1), c(2, 2), c(3, 3), c(4, 4)], pricePrecision: 2, lastClosedIndex: 2, fetchedAt: 1000 };

describe('FD-YAHOOLIVE: the chart with its last candles', () => {
  it("the full read's candles before the tail's first, then the tail's; the candle closed last and the time the tail's", () => {
    const tail: CandlesResult = { ...full, candles: [c(3, 3.5), c(4, 4.5), c(5, 5, 0)], lastClosedIndex: 1, fetchedAt: 2000 };
    const out = withLiveTail(full, tail);
    expect(out?.candles.map((x) => [x.t, x.c])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3.5],
      [4, 4.5],
      [5, 5],
    ]);
    expect(out?.lastClosedIndex).toBe(3);
    expect(out?.fetchedAt).toBe(2000);
    // CNBC not answering for the tail: its note shown.
    expect(withLiveTail(full, { ...tail, notice: 'CNBC nu răspunde: lumânările noi lipsesc.' })?.notice).toBe('CNBC nu răspunde: lumânările noi lipsesc.');
  });

  it('the full read alone: no tail, an empty one, another chart, or one older than the full read; none closed in the tail', () => {
    expect(withLiveTail(full, undefined)).toBe(full);
    expect(withLiveTail(undefined, full)).toBeUndefined();
    const tail: CandlesResult = { ...full, candles: [c(4, 9)], lastClosedIndex: 0, fetchedAt: 2000 };
    expect(withLiveTail(full, { ...tail, candles: [] })).toBe(full);
    expect(withLiveTail(full, { ...tail, symbol: 'CRWV' })).toBe(full);
    expect(withLiveTail(full, { ...tail, tf: '5m' })).toBe(full);
    expect(withLiveTail(full, { ...tail, fetchedAt: 999 })).toBe(full);
    expect(withLiveTail(full, { ...tail, lastClosedIndex: -1 })?.lastClosedIndex).toBe(2);
  });
});
