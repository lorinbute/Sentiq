// FD-VWAPEMA: [DE] VWAP's rules (FD-LOCALLOW the local low, FD-VWAPHUG the 9 EMA's first touch of VWAP after it at a
// close, the entry that close, the EMA hugging VWAP, the measured move), its filters (the flat EMA, FD-VWAP235 VWAP's
// slope, FD-VWAPNEAR the EMA near VWAP, FD-LOCALLOW the fees), its exits, the candle not yet closed, the SHORT as the exact mirror of the LONG, and
// FD-VWAP235 a share's 23/5 day; FD-VWAPONE one trade at a time, the EMA back at VWAP its end.
import { describe, expect, it } from 'vitest';
import type { Candle } from './slingshot.ts';
import { SHARE_VWAP_ZONE, UTC_ZONE, type VwapZone } from './vwap.ts';
import { DEFAULT_VWAP_IND_PARAMS, vwapIndParamsSchema, type VwapIndParams } from './vwap-params.ts';
import { emaBackAt, latestBySide, runVwapIndicator, type VwapIndResult, type VwapIndSignal } from './vwap-indicator.ts';

const MIN = 60_000;
/** Tuesday 1 Dec 2026, 15:00 UTC (10:00 New York). */
const T0 = Date.UTC(2026, 11, 1, 15, 0);
/** The test days' VWAP rises as the price climbs back (equal volumes): VWAP's slope filter is tested apart. */
const NO_SLOPE = { vwapSlopeFilter: false };

/** Candles a minute apart from `t0`: each opens at the close before, its high / low 0.05 past them. */
function path(t0: number, closes: number[], v = 1000, first = closes[0] as number): Candle[] {
  return closes.map((c, i) => {
    const o = i === 0 ? first : (closes[i - 1] as number);
    return { t: t0 + i * MIN, o, h: Math.max(o, c) + 0.05, l: Math.min(o, c) - 0.05, c, v };
  });
}
const steps = (from: number, step: number, count: number) => Array.from({ length: count }, (_, i) => Math.round((from + step * (i + 1)) * 100) / 100);
/** Down from 100 to 95 in 20 candles, two near the low, then up 0.6 a candle to past VWAP. */
const V_CLOSES = [100, ...steps(100, -0.25, 20), 95.2, 95.6, ...steps(95.6, 0.6, 14)];
const vee = (t0 = T0) => path(t0, V_CLOSES);

const params = (p: Partial<VwapIndParams> = {}): VwapIndParams => ({ ...DEFAULT_VWAP_IND_PARAMS, ...NO_SLOPE, ...p });
/** Every candle closed (now: an hour after the last) unless `nowMs` says otherwise. */
const run = (candles: Candle[], p: Partial<VwapIndParams> = {}, nowMs?: number, zone: VwapZone = UTC_ZONE) =>
  runVwapIndicator({ candles, zone, params: params(p), tfMs: MIN, nowMs: nowMs ?? (candles.at(-1) as Candle).t + 60 * MIN });
const longs = (r: VwapIndResult) => r.signals.filter((s) => s.side === 'long');
/** The EMA past VWAP at candle i's close, a percent of the close (a LONG's way: above). */
const gapOf = (r: VwapIndResult, cs: Candle[], i: number) => (((r.ema[i] as number) - (r.vwap[i] as number)) / (cs[i] as Candle).c) * 100;
/**
 * FD-VWAPHUG: `cs` and a candle after it (its open the close before, its high / low 0.05 past them, its low at least as
 * low as `low`, its high as high as `high`) whose close puts the EMA `gap` % of the close past VWAP (found by halving).
 */
function nextAt(cs: Candle[], gap: number, x: { low?: number; high?: number } = {}): Candle[] {
  const prev = cs.at(-1) as Candle;
  const make = (c: number): Candle[] => [...cs, { t: prev.t + MIN, o: prev.c, h: Math.max(prev.c, c, x.high ?? -Infinity) + 0.05, l: Math.min(prev.c, c, x.low ?? Infinity) - 0.05, c, v: 1000 }];
  let lo = prev.c - 5;
  let hi = prev.c + 5;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    const m = make(mid);
    if (gapOf(run(m), m, cs.length) < gap) lo = mid;
    else hi = mid;
  }
  return make((lo + hi) / 2);
}
/** The same candles with every price negated (a LONG's day as a SHORT's). */
const negate = (cs: Candle[]): Candle[] => cs.map((c) => ({ t: c.t, o: -c.o, h: -c.l, l: -c.h, c: -c.c, v: c.v }));

describe('[DE] VWAP (FD-VWAPEMA): the LONG', () => {
  it('the local low (the session’s first: from its start), FD-VWAPHUG the first close with the 9 EMA touching VWAP after it, the entry that close, 1:3', () => {
    const cs = vee();
    const r = run(cs);
    expect(longs(r)).toHaveLength(1);
    const s = longs(r)[0] as VwapIndSignal;
    // The low: the lowest low before the cross's candle, the last of equal ones; below VWAP on its candle.
    const before = cs.slice(0, s.bar);
    const low = Math.min(...before.map((c) => c.l));
    expect(s.extreme).toBe(low);
    expect(s.extremeBar).toBe(before.map((c) => c.l).lastIndexOf(low));
    expect(s.extreme).toBeLessThan(r.vwap[s.extremeBar] as number);
    // The touch: the EMA at most 0.01 % of the close under VWAP (or past it) at the signal's close, further under at every
    // close from the low's to it; the entry is that close.
    expect(gapOf(r, cs, s.bar)).toBeGreaterThanOrEqual(-0.01);
    for (let j = s.extremeBar; j < s.bar; j++) expect(gapOf(r, cs, j)).toBeLessThan(-0.01);
    expect(s.entry).toBe(cs[s.bar]!.c);
    // The measured move: the unit from the low to the entry; the target one unit up, the stop a third down.
    const unit = s.entry - s.extreme;
    expect(s.tp).toBeCloseTo(s.entry + unit, 10);
    expect(s.sl).toBeCloseTo(s.entry - unit / 3, 10);
    expect((s.tp - s.entry) / (s.entry - s.sl)).toBeCloseTo(3, 10);
    expect(s.provisional).toBe(false);
  });

  it('the SHORT is the exact mirror: the same day with every price negated', () => {
    const cs = vee();
    const up = run(cs);
    const down = run(negate(cs));
    expect(down.signals.filter((s) => s.side === 'long')).toHaveLength(0);
    const mirrored = down.signals.map((s) => ({ ...s, side: 'long', entry: -s.entry, tp: -s.tp, sl: -s.sl, extreme: -s.extreme, exit: s.exit === undefined ? undefined : -s.exit }));
    const original = up.signals.map((s) => ({ ...s, exit: s.exit }));
    expect(mirrored.length).toBe(original.length);
    mirrored.forEach((m, i) => {
      const o = original[i] as VwapIndSignal;
      expect({ ...m, entry: 0, tp: 0, sl: 0, extreme: 0, exit: 0 }).toEqual({ ...o, entry: 0, tp: 0, sl: 0, extreme: 0, exit: 0 });
      for (const key of ['entry', 'tp', 'sl', 'extreme', 'exit'] as const) expect(m[key] as number).toBeCloseTo(o[key] as number, 9);
    });
    // Also with the exits and a second setup (a new low, a stop loss).
    const more = [...cs, ...path(cs.at(-1)!.t + MIN, [...steps(cs.at(-1)!.c, -0.7, 14), ...steps(cs.at(-1)!.c - 9.8, 0.8, 14)], 1000, cs.at(-1)!.c)];
    const a = run(more).signals.map((s) => [s.bar, s.outcome, s.closedBar]);
    const b = run(negate(more)).signals.map((s) => [s.bar, s.outcome, s.closedBar]);
    expect(b).toEqual(a);
    expect(a.length).toBeGreaterThan(1);
  });

  it('FD-VWAPHUG: the touch is `touchPct` % of the close under VWAP (the entry its close; 0: a close past VWAP only); a wick through the EMA’s level that closes back is none', () => {
    const cs = vee();
    const b = (longs(run(cs))[0] as VwapIndSignal).bar;
    expect(gapOf(run(cs), cs, b)).toBeGreaterThan(0);
    // The EMA 0.005 % under VWAP at a close: the signal there; 0.02 % under: none on that candle.
    const touched = nextAt(cs.slice(0, b), -0.005);
    expect(longs(run(touched))[0]).toMatchObject({ bar: b, entry: touched[b]!.c, provisional: false });
    expect(longs(run(nextAt(cs.slice(0, b), -0.02)))).toEqual([]);
    // In the V the EMA jumps past VWAP in a candle: a wider touch (0.4 %) takes the one before, still under VWAP.
    const wide = run(cs, { touchPct: 0.4 });
    const w = longs(wide)[0] as VwapIndSignal;
    expect(w.bar).toBe(b - 1);
    expect(gapOf(wide, cs, w.bar)).toBeLessThan(0);
    expect(gapOf(wide, cs, w.bar)).toBeGreaterThanOrEqual(-0.4);
    expect(w.entry).toBe(cs[w.bar]!.c);
    expect(longs(run(cs, { touchPct: 0 }))[0]!.bar).toBe(b);
    // The user's 16:41: the price far up inside a candle (the EMA past VWAP for a moment), its close back: no signal on it.
    const wick = cs.map((c, i) => (i === b - 1 ? { ...c, h: c.h + 3 } : c));
    const wb = (longs(run(wick))[0] as VwapIndSignal).bar;
    expect(wb).toBeGreaterThanOrEqual(b);
    expect(run(negate(wick)).signals.find((x) => x.side === 'short')!.bar).toBe(wb);
  });

  it('FD-LOCALLOW: one entry a local low: a second cross without a lower low than the first is a LONG from its own low (the lowest since the EMA closed across VWAP)', () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    // Down under VWAP (not under the first low), then up through it again.
    const t = cs.at(-1)!.t + MIN;
    const back = path(t, [...steps(cs.at(-1)!.c, -0.8, 10), ...steps(cs.at(-1)!.c - 8, 0.8, 12)], 1000, cs.at(-1)!.c);
    const all = [...cs, ...back];
    const r = run(all);
    expect(Math.min(...back.map((c) => c.l))).toBeGreaterThan(s.extreme);
    expect(longs(r)).toHaveLength(2);
    const second = longs(r)[1] as VwapIndSignal;
    expect(r.ema.slice(cs.length).some((e, i) => e < (r.vwap[cs.length + i] as number))).toBe(true);
    // Its low: the lowest from the candle after the EMA's last close across VWAP before it, the last of equal ones.
    let x = second.bar - 1;
    while (x > 1 && !((r.ema[x - 1] as number) <= (r.vwap[x - 1] as number) && (r.ema[x] as number) > (r.vwap[x] as number))) x--;
    expect(x).toBeGreaterThanOrEqual(s.bar);
    const lows = all.slice(x + 1, second.bar).map((c) => c.l);
    expect(second.extreme).toBe(Math.min(...lows));
    expect(second.extremeBar).toBe(x + 1 + lows.lastIndexOf(second.extreme));
    expect(second.extremeBar).toBeGreaterThan(cs.length - 1);
    expect(second.extreme).toBeLessThan(r.vwap[second.extremeBar] as number);
    expect(second.tp - second.entry).toBeCloseTo(second.entry - second.extreme, 10);
    expect(second.entry - second.sl).toBeCloseTo((second.entry - second.extreme) / 3, 10);
    // Under the first low: the same, from the lower low.
    const lower = path(t, [...steps(cs.at(-1)!.c, -0.7, 14), ...steps(cs.at(-1)!.c - 9.8, 0.8, 14)], 1000, cs.at(-1)!.c);
    const r2 = run([...cs, ...lower]);
    expect(longs(r2)).toHaveLength(2);
    expect((longs(r2)[1] as VwapIndSignal).extreme).toBe(Math.min(...lower.map((c) => c.l)));
  });

  it('FD-VWAP235: a share’s day is the 23/5 one: from 20:00 New York the evening before, FD-LOCALLOW its first local low from its start (the night’s, the pre-market’s), signals at any hour', () => {
    // Monday 7 Dec 2026, 19:58 and 19:59 New York, then 21:00 after the pause: Tuesday's day starts there.
    const edge = [...path(Date.UTC(2026, 11, 8, 0, 58), [100, 100.1]), ...path(Date.UTC(2026, 11, 8, 2, 0), [100.2, 100.3])];
    expect(run(edge, {}, undefined, SHARE_VWAP_ZONE).periodStart).toEqual([true, false, true, false]);
    // A LONG at night (21:58 New York), from the night's low.
    const night = vee(Date.UTC(2026, 11, 8, 2, 30));
    const n = longs(run(night, {}, undefined, SHARE_VWAP_ZONE))[0] as VwapIndSignal;
    expect(n.time).toBe(Date.UTC(2026, 11, 8, 2, 58));
    expect(n.extreme).toBe(Math.min(...night.slice(0, n.bar).map((c) => c.l)));
    // Before 6 Dec no source has the night: the day starts at the pre-market's 04:00; no cross since: its low is the local one.
    const pre = Date.UTC(2026, 11, 2, 9, 0);
    const open = Date.UTC(2026, 11, 2, 14, 30);
    const early = path(pre, [100, 90, 100, 100], 1000, 100);
    const r = run([...path(Date.UTC(2026, 11, 1, 20, 50), [100, 100]), ...early, ...vee(open)], {}, open + 60 * MIN, SHARE_VWAP_ZONE);
    expect(r.periodStart.indexOf(true, 1)).toBe(2);
    // The LONG in the session counts its unit from the pre-market's low (before, the regular session's).
    expect(longs(r)[0]).toMatchObject({ extreme: 89.95, extremeBar: 4 }); // the last of the two equal lows (04:01, 04:02)
    expect(longs(r)[0]!.time).toBeGreaterThanOrEqual(open);
  });
});

describe('[DE] VWAP (FD-VWAPEMA): the video’s filters', () => {
  it('FD-VWAP235: VWAP’s slope: a LONG through a rising VWAP is skipped (said once), through a flat one taken; the SHORT’s mirror', () => {
    const cs = vee();
    const b = (longs(run(cs)) [0] as VwapIndSignal).bar;
    const on = { vwapSlopeFilter: true };
    const r = run(cs, on);
    // VWAP rose on the three closed candles before the cross more than 0.01% of the price a candle on average.
    expect(((r.vwap[b - 1] as number) - (r.vwap[b - 4] as number)) / 3).toBeGreaterThan(0.0001 * cs[b - 1]!.c);
    expect(longs(r)).toHaveLength(0);
    expect(r.skipped).toEqual([{ side: 'long', bar: b, time: cs[b]!.t, reason: 'slope' }]);
    // A looser flat (0.05% a candle): the same rise is flat.
    expect(longs(run(cs, { ...on, vwapSlopePct: 0.05 }))).toHaveLength(1);
    // The SHORT: through a falling VWAP, skipped.
    const down = run(negate(cs), on);
    expect(down.signals).toEqual([]);
    expect(down.skipped).toEqual([{ side: 'short', bar: b, time: cs[b]!.t, reason: 'slope' }]);
    // VWAP held flat by an hour of heavy volume (closes under hlc3: the EMA under VWAP), the V traded light: taken.
    const heavy = Array.from({ length: 60 }, (_, i) => ({ t: T0 + i * MIN, o: 100, h: 100.3, l: 99.95, c: 100, v: 1e6 }));
    const flat = [...heavy, ...path(T0 + 60 * MIN, V_CLOSES.slice(1), 1, 100)];
    const f = run(flat, on);
    expect(longs(f)).toHaveLength(1);
    expect(f.skipped).toEqual([]);
  });

  it('a flat EMA after its turn: no entry (said once); with the filter off, the signal', () => {
    // Down to the low, up enough for the EMA to turn, flat for a while (the EMA flattens), then up through VWAP.
    const closes = [100, ...steps(100, -0.25, 20), 95.2, 95.6, 96.0, ...Array(25).fill(96.0), ...steps(96, 0.6, 14)];
    const cs = path(T0, closes);
    const r = run(cs);
    expect(longs(r)).toHaveLength(0);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]).toMatchObject({ side: 'long', reason: 'flat' });
    expect(longs(run(cs, { flatFilter: false }))).toHaveLength(1);
    // The plain V turns without going flat.
    expect(run(vee()).skipped).toEqual([]);
    // A stricter definition (more candles) keeps it.
    expect(longs(run(cs, { flatBars: 50 }))).toHaveLength(1);
    // FD-LOCALLOW: it cancels only that low: after the cross, a new dip under VWAP (above the first low) enters.
    const top = cs.at(-1)!.c;
    const again = [...cs, ...path(cs.at(-1)!.t + MIN, [...steps(top, -0.86, 10), ...Array(6).fill(95.8), ...steps(95.8, 0.8, 12)], 1000, top)];
    const ra = run(again);
    expect(Math.min(...again.slice(cs.length).map((c) => c.l))).toBeGreaterThan(Math.min(...cs.map((c) => c.l)));
    expect(longs(ra)).toHaveLength(1);
    expect(longs(ra)[0]!.extremeBar).toBeGreaterThan(cs.length - 1);
  });

  it('FD-LOCALLOW: a target at most the round trip’s fees: skipped (said once, with its target); the low not used up: a later touch on it enters', () => {
    const cs = vee();
    const b = (longs(run(cs))[0] as VwapIndSignal).bar;
    // Candle b: the EMA touches VWAP (0.005 % under it); then down (the EMA well under it), then up past it (a touch again).
    let all = nextAt(cs.slice(0, b), -0.005);
    for (const g of [-0.3, -0.3, 0.3]) all = nextAt(all, g);
    // Off: the touch at b is the entry, and it used the low (one entry a low).
    const off = longs(run(all, { feeFilter: false }));
    expect(off.map((x) => x.bar)).toEqual([b]);
    const first = off[0] as VwapIndSignal;
    const low = first.extreme;
    const t1 = ((first.entry - low) / first.entry) * 100;
    // Fees equal to its target: skipped; the later touch, from the same low, has a larger one: it enters.
    const eq1 = run(all, { feePct: t1 });
    expect(longs(eq1)).toHaveLength(1);
    const later = longs(eq1)[0] as VwapIndSignal;
    expect(later).toMatchObject({ bar: b + 3, extreme: low, entry: all[b + 3]!.c });
    expect(Math.min(...all.slice(b).map((c) => c.l))).toBeGreaterThan(low);
    expect(eq1.skipped).toEqual([{ side: 'long', bar: b, time: all[b]!.t, reason: 'fees', targetPct: expect.closeTo(t1, 9) }]);
    const t2 = ((later.entry - low) / later.entry) * 100;
    expect(t2).toBeGreaterThan(t1);
    // Between the two: the same; equal to the larger: both skipped (said once for the low).
    const fee = (t1 + t2) / 2;
    expect(longs(run(all, { feePct: fee })).map((x) => x.bar)).toEqual([b + 3]);
    const eq2 = run(all, { feePct: t2 });
    expect(longs(eq2)).toEqual([]);
    expect(eq2.skipped.map((x) => x.bar)).toEqual([b]);
    // The SHORT's mirror.
    expect(run(negate(all), { feePct: fee }).signals.map((x) => [x.side, x.bar])).toEqual([['short', b + 3]]);
    expect(run(negate(all), { feePct: fee }).skipped).toEqual([{ side: 'short', bar: b, time: all[b]!.t, reason: 'fees', targetPct: expect.closeTo(t1, 9) }]);
  });
});

describe('[DE] VWAP (FD-VWAPNEAR): no entry after the EMA stayed near VWAP', () => {
  /**
   * An hour at 100 (a coin's session to 23:59 UTC), then the next day (VWAP from 00:00 UTC): 40 candles at 100, a dip
   * with a wick to 99 (the low) and a climb: the EMA within 0.04 % of VWAP all along; the cross: candle 105, the 45th
   * of its session.
   */
  const day = (): Candle[] => {
    const cs = path(Date.UTC(2026, 11, 1, 23, 0), [...Array<number>(100).fill(100), 99.95, 99.9, 99.9, 99.95, 100, 100.05, 100.1, 100.15, 100.2, 100.3, 100.4, 100.5]);
    (cs[101] as Candle).l = 99;
    return cs;
  };
  const CROSS = 105;
  /** The largest EMA – VWAP distance (a percent of the close) on candles from..to. */
  const widest = (r: VwapIndResult, cs: Candle[], from: number, to: number) => Math.max(...Array.from({ length: to - from + 1 }, (_, k) => Math.abs(gapOf(r, cs, from + k))));

  it('the cross after 30 candles near VWAP: skipped (said once); the filter off: the LONG; on by default (30 candles, 0.15 %)', () => {
    const cs = day();
    const r = run(cs);
    expect(r.signals).toEqual([]);
    expect(r.skipped).toEqual([{ side: 'long', bar: CROSS, time: cs[CROSS]!.t, reason: 'near' }]);
    expect(widest(r, cs, CROSS - 30, CROSS - 1)).toBeLessThan(0.04);
    const off = run(cs, { nearFilter: false });
    expect(off.signals.map((x) => [x.side, x.bar, x.extreme])).toEqual([['long', CROSS, 99]]);
    expect(off.skipped).toEqual([]);
  });

  it('the window: the N candles before the cross’s (not its own), each at most the distance (equal: near)', () => {
    const cs = day();
    const r = run(cs, { nearFilter: false });
    // One candle: 104 only (0.022 %); two: 103 too (0.031 %).
    const one = widest(r, cs, CROSS - 1, CROSS - 1);
    const two = widest(r, cs, CROSS - 2, CROSS - 1);
    expect(two).toBeGreaterThan(one);
    expect(run(cs, { nearBars: 1, nearPct: one }).skipped.map((x) => x.reason)).toEqual(['near']);
    expect(run(cs, { nearBars: 1, nearPct: one * 0.999 }).signals).toHaveLength(1);
    expect(run(cs, { nearBars: 2, nearPct: one }).signals).toHaveLength(1);
    expect(run(cs, { nearBars: 2, nearPct: two }).signals).toHaveLength(0);
  });

  it('only its session’s candles: 45 before the cross skip it, 46 do not (the day before, near VWAP too, does not count)', () => {
    const cs = day();
    expect(run(cs).periodStart[60]).toBe(true);
    expect(run(cs, { nearBars: 45 }).skipped.map((x) => x.reason)).toEqual(['near']);
    expect(run(cs, { nearBars: 46 }).signals.map((x) => x.bar)).toEqual([CROSS]);
  });

  it('a skipped cross does not use the low up: the EMA further than the distance before the next touch, the LONG from the same low', () => {
    // After the cross (105): back down to 99.6 (lows above the wick's 99), the EMA 0.16 % under VWAP, then up again.
    const cs = path(Date.UTC(2026, 11, 1, 23, 0), [...Array<number>(100).fill(100), 99.95, 99.9, 99.9, 99.95, 100, 100.05, 100, 99.9, 99.8, 99.7, 99.6, 99.7, 99.8, 99.9, 100, 100.1, 100.2, 100.3, 100.4, 100.5]);
    (cs[101] as Candle).l = 99;
    const r = run(cs);
    expect(r.skipped.map((x) => [x.bar, x.reason])).toEqual([[CROSS, 'near']]);
    expect(r.signals.map((x) => [x.side, x.bar, x.extreme])).toEqual([['long', 116, 99]]);
    expect(widest(r, cs, 116 - 30, 115)).toBeGreaterThan(0.15);
  });

  it('the SHORT is the mirror; a signal forming is skipped too', () => {
    const cs = day();
    expect(run(negate(cs)).skipped).toEqual([{ side: 'short', bar: CROSS, time: cs[CROSS]!.t, reason: 'near' }]);
    expect(run(negate(cs), { nearFilter: false }).signals.map((x) => [x.side, x.bar])).toEqual([['short', CROSS]]);
    // The cross's candle not closed yet: no signal forming; the filter off: one.
    const open = cs.slice(0, CROSS + 1);
    const now = open[CROSS]!.t + 30_000;
    expect(run(open, {}, now).forming).toBeNull();
    expect(run(open, { nearFilter: false }, now).forming).toMatchObject({ side: 'long', bar: CROSS, provisional: true });
  });
});

describe('[DE] VWAP (FD-VWAPHUG): the EMA hugging VWAP', () => {
  /**
   * The user's SPCX (4 Dec, 14:00–14:39): a touch at b with the EMA just past VWAP (0.02 %), the stop loss at the next
   * candle with the EMA back under it within the band, three candles hugging it, a touch again, then up.
   */
  const hug = () => {
    const cs = vee();
    const b = (longs(run(cs))[0] as VwapIndSignal).bar;
    let all = nextAt(cs.slice(0, b), 0.02);
    const first = longs(run(all))[0] as VwapIndSignal;
    all = nextAt(all, -0.02, { low: first.sl - 0.01 });
    for (const g of [-0.03, -0.03, -0.03, -0.005, 0.2, 0.5, 1]) all = nextAt(all, g);
    return { all, b, first };
  };

  it('a cross back under VWAP within the band is ignored: after the stop loss, the next touch enters from the same low; band 0: the low moved', () => {
    const { all, b, first } = hug();
    const r = run(all);
    expect(gapOf(r, all, b)).toBeCloseTo(0.02, 6);
    expect(longs(r).map((x) => [x.bar, x.outcome])).toEqual([
      [b, 'sl'],
      [b + 5, 'tp'],
    ]);
    const again = longs(r)[1] as VwapIndSignal;
    expect(again).toMatchObject({ extreme: first.extreme, extremeBar: first.extremeBar, entry: all[b + 5]!.c });
    expect(again.tp - again.entry).toBeCloseTo(again.entry - first.extreme, 10);
    // Between them the EMA within the band (0.05 %), further under VWAP than the touch.
    for (let j = b + 1; j < b + 5; j++) expect(gapOf(r, all, j)).toBeLessThan(-0.01);
    for (let j = b + 1; j < b + 5; j++) expect(gapOf(r, all, j)).toBeGreaterThanOrEqual(-0.05);
    // Band 0 (the rule before): the cross at b ends the low; the next one is b + 1's, its target under the fees.
    const off = run(all, { hugPct: 0 });
    expect(longs(off).map((x) => x.bar)).toEqual([b]);
    expect(off.skipped).toContainEqual(expect.objectContaining({ side: 'long', bar: b + 5, reason: 'fees' }));
    // The SHORT's mirror.
    expect(run(negate(all)).signals.filter((x) => x.side === 'short').map((x) => [x.bar, x.outcome, -x.extreme])).toEqual([
      [b, 'sl', first.extreme],
      [b + 5, 'tp', first.extreme],
    ]);
  });

  it('the EMA further from VWAP than the band after the cross: the low used; a trade not lost: no new entry from its low either', () => {
    const { all, b } = hug();
    // A band of 0.01 %: the EMA 0.02 % past VWAP at b ends the low there.
    expect(longs(run(all, { hugPct: 0.01 })).map((x) => x.bar)).toEqual([b]);
    // The first trade at its take profit (the next candle's high there, the EMA still within the band), then the EMA back
    // under VWAP within the band and a touch: one entry a low.
    const cs = vee();
    const b2 = (longs(run(cs))[0] as VwapIndSignal).bar;
    let won = nextAt(cs.slice(0, b2), 0.02);
    const s = longs(run(won))[0] as VwapIndSignal;
    won = nextAt(won, 0.03, { high: s.tp + 0.01 });
    expect(longs(run(won))[0]).toMatchObject({ outcome: 'tp', closedBar: b2 + 1 });
    for (const g of [-0.02, -0.03, -0.03, -0.03, -0.005, 0.2]) won = nextAt(won, g);
    expect(longs(run(won)).map((x) => x.bar)).toEqual([b2]);
  });
});

describe('[DE] VWAP (FD-VWAPEMA): the exits', () => {
  const after = (cs: Candle[], ps: [number, number, number, number][]) => {
    const t = cs.at(-1)!.t;
    return [...cs, ...ps.map(([o, h, l, c], i) => ({ t: t + (i + 1) * MIN, o, h, l, c, v: 1000 }))];
  };
  const base = () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    return { cs: cs.slice(0, s.bar + 1), s };
  };

  it('the stop loss and the take profit touched; a candle touching both: the stop loss', () => {
    const { cs, s } = base();
    const p = s.entry;
    const sl = run(after(cs, [[p, p + 0.1, s.sl - 0.01, p]]));
    expect(longs(sl)[0]).toMatchObject({ outcome: 'sl', closedBar: cs.length, exit: s.sl });
    expect(sl.markers.filter((m) => m.side === 'long')).toEqual([
      { bar: s.bar, side: 'long', kind: 'signal', state: 'Failed' },
      { bar: cs.length, side: 'long', kind: 'sl', state: 'Sl' },
    ]);
    const tp = run(after(cs, [[p, s.tp + 0.01, p - 0.1, p]]));
    expect(longs(tp)[0]).toMatchObject({ outcome: 'tp', closedBar: cs.length, exit: s.tp });
    expect(longs(run(after(cs, [[p, s.tp + 0.01, s.sl - 0.01, p]])))[0]).toMatchObject({ outcome: 'sl' });
  });

  it('FD-VWAPHUG: the entry is its candle’s close: nothing on that candle ends the signal (its low under the stop loss was before the entry)', () => {
    const { cs, s } = base();
    const b = s.bar;
    const dipped = [...cs.slice(0, b), { ...cs[b]!, l: s.sl - 0.2 }];
    const d = longs(run(dipped))[0] as VwapIndSignal;
    expect(d).toMatchObject({ bar: b, entry: cs[b]!.c, extreme: s.extreme, outcome: 'active' });
    expect(d.sl).toBeCloseTo(s.sl, 10);
    expect(run(negate(dipped)).signals.find((x) => x.side === 'short')).toMatchObject({ bar: b, outcome: 'active' });
  });

  it('FIX-NOSTALL: no exit on time: sitting at the entry, or rising and giving some of it back, it stays active until SL / TP', () => {
    const { cs, s } = base();
    const p = s.entry;
    const risk = s.entry - s.sl;
    // 40 minutes around the entry, never at the stop loss nor the take profit.
    const hover = Array.from({ length: 40 }, () => [p, p + risk / 2, p - risk / 2, p + 0.01] as [number, number, number, number]);
    const r = run(after(cs, hover));
    expect(longs(r)[0]).toMatchObject({ outcome: 'active' });
    expect(r.markers.filter((m) => m.kind === 'exit')).toEqual([]);
    // The user's case (ANT, 4 Dec): up past one risk, then two small red candles back to less than one risk ahead.
    const up = Array.from({ length: 6 }, (_, i) => [p + (i * risk) / 3, p + ((i + 1) * risk) / 3, p + (i * risk) / 3, p + ((i + 1) * risk) / 3] as [number, number, number, number]);
    const back: [number, number, number, number][] = [
      [p + 2 * risk, p + 2 * risk, p + 1.6 * risk, p + 1.6 * risk],
      [p + 1.6 * risk, p + 1.6 * risk, p + 0.9 * risk, p + 0.9 * risk],
      ...Array.from({ length: 10 }, () => [p + 0.9 * risk, p + risk, p + 0.8 * risk, p + 0.9 * risk] as [number, number, number, number]),
    ];
    expect(longs(run(after(cs, [...up, ...back])))[0]).toMatchObject({ outcome: 'active' });
    // A setting saved with the old exit is read without it.
    const saved = vwapIndParamsSchema.parse({ stallExit: true, stallMin: 5 });
    // The installed iOS builds' engine reads `stallExit`: always false for them.
    expect(saved.stallExit).toBe(false);
    expect(saved).not.toHaveProperty('stallMin');
    expect(longs(run(after(cs, hover), { ...saved, ...NO_SLOPE }))[0]).toMatchObject({ outcome: 'active' });
  });

  it('„Exit On Close Back Below VWAP”: off by default; on, a close under VWAP ends it', () => {
    // A low 2 deeper (a wick): a larger unit, the stop loss under VWAP.
    const v = vee();
    const lb = v.map((c) => c.l).lastIndexOf(Math.min(...v.map((c) => c.l)));
    v[lb] = { ...v[lb]!, l: v[lb]!.l - 2 };
    const s = longs(run(v))[0] as VwapIndSignal;
    const cs = v.slice(0, s.bar + 1);
    const p = s.entry;
    expect(s.sl).toBeLessThan(run(cs).vwap.at(-1) as number);
    // A close between the stop loss and VWAP, with too little volume to move it.
    const c = (s.sl + (run(cs).vwap.at(-1) as number)) / 2;
    const dip = [...cs, { t: cs.at(-1)!.t + MIN, o: p, h: p, l: c, c, v: 1 }];
    const r0 = run(dip, {});
    expect(c).toBeGreaterThan(s.sl);
    expect(c).toBeLessThan(r0.vwap.at(-1) as number);
    expect(longs(r0)[0]).toMatchObject({ outcome: 'active' });
    expect(longs(run(dip, { vwapExit: true }))[0]).toMatchObject({ outcome: 'vwap', closedBar: cs.length, exit: c });
  });

  it('the session’s end: a coin’s at 00:00 UTC, a share’s 23/5 day at 20:00 New York (13:00 on an early close); past the last candle too', () => {
    const t0 = Date.UTC(2026, 11, 1, 23, 59) - 36 * MIN;
    const cs = vee(t0);
    const s = longs(run(cs))[0] as VwapIndSignal;
    const next = [...cs.slice(0, s.bar + 1)];
    while (next.at(-1)!.t < Date.UTC(2026, 11, 2)) {
      const c = next.at(-1)!;
      next.push({ ...c, t: c.t + MIN, o: s.entry, h: s.entry + 0.01, l: s.entry - 0.01, c: s.entry });
    }
    const r = run(next, {});
    expect(longs(r)[0]).toMatchObject({ outcome: 'eod', closedBar: next.length - 2 });
    // No candle of the next day yet, the day over: it ends on the last one.
    expect(longs(run(next.slice(0, -1), {}, Date.UTC(2026, 11, 2, 0, 5)))[0]).toMatchObject({ outcome: 'eod', closedBar: next.length - 2 });
    // FD-VWAPEMA: a share: its day ends at 20:00 New York (the pause): the next day's first candle (21:00) ends it on the
    // last one, 19:59 (00:59 UTC); past the last candle once 20:00 has come.
    const share = (from: number, until: number) => {
      const day = vee(from);
      const b = (longs(run(day, {}, undefined, SHARE_VWAP_ZONE))[0] as VwapIndSignal).bar;
      const out = [...day.slice(0, b + 1)];
      while (out.at(-1)!.t < until) out.push({ ...out.at(-1)!, t: out.at(-1)!.t + MIN });
      return out;
    };
    const eve = share(Date.UTC(2026, 11, 8, 0, 59) - 40 * MIN, Date.UTC(2026, 11, 8, 0, 59));
    const at2100 = [...eve, { ...eve.at(-1)!, t: Date.UTC(2026, 11, 8, 2, 0) }];
    expect(longs(run(at2100, {}, undefined, SHARE_VWAP_ZONE))[0]).toMatchObject({ outcome: 'eod', closedTime: Date.UTC(2026, 11, 8, 0, 59) });
    expect(longs(run(eve, {}, Date.UTC(2026, 11, 8, 1, 0), SHARE_VWAP_ZONE))[0]).toMatchObject({ outcome: 'eod', closedTime: Date.UTC(2026, 11, 8, 0, 59) });
    expect(longs(run(eve, {}, Date.UTC(2026, 11, 8, 0, 59, 30), SHARE_VWAP_ZONE))[0]).toMatchObject({ outcome: 'active' });
    // Christmas Eve (an early close): at 13:00, on its 12:59 candle (17:59 UTC); no signal after it.
    const xmas = share(Date.UTC(2026, 11, 24, 17, 59) - 35 * MIN, Date.UTC(2026, 11, 24, 18, 5));
    expect(longs(run(xmas, {}, undefined, SHARE_VWAP_ZONE))[0]).toMatchObject({ outcome: 'eod', closedTime: Date.UTC(2026, 11, 24, 17, 59) });
    expect(run(vee(Date.UTC(2026, 11, 24, 18, 10)), {}, undefined, SHARE_VWAP_ZONE).signals).toEqual([]);
  });
});

describe('[DE] VWAP (FD-VWAPONE): one trade at a time; the EMA back at VWAP ends it', () => {
  /** The V with its low `k` deeper (a wick): a larger unit, the stop loss under VWAP; its LONG and the candles to it. */
  const deep = (k = 4) => {
    const v = vee();
    const lb = v.map((c) => c.l).lastIndexOf(Math.min(...v.map((c) => c.l)));
    v[lb] = { ...v[lb]!, l: v[lb]!.l - k };
    const s = longs(run(v))[0] as VwapIndSignal;
    return { cs: v.slice(0, s.bar + 1), s };
  };

  it('emaBackAt: from more than the touch past VWAP its way to at most it, or more than it across; inside the touch: not; a SHORT the mirror', () => {
    const cs = [0, 1, 2, 3, 4].map((i) => ({ t: i * MIN, o: 100, h: 100, l: 100, c: 100, v: 1 }));
    const vw = [100, 100, 100, 100, 100];
    // EMA − VWAP: 0.02 %, 0.005 %, −0.005 %, −0.02 %, then NaN.
    const ema = [100.02, 100.005, 99.995, 99.98, NaN];
    const at = (e: number[], w: number[], c: Candle[], dir: number) => [0, 1, 2, 3, 4].map((i) => emaBackAt(e, w, c, i, dir, 0.01));
    expect(at(ema, vw, cs, 1)).toEqual([false, true, false, true, false]);
    // A SHORT's on the prices negated: the same.
    const neg = (xs: number[]) => xs.map((x) => -x);
    expect(at(neg(ema), neg(vw), negate(cs), -1)).toEqual([false, true, false, true, false]);
    // A SHORT on the same prices: EMA from under VWAP up to it (0.02 % under → 0.005 % under: not yet; past: across).
    expect(at([99.98, 99.995, 100.005, 100.02, NaN], vw, cs, -1)).toEqual([false, true, false, true, false]);
  });

  it('the LONG ends at the close the EMA comes back to VWAP (its exit that close), and the SHORT that starts there is the only open trade', () => {
    const { cs, s } = deep();
    const r0 = run(cs);
    expect(gapOf(r0, cs, s.bar)).toBeGreaterThan(0.01);
    const back = nextAt(cs, 0.005);
    const b = back.length - 1;
    expect(back[b]!.l).toBeGreaterThan(s.sl);
    const r = run(back);
    expect(longs(r)[0]).toMatchObject({ outcome: 'vwap', closedBar: b, exit: back[b]!.c });
    expect(r.signals.find((x) => x.side === 'short')).toMatchObject({ bar: b, entry: back[b]!.c, outcome: 'active' });
    expect(r.markers.filter((m) => m.bar === b)).toEqual([
      { bar: b, side: 'long', kind: 'exit', state: 'Exit' },
      { bar: b, side: 'short', kind: 'signal', state: '' },
    ]);
    // Across VWAP at once: the same end.
    const across = nextAt(cs, -0.03);
    expect(longs(run(across))[0]).toMatchObject({ outcome: 'vwap', closedBar: across.length - 1, exit: across.at(-1)!.c });
    // The EMA still rising away: active.
    expect(longs(run(nextAt(nextAt(cs, 0.2), 0.3)))[0]).toMatchObject({ outcome: 'active' });
    // The SHORT the mirror.
    const nr = run(negate(back));
    expect(nr.signals.map((x) => [x.side, x.bar, x.outcome, x.closedBar ?? null])).toEqual(r.signals.map((x) => [x.side === 'long' ? 'short' : 'long', x.bar, x.outcome, x.closedBar ?? null]));
  });

  it('the EMA inside the touch after the entry is no exit; past it the other way, the exit; „Exit When EMA Touches VWAP” off: none', () => {
    // A low 8 deeper: the stop loss under the dip that takes the EMA across.
    const { cs, s } = deep(8);
    // A touch of 0.2 %: the entry's EMA (0.12 % over VWAP) is inside it.
    const p = { touchPct: 0.2 };
    expect(longs(run(cs, p))[0]).toMatchObject({ bar: s.bar, outcome: 'active' });
    const hover = nextAt(nextAt(cs, 0.05), -0.05);
    expect(longs(run(hover, p))[0]).toMatchObject({ outcome: 'active' });
    const out = nextAt(hover, -0.25);
    expect(out.at(-1)!.l).toBeGreaterThan(s.sl);
    expect(longs(run(out, p))[0]).toMatchObject({ outcome: 'vwap', closedBar: out.length - 1, exit: out.at(-1)!.c });
    expect(longs(run(out, { ...p, emaExit: false }))[0]).toMatchObject({ outcome: 'active' });
  });

  it('with the exit off, a signal the other way still ends the open trade at its entry (the trend turned); without SHORTs shown, it stays', () => {
    const { cs } = deep();
    const back = nextAt(cs, 0.005);
    const b = back.length - 1;
    const r = run(back, { emaExit: false });
    const short = r.signals.find((x) => x.side === 'short') as VwapIndSignal;
    expect(short).toMatchObject({ bar: b, outcome: 'active' });
    expect(longs(r)[0]).toMatchObject({ outcome: 'vwap', closedBar: b, exit: short.entry });
    expect(longs(run(back, { emaExit: false, showShort: false }))[0]).toMatchObject({ outcome: 'active' });
    // Forming on the candle not closed: the open trade stays.
    const live = run(back, {}, back[b]!.t + 20_000);
    expect(live.forming).toMatchObject({ side: 'short', bar: b, provisional: true });
    expect(longs(live)[0]).toMatchObject({ outcome: 'active' });
  });
});

describe('[DE] VWAP (FD-VWAPEMA): the candle not yet closed', () => {
  it('FD-VWAPHUG: a touch at its close so far is a signal forming (it may still go: the bots enter at the closes); back: none; its touches end a signal', () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    const live = cs.slice(0, s.bar + 1);
    const r = run(live, {}, live.at(-1)!.t + 20_000);
    expect(r.closed).toBe(s.bar - 1);
    expect(longs(r)).toEqual([]);
    expect(r.forming).toMatchObject({ side: 'long', bar: s.bar, entry: live.at(-1)!.c, provisional: true });
    expect(r.markers.at(-1)).toEqual({ bar: s.bar, side: 'long', kind: 'signal', state: 'Forming' });
    expect(run(live).forming).toBeNull();
    // The same candle far up for a moment, back at the close before so far: none forming.
    const back = [...cs.slice(0, s.bar), { ...cs[s.bar]!, h: cs[s.bar]!.h + 1, c: cs[s.bar - 1]!.c }];
    expect(run(back, {}, back.at(-1)!.t + 20_000).forming).toBeNull();
    // The next candle forming: its low under the stop loss ends the signal.
    const p = s.entry;
    const touch = [...live, { t: live.at(-1)!.t + MIN, o: p, h: p, l: s.sl - 0.01, c: p, v: 10 }];
    expect(longs(run(touch, {}, touch.at(-1)!.t + 5_000))[0]).toMatchObject({ outcome: 'sl' });
  });

  it('the latest signal of each side is the one whose levels are shown; both sides may be off', () => {
    const r = run(vee());
    expect(latestBySide(r).map((s) => s.side)).toEqual(['long']);
    expect(run(vee(), { showLong: false, showShort: false }).signals).toEqual([]);
  });

  it('the inputs: the old strategy’s and the windows are read without them; the video’s defaults; the limits', () => {
    const p = vwapIndParamsSchema.parse({ dayTrend: true, levels: 'Percent', slPct: 2, afterBand: true, bandMult: 2, morningWindow: true, middayWindow: false });
    expect(p).not.toHaveProperty('dayTrend');
    expect(p).not.toHaveProperty('levels');
    expect(p).not.toHaveProperty('afterBand');
    expect(p).not.toHaveProperty('morningWindow');
    expect(p).not.toHaveProperty('middayWindow');
    expect(p.bandMult).toBe(2);
    expect(DEFAULT_VWAP_IND_PARAMS).toMatchObject({ emaLength: 9, flatFilter: true, flatBars: 3, flatPct: 0.01, vwapSlopeFilter: true, vwapSlopeBars: 3, vwapSlopePct: 0.01, feeFilter: true, feePct: 0.3, nearFilter: true, nearBars: 30, nearPct: 0.15, hugPct: 0.05, touchPct: 0.01, emaExit: true, vwapExit: false, showEma: true, showZones: true, showZoneText: false, showMove: false });
    expect(vwapIndParamsSchema.safeParse({ vwapSlopeBars: 0 }).success).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ emaLength: 1 }).success).toBe(false);
    // FD-LOCALLOW: a setting saved before the fees gets them on; the fees from 0 to 5 %.
    expect(vwapIndParamsSchema.parse({ flatFilter: false })).toMatchObject({ feeFilter: true, feePct: 0.3 });
    expect(vwapIndParamsSchema.safeParse({ feePct: 0 }).success).toBe(true);
    expect(vwapIndParamsSchema.safeParse({ feePct: -0.1 }).success).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ feePct: 5.1 }).success).toBe(false);
    // FD-VWAPHUG: a setting saved before gets the bands; from 0 to 5 %.
    expect(vwapIndParamsSchema.parse({ flatFilter: false })).toMatchObject({ hugPct: 0.05, touchPct: 0.01 });
    for (const key of ['hugPct', 'touchPct'] as const) {
      expect(vwapIndParamsSchema.safeParse({ [key]: 0 }).success).toBe(true);
      expect(vwapIndParamsSchema.safeParse({ [key]: -0.01 }).success).toBe(false);
      expect(vwapIndParamsSchema.safeParse({ [key]: 5.1 }).success).toBe(false);
    }
    // FD-VWAPNEAR: a setting saved before gets it on (30 candles, 0.15 %); from 1 to 500 candles, above 0 to 5 %.
    expect(vwapIndParamsSchema.parse({ flatFilter: false })).toMatchObject({ nearFilter: true, nearBars: 30, nearPct: 0.15 });
    for (const [key, bad, good] of [['nearBars', [0, 501, 1.5], [1, 500]], ['nearPct', [0, 5.1], [0.0001, 5]]] as const) {
      for (const v of bad) expect(vwapIndParamsSchema.safeParse({ [key]: v }).success).toBe(false);
      for (const v of good) expect(vwapIndParamsSchema.safeParse({ [key]: v }).success).toBe(true);
    }
    // FIX-NOSTALL: the old „Exit Without Progress” keys are read without them.
    expect(vwapIndParamsSchema.safeParse({ stallExit: true, stallMin: 0 }).success).toBe(true);
    expect(DEFAULT_VWAP_IND_PARAMS.stallExit).toBe(false);
    expect(vwapIndParamsSchema.parse({ stallExit: true }).stallExit).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ showLong: false, showShort: false }).success).toBe(true);
  });
});
