// FD-VWAPSIG: the user's VWAP rule on closed candles (the crossing, the take profit at the band of the candle before,
// the close back across VWAP, the session's end), the bot's helpers (yesterday's close, the slope, the late signals, two
// candles the other way), and the same signals as an independent walk of the rule (the research simulator's).
import { describe, expect, it } from 'vitest';
import type { Candle } from './slingshot.ts';
import { UTC_ZONE, vwapBands } from './vwap.ts';
import { dayClose, lateVwapSignals, runVwapStrategy, twoOpposite, vwapSlope, type VwapSignal } from './vwap-strategy.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 2); // a Monday, 00:00 UTC
const MIN = 60_000;

/** Candles a minute apart from `from`, each a close; open the close before, a small high / low around them. */
function series(from: number, closes: number[], v = 1000): Candle[] {
  return closes.map((c, i) => {
    const o = i === 0 ? c : (closes[i - 1] as number);
    return { t: from + i * MIN, o, h: Math.max(o, c) + 0.01, l: Math.min(o, c) - 0.01, c, v };
  });
}

const run = (candles: Candle[], over?: (i: number) => boolean) => runVwapStrategy({ candles, closed: candles.length - 1, zone: UTC_ZONE, sessionOver: over });

describe('runVwapStrategy (FD-VWAPSIG)', () => {
  it('a close above VWAP after one at or below it is a LONG; the other way a SHORT', () => {
    const c = series(T0, [100, 99, 98, 97, 98, 99, 101, 102]);
    const r = run(c);
    const longs = r.signals.filter((s) => s.side === 'long');
    expect(longs.length).toBe(1);
    const s = longs[0] as VwapSignal;
    expect(c[s.bar]!.c).toBeGreaterThan(r.vwap[s.bar]!);
    expect(c[s.bar - 1]!.c).toBeLessThanOrEqual(r.vwap[s.bar - 1]!);
    expect(s.entry).toBe(c[s.bar]!.c);
    expect(s.time).toBe(c[s.bar]!.t);
  });

  it('the first candle of a session never signals (its previous close is in the session before)', () => {
    const a = series(T0 + DAY - 3 * MIN, [100, 101, 102]);
    const b = series(T0 + DAY, [150, 149, 151]);
    const r = run([...a, ...b]);
    expect(r.periodStart[3]).toBe(true);
    expect(r.signals.some((s) => s.bar === 3)).toBe(false);
  });

  it('the take profit is the band of the candle before, touched by the high; it wins over a close back in the same candle', () => {
    // A LONG on candle 3 (VWAP ≈ 99.05), then a candle whose high reaches candle 3's band and closes far below VWAP.
    const c = series(T0, [100, 99, 98, 99.2]);
    const r0 = run(c);
    expect(r0.signals.at(-1)).toMatchObject({ side: 'long', bar: 3, outcome: 'active' });
    const next: Candle = { t: c[3]!.t + MIN, o: 99.2, h: r0.upper[3]! + 0.01, l: 90, c: 90, v: 1000 };
    const s1 = run([...c, next]).signals.find((x) => x.bar === 3)!;
    expect(s1).toMatchObject({ outcome: 'tp', closedBar: 4, closedTime: next.t });
    // Just under the band: no take profit; the close below VWAP ends it.
    const s2 = run([...c, { ...next, h: r0.upper[3]! - 0.01 }]).signals.find((x) => x.bar === 3)!;
    expect(s2.outcome).toBe('vwap');
  });

  it('a close back across VWAP ends a signal (`vwap`), and that close is the opposite signal', () => {
    const c = series(T0, [100, 99, 98, 99.2, 97]);
    const r = run(c);
    expect(r.signals.map((x) => [x.side, x.bar, x.outcome, x.closedBar])).toEqual([
      ['short', 1, 'tp', 2],
      ['long', 3, 'vwap', 4],
      ['short', 4, 'active', undefined],
    ]);
  });

  it('a new session ends the open signal on the last candle of the one before (`eod`); a session over without a candle after it too', () => {
    // A LONG on the session's last candle (VWAP ≈ 99.05 there).
    const a = series(T0 + DAY - 4 * MIN, [100, 99, 98, 99.2]);
    const r1 = run(a);
    const open = r1.signals.filter((s) => s.outcome === 'active');
    expect(open.map((s) => [s.side, s.bar])).toEqual([['long', 3]]);
    const r2 = run([...a, ...series(T0 + DAY, [100, 100])]);
    const ended = r2.signals.find((s) => s.bar === open[0]!.bar)!;
    expect(ended.outcome).toBe('eod');
    expect(ended.closedBar).toBe(a.length - 1);
    const r3 = run(a, () => true);
    expect(r3.signals.at(-1)!.outcome).toBe('eod');
  });

  it('the last candle: VWAP, the bands, σ and the side; no volume, no VWAP', () => {
    const c = series(T0, [100, 101, 102, 101, 103]);
    const r = run(c);
    expect(r.last!.vwap).toBeCloseTo(r.vwap.at(-1)!, 10);
    expect(r.last!.sigma).toBeCloseTo((103 - r.vwap.at(-1)!) / (r.upper.at(-1)! - r.vwap.at(-1)!), 10);
    expect(r.last!.above).toBe(true);
    const none = run(series(T0, [100, 101, 102], 0));
    expect(none.noVolume).toBe(true);
    expect(none.last).toBeNull();
    expect(none.signals).toEqual([]);
  });

  it('the forming candle after `closed` is not looked at', () => {
    const c = series(T0, [100, 99, 98, 97, 120]);
    const r = runVwapStrategy({ candles: c, closed: c.length - 2, zone: UTC_ZONE });
    expect(r.signals.some((s) => s.bar === c.length - 1)).toBe(false);
    expect(r.last!.bar).toBe(c.length - 2);
  });

  it('the same signals and states as an independent walk of the rule (the research simulator), on a long random session', () => {
    let p = 100;
    const closes: number[] = [];
    for (let i = 0; i < 1400; i++) {
      const x = Math.sin(i * 12.9898) * 43758.5453;
      p *= 1 + (x - Math.floor(x) - 0.5) * 0.004;
      closes.push(p);
    }
    const c = series(T0, closes).map((k, i) => ({ ...k, v: 500 + ((i * 7919) % 3000) }));
    const r = run(c);
    const b = vwapBands(c, 'Session', UTC_ZONE, 1);
    const mine: { side: string; bar: number; outcome: string }[] = [];
    for (let i = 1; i < c.length; i++) {
      if (b.periodStart[i]) continue;
      for (const sd of [1, -1]) {
        if (!(sd * (c[i]!.c - b.vwap[i]!) > 0 && sd * (c[i - 1]!.c - b.vwap[i - 1]!) <= 0)) continue;
        let outcome = 'active';
        for (let j = i + 1; j < c.length; j++) {
          if (sd > 0 ? c[j]!.h >= b.upper[j - 1]! : c[j]!.l <= b.lower[j - 1]!) { outcome = 'tp'; break; }
          if (sd * (c[j]!.c - b.vwap[j]!) < 0) { outcome = 'vwap'; break; }
        }
        mine.push({ side: sd > 0 ? 'long' : 'short', bar: i, outcome });
      }
    }
    expect(mine.length).toBeGreaterThan(20);
    expect(r.signals.map((s) => ({ side: s.side, bar: s.bar, outcome: s.outcome }))).toEqual(mine);
  });
});

describe('the bot’s helpers (FD-VWAPBOT)', () => {
  it('yesterday’s close: the candle before the session’s first', () => {
    const a = series(T0 + DAY - 3 * MIN, [100, 101, 102]);
    const b = series(T0 + DAY, [150, 149, 151]);
    const c = [...a, ...b];
    const r = run(c);
    expect(dayClose(r, c, 5)).toBe(102);
    expect(dayClose(r, c, 1)).toBeNull();
  });

  it('the slope: VWAP against 10 candles before, 0 across a session’s start', () => {
    const up = series(T0, Array.from({ length: 20 }, (_, i) => 100 + i));
    const r = run(up);
    expect(vwapSlope(r, 15)).toBe('up');
    expect(vwapSlope(r, 5)).toBe('none');
    const down = run(series(T0, Array.from({ length: 20 }, (_, i) => 100 - i)));
    expect(vwapSlope(down, 15)).toBe('down');
    const a = series(T0 + DAY - 5 * MIN, [100, 101, 102, 103, 104]);
    const b = series(T0 + DAY, Array.from({ length: 8 }, (_, i) => 110 + i));
    expect(vwapSlope(run([...a, ...b]), 10)).toBe('none');
  });

  it('a late signal: active, the price between VWAP and the band, at most 10% of the way to the band worse', () => {
    const c = series(T0, [100, 99, 98, 99.2, 99.3]);
    const r = run(c);
    const closed = c.length - 1;
    const long = r.signals.find((x) => x.side === 'long')!;
    expect(long).toMatchObject({ bar: 3, outcome: 'active' });
    const way = r.upper[closed]! - long.entry;
    expect(lateVwapSignals(r, closed, long.entry).map((x) => x.bar)).toEqual([3]);
    expect(lateVwapSignals(r, closed, long.entry + way * 0.09).map((x) => x.bar)).toEqual([3]);
    expect(lateVwapSignals(r, closed, long.entry + way * 0.2)).toEqual([]);
    // Below VWAP: not between VWAP and the band.
    expect(lateVwapSignals(r, closed, r.vwap[closed]! - 0.01)).toEqual([]);
    // A signal of the closed candle itself is not late.
    expect(lateVwapSignals(r, 3, long.entry)).toEqual([]);
  });

  it('two candles the other way after the band: red for a LONG, green for a SHORT; no body breaks the run', () => {
    const k = (t: number, o: number, c: number): Candle => ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1 });
    const red = [k(T0, 10, 11), k(T0 + MIN, 11, 10.5), k(T0 + 2 * MIN, 10.5, 10.2)];
    expect(twoOpposite(red, 2, 'long', T0 + MIN)).toBe(true);
    expect(twoOpposite(red, 2, 'long', T0 + 2 * MIN)).toBe(false);
    expect(twoOpposite(red, 2, 'short', T0)).toBe(false);
    const doji = [k(T0, 10, 11), k(T0 + MIN, 11, 11), k(T0 + 2 * MIN, 11, 10.5)];
    expect(twoOpposite(doji, 2, 'long', T0)).toBe(false);
    const green = [k(T0, 11, 10), k(T0 + MIN, 10, 10.4), k(T0 + 2 * MIN, 10.4, 10.9)];
    expect(twoOpposite(green, 2, 'short', T0)).toBe(true);
  });
});
