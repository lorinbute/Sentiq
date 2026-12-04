// FD-VWAPIND: [DE] VWAP's signals, levels and ends.
import { describe, expect, it } from 'vitest';
import type { Candle } from './slingshot.ts';
import { SHARE_VWAP_ZONE, UTC_ZONE } from './vwap.ts';
import { runVwapStrategy } from './vwap-strategy.ts';
import { DEFAULT_VWAP_IND_PARAMS, vwapIndParamsSchema, type VwapIndParams } from './vwap-params.ts';
import { latestBySide, runVwapIndicator } from './vwap-indicator.ts';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 1, 10, 0);
const k = (t: number, o: number, h: number, l: number, c: number, v = 1): Candle => ({ t, o, h, l, c, v });
/** Ten candles under VWAP (a first one whose hlc3 is 104, nine flat at 99: VWAP 99.5, σ 1.5), then a LONG on candle 10. */
function base(t0 = T0): Candle[] {
  const out: Candle[] = [k(t0, 99, 114, 99, 99)];
  for (let i = 1; i < 10; i++) out.push(k(t0 + i * MIN, 99, 99, 99, 99));
  out.push(k(t0 + 10 * MIN, 99, 100.3, 99, 100.2));
  return out;
}
const params = (p: Partial<VwapIndParams> = {}): VwapIndParams => ({ ...DEFAULT_VWAP_IND_PARAMS, ...p });
/** Every candle closed (now: an hour after the last). */
const run = (candles: Candle[], p: Partial<VwapIndParams> = {}, nowMs?: number, zone = UTC_ZONE) =>
  runVwapIndicator({ candles, zone, params: params(p), tfMs: MIN, nowMs: nowMs ?? (candles.at(-1) as Candle).t + 60 * MIN });

describe('[DE] VWAP', () => {
  it('signals exactly where the strategy does (both sides, the same candles)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const candles: Candle[] = [];
    let price = 100;
    for (let i = 0; i < 3000; i++) {
      const o = price;
      price *= 1 + (rnd() - 0.5) * 0.004;
      candles.push(k(Date.UTC(2026, 10, 1) + i * MIN, o, Math.max(o, price) * (1 + rnd() * 0.001), Math.min(o, price) * (1 - rnd() * 0.001), price, 1 + rnd() * 10));
    }
    const strat = runVwapStrategy({ candles, closed: candles.length - 1, zone: UTC_ZONE });
    const ind = run(candles, {}, (candles.at(-1) as Candle).t + MIN);
    expect(ind.signals.map((s) => `${s.side}${s.bar}`)).toEqual(strat.signals.map((s) => `${s.side}${s.bar}`));
    expect(ind.signals.length).toBeGreaterThan(50);
    expect(ind.vwap).toEqual(strat.vwap);
    expect(ind.last).toEqual(strat.last);
  });

  it('a LONG: its stop loss at the lower band of its candle, its take profit at the upper band, moving with each candle', () => {
    const cs = base();
    cs.push(k(T0 + 11 * MIN, 100.2, 100.4, 100.1, 100.3));
    const r = run(cs);
    const s = r.signals.at(-1)!;
    expect(s).toMatchObject({ side: 'long', bar: 10, entry: 100.2, outcome: 'active', provisional: false });
    expect(s.sl).toBeCloseTo(r.lower[10]!, 10);
    // The band of the last closed candle: the take profit for the next one.
    expect(s.tp).toBeCloseTo(r.upper[11]!, 10);
    expect(r.signals).toHaveLength(1);
  });

  it('ends at the take profit when a candle reaches the band of the candle before', () => {
    const cs = base();
    const r0 = run(cs);
    const band = r0.upper[10]!;
    cs.push(k(T0 + 11 * MIN, 100.2, band + 0.01, 100.1, 100.5));
    const s = run(cs).signals.at(-1)!;
    expect(s).toMatchObject({ outcome: 'tp', closedBar: 11 });
    expect(s.tp).toBeCloseTo(band, 10);
  });

  it('ends at the stop loss, also on a candle that touched both levels (the stop loss first)', () => {
    const cs = base();
    const r0 = run(cs);
    cs.push(k(T0 + 11 * MIN, 100.2, 100.4, r0.lower[10]! - 0.01, 100.3));
    expect(run(cs).signals.at(-1)).toMatchObject({ outcome: 'sl', closedBar: 11 });
    cs[11] = k(T0 + 11 * MIN, 100.2, r0.upper[10]! + 0.5, r0.lower[10]! - 0.01, 100.3);
    expect(run(cs).signals.at(-1)).toMatchObject({ outcome: 'sl', closedBar: 11 });
  });

  it('ends at a close back under VWAP, where a SHORT starts (with Short Signals on)', () => {
    const cs = base();
    cs.push(k(T0 + 11 * MIN, 100.2, 100.3, 99.2, 99.3));
    const r = run(cs);
    expect(r.signals.map((s) => [s.side, s.bar, s.outcome, s.closedBar])).toEqual([
      ['long', 10, 'vwap', 11],
      ['short', 11, 'active', undefined],
    ]);
    // Short Signals off: the LONG still ends there, no SHORT.
    expect(run(cs, { showShort: false }).signals.map((s) => [s.side, s.outcome])).toEqual([['long', 'vwap']]);
    // Long Signals off: only the SHORT.
    expect(run(cs, { showLong: false }).signals.map((s) => [s.side, s.bar])).toEqual([['short', 11]]);
    // FIX-VWAPSIDES: both off: no signal, no label, no level; the VWAP and its bands stay.
    const none = run(cs, { showLong: false, showShort: false });
    expect([none.signals, none.markers]).toEqual([[], []]);
    expect(none.vwap).toEqual(run(cs).vwap);
    expect(none.upper).toEqual(run(cs).upper);
  });

  it('„Exit After Band”: no take profit; after the band, out at two candles the other way (the one that reached it first)', () => {
    const cs = base();
    const band = run(cs).upper[10]!;
    // Green on the band, then two red candles: out on the second red one.
    cs.push(k(T0 + 11 * MIN, 100.2, band + 0.01, 100.1, 100.8));
    cs.push(k(T0 + 12 * MIN, 100.8, 100.9, 100.5, 100.6));
    let r = run(cs, { afterBand: true });
    expect(r.signals[0]).toMatchObject({ outcome: 'active', tp: null, bandBar: 11 });
    cs.push(k(T0 + 13 * MIN, 100.6, 100.7, 100.3, 100.4));
    r = run(cs, { afterBand: true });
    expect(r.signals[0]).toMatchObject({ outcome: 'reversal', closedBar: 13 });
    // Red on the band: it is the first of the two.
    const red = base();
    red.push(k(T0 + 11 * MIN, 100.9, band + 0.01, 100.4, 100.5));
    red.push(k(T0 + 12 * MIN, 100.5, 100.6, 100.3, 100.4));
    expect(run(red, { afterBand: true }).signals[0]).toMatchObject({ outcome: 'reversal', closedBar: 12 });
    // Two red candles before the band do not end it.
    const early = base();
    early.push(k(T0 + 11 * MIN, 100.4, 100.5, 100.25, 100.3));
    early.push(k(T0 + 12 * MIN, 100.3, 100.35, 100.21, 100.22));
    const e = run(early, { afterBand: true }).signals[0]!;
    expect(e.outcome).toBe('active');
    expect(e.bandBar).toBeUndefined();
  });

  it('„Percent”: both levels from the signal’s close, fixed', () => {
    const cs = base();
    cs.push(k(T0 + 11 * MIN, 100.2, 100.4, 100.1, 100.3));
    const s = run(cs, { levels: 'Percent', slPct: 1, tpPct: 2 }).signals[0]!;
    expect(s.sl).toBeCloseTo(100.2 * 0.99, 10);
    expect(s.tp).toBeCloseTo(100.2 * 1.02, 10);
    cs.push(k(T0 + 12 * MIN, 100.3, 102.3, 100.2, 101));
    expect(run(cs, { levels: 'Percent', slPct: 1, tpPct: 2 }).signals[0]).toMatchObject({ outcome: 'tp', closedBar: 12 });
  });

  it('a coin’s session ends at 00:00 UTC: the signal ends on the day’s last candle; past it, with no candle yet, too', () => {
    const t0 = Date.UTC(2026, 11, 1, 23, 48);
    const cs = base(t0);
    cs.push(k(t0 + 11 * MIN, 100.2, 100.4, 100.1, 100.3));
    // 00:00: a new session.
    const next = [...cs, k(t0 + 12 * MIN, 100.3, 100.4, 100.2, 100.3)];
    expect(run(next).signals[0]).toMatchObject({ outcome: 'eod', closedBar: 11 });
    // No candle of the new day yet: over by the clock.
    expect(run(cs, {}, t0 + 12 * MIN + 5_000).signals[0]).toMatchObject({ outcome: 'eod', closedBar: 11 });
    expect(run(cs, {}, t0 + 11 * MIN + 61_000 - 2_000).signals[0]).toMatchObject({ outcome: 'active' });
  });

  it('the candle not yet closed: its touches end a signal, its close does not; a cross on it is a signal forming', () => {
    const cs = base();
    const r0 = run(cs);
    cs.push(k(T0 + 11 * MIN, 100.2, 100.3, 99.2, 99.3));
    const forming = run(cs, {}, T0 + 11 * MIN + 20_000);
    expect(forming.closed).toBe(10);
    expect(forming.signals[0]).toMatchObject({ outcome: 'active' });
    expect(forming.forming).toMatchObject({ side: 'short', bar: 11, provisional: true, entry: 99.3 });
    expect(forming.markers.at(-1)).toEqual({ bar: 11, side: 'short', kind: 'signal', state: 'Forming' });
    cs[11] = k(T0 + 11 * MIN, 100.2, 100.3, r0.lower[10]! - 0.01, 99.3);
    expect(run(cs, {}, T0 + 11 * MIN + 20_000).signals[0]).toMatchObject({ outcome: 'sl', closedBar: 11 });
    // The forming SHORT's levels are the ones shown for its side.
    expect(latestBySide(forming).map((s) => [s.side, s.provisional])).toEqual([
      ['long', false],
      ['short', true],
    ]);
  });

  it('a share: signals only in the regular session; the after-hours end it on the session’s last candle', () => {
    // Tuesday 1 Dec 2026, New York = UTC − 5: 09:30 is 14:30 UTC.
    const open = Date.UTC(2026, 11, 1, 14, 30);
    const cs = base(open);
    cs.push(k(open + 11 * MIN, 100.2, 100.4, 100.1, 100.3));
    const close = Date.UTC(2026, 11, 1, 21, 0);
    // The after-hours: 16:00 on.
    const all = [...cs, k(close - MIN, 100.3, 100.4, 100.2, 100.3), k(close, 100.3, 100.4, 100.2, 100.3)];
    const r = run(all, {}, close + 30 * MIN, SHARE_VWAP_ZONE);
    expect(r.signals[0]).toMatchObject({ bar: 10, outcome: 'eod', closedBar: 12 });
    // A cross in the after-hours is no signal.
    const after = [...all, k(close + MIN, 100.3, 100.3, 98, 98), k(close + 2 * MIN, 98, 105, 98, 105)];
    expect(run(after, {}, close + 30 * MIN, SHARE_VWAP_ZONE).signals).toHaveLength(1);
  });

  it('a share on an early close (the day after Thanksgiving): the session ends at 13:00', () => {
    // Friday 27 Nov 2026: 12:49 New York = 17:49 UTC; the LONG on 12:59, the 13:00 candle in the after-hours.
    const t0 = Date.UTC(2026, 10, 27, 17, 49);
    const cs = base(t0);
    cs.push(k(t0 + 11 * MIN, 100.2, 100.4, 100.1, 100.3));
    const r = run(cs, {}, t0 + 30 * MIN, SHARE_VWAP_ZONE);
    expect(r.signals[0]).toMatchObject({ bar: 10, outcome: 'eod', closedBar: 10 });
  });

  it('„Only In The Day’s Direction”: a share’s yesterday is its last regular candle, not the after-hours or the pre-market', () => {
    const y = Date.UTC(2026, 11, 1, 20, 59);
    const open = Date.UTC(2026, 11, 2, 14, 30);
    // The pre-market with no volume: it does not move today's VWAP (from 04:00, FD-VWAPPRE), only „yesterday” is looked at.
    const before = [k(y, 50, 50, 50, 50), k(y + MIN, 200, 200, 200, 200), k(open - 2 * MIN, 300, 300, 300, 300, 0), k(open - MIN, 300, 300, 300, 300, 0)];
    const cs = [...before, ...base(open)];
    // The LONG (entry 100.2) is above yesterday's 50: kept; below it, refused.
    expect(run(cs, { dayTrend: true }, open + 30 * MIN, SHARE_VWAP_ZONE).signals.map((s) => s.bar)).toEqual([14]);
    const higher = [k(y, 150, 150, 150, 150), ...cs.slice(1)];
    expect(run(higher, { dayTrend: true }, open + 30 * MIN, SHARE_VWAP_ZONE).signals).toHaveLength(0);
    // No yesterday on the chart: none.
    expect(run(base(open), { dayTrend: true }, open + 30 * MIN, SHARE_VWAP_ZONE).signals).toHaveLength(0);
  });

  it('FD-VWAPPRE: a share’s VWAP from the pre-market (04:00, with its volume), drawn all day; signals in the session only', () => {
    const y = Date.UTC(2026, 11, 1, 20, 58);
    const pre = Date.UTC(2026, 11, 2, 9, 0); // 04:00 New York
    const open = Date.UTC(2026, 11, 2, 14, 30);
    const cs = [
      k(y, 50, 50, 50, 50),
      k(y + MIN, 50, 50, 50, 50),
      k(y + 2 * MIN, 51, 51, 51, 51, 0),
      // The pre-market: below, then above its VWAP (no signal there).
      k(pre, 90, 90, 90, 90),
      k(pre + MIN, 89, 89, 89, 89),
      k(pre + 2 * MIN, 95, 95, 95, 95),
      ...base(open),
    ];
    const r = run(cs, {}, open + 30 * MIN, SHARE_VWAP_ZONE);
    // Today's VWAP starts at 04:00 with the pre-market's prices.
    expect(r.periodStart.slice(0, 4)).toEqual([true, false, false, true]);
    expect(r.vwap[3]).toBeCloseTo(90, 10);
    expect(r.vwap[4]).toBeCloseTo(89.5, 10);
    // Drawn on every candle but the day's first (the line breaks between days).
    expect(r.drawn.slice(0, 7)).toEqual([true, true, true, false, true, true, true]);
    // The pre-market's cross (89 → 95 above VWAP) is no signal.
    expect(r.signals.every((x) => x.bar >= 6)).toBe(true);
    // A coin: the line breaks at 00:00 UTC.
    const t0 = Date.UTC(2026, 11, 1, 23, 58);
    const coin = run([k(t0, 1, 1, 1, 1), k(t0 + MIN, 1, 1, 1, 1), k(t0 + 2 * MIN, 2, 2, 2, 2), k(t0 + 3 * MIN, 2, 2, 2, 2)]);
    expect(coin.drawn).toEqual([true, true, false, true]);
  });

  it('the multiplier widens the bands (σ stays σ)', () => {
    const cs = base();
    const one = run(cs);
    const two = run(cs, { bandMult: 2 });
    expect(two.upper[10]! - two.vwap[10]!).toBeCloseTo(2 * (one.upper[10]! - one.vwap[10]!), 10);
    expect(two.last?.sigma).toBeCloseTo(one.last!.sigma!, 10);
  });

  it('labels: the signal’s state, and its end (TAKE PROFIT, STOP LOSS or EXIT)', () => {
    const cs = base();
    const r0 = run(cs);
    cs.push(k(T0 + 11 * MIN, 100.2, 100.4, r0.lower[10]! - 0.01, 100.3));
    expect(run(cs).markers).toEqual([
      { bar: 10, side: 'long', kind: 'signal', state: 'Failed' },
      { bar: 11, side: 'long', kind: 'sl', state: 'Sl' },
    ]);
  });

  it('the inputs: both sides may be off (FIX-VWAPSIDES), the limits', () => {
    expect(vwapIndParamsSchema.safeParse({ showLong: false, showShort: false }).success).toBe(true);
    expect(vwapIndParamsSchema.safeParse({ bandMult: 0 }).success).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ levels: 'ATR' }).success).toBe(false);
    expect(DEFAULT_VWAP_IND_PARAMS).toMatchObject({ showLong: true, showShort: true, bandMult: 1, levels: 'VWAP Bands', afterBand: false, dayTrend: false, showTable: true });
  });
});
