// FD-VWAPEMA: [DE] VWAP's rules (the day's low, the 9 EMA's first cross after it, the entry at the cross level, the
// measured move), its filters (the flat EMA, FD-VWAP235 VWAP's slope), its exits, the candle not yet closed, the bots'
// armed level, the SHORT as the exact mirror of the LONG, and FD-VWAP235 a share's 23/5 day.
import { describe, expect, it } from 'vitest';
import type { Candle } from './slingshot.ts';
import { SHARE_VWAP_ZONE, UTC_ZONE, type VwapZone } from './vwap.ts';
import { DEFAULT_VWAP_IND_PARAMS, vwapIndParamsSchema, type VwapIndParams } from './vwap-params.ts';
import { latestBySide, runVwapIndicator, type VwapIndResult, type VwapIndSignal } from './vwap-indicator.ts';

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
/** The cross level of candle i from the close before it (α = 0.2 for 9). */
const levelOf = (r: VwapIndResult, i: number) => ((r.vwap[i - 1] as number) - 0.8 * (r.ema[i - 1] as number)) / 0.2;
/** The same candles with every price negated (a LONG's day as a SHORT's). */
const negate = (cs: Candle[]): Candle[] => cs.map((c) => ({ t: c.t, o: -c.o, h: -c.l, l: -c.h, c: -c.c, v: c.v }));

describe('[DE] VWAP (FD-VWAPEMA): the LONG', () => {
  it('the day’s low, the 9 EMA’s first cross up through VWAP after it, the entry at the cross level, 1:3', () => {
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
    // The EMA at or under VWAP at the close before; no close across it since the low.
    expect(r.ema[s.bar - 1]).toBeLessThanOrEqual(r.vwap[s.bar - 1] as number);
    for (let j = s.extremeBar; j < s.bar; j++) expect((r.ema[j] as number) > (r.vwap[j] as number) && (r.ema[j - 1] as number) <= (r.vwap[j - 1] as number)).toBe(false);
    // The entry at the level the price reached inside the candle (not its close), the first candle to reach it.
    const k = levelOf(r, s.bar);
    expect(s.level).toBeCloseTo(k, 10);
    expect(cs[s.bar]!.h).toBeGreaterThanOrEqual(k);
    expect(s.entry).toBeCloseTo(Math.max(cs[s.bar]!.o, k), 10);
    expect(s.entry).not.toBe(cs[s.bar]!.c);
    for (let j = s.extremeBar + 1; j < s.bar; j++) expect(cs[j]!.h).toBeLessThan(levelOf(r, j));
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
    const mirrored = down.signals.map((s) => ({ ...s, side: 'long', entry: -s.entry, tp: -s.tp, sl: -s.sl, extreme: -s.extreme, level: s.level === null ? null : -s.level, exit: s.exit === undefined ? undefined : -s.exit }));
    const original = up.signals.map((s) => ({ ...s, exit: s.exit }));
    expect(mirrored.length).toBe(original.length);
    mirrored.forEach((m, i) => {
      const o = original[i] as VwapIndSignal;
      expect({ ...m, entry: 0, tp: 0, sl: 0, extreme: 0, level: 0, exit: 0 }).toEqual({ ...o, entry: 0, tp: 0, sl: 0, extreme: 0, level: 0, exit: 0 });
      for (const key of ['entry', 'tp', 'sl', 'extreme', 'level', 'exit'] as const) expect(m[key] as number).toBeCloseTo(o[key] as number, 9);
    });
    // Also with the exits and a second setup (a new low, a stop loss).
    const more = [...cs, ...path(cs.at(-1)!.t + MIN, [...steps(cs.at(-1)!.c, -0.7, 14), ...steps(cs.at(-1)!.c - 9.8, 0.8, 14)], 1000, cs.at(-1)!.c)];
    const a = run(more).signals.map((s) => [s.bar, s.outcome, s.closedBar]);
    const b = run(negate(more)).signals.map((s) => [s.bar, s.outcome, s.closedBar]);
    expect(b).toEqual(a);
    expect(a.length).toBeGreaterThan(1);
  });

  it('the entry at the candle’s open when it opened past the level (a gap)', () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    const k = s.level as number;
    cs[s.bar] = { ...cs[s.bar]!, o: k + 0.4, h: Math.max(cs[s.bar]!.h, k + 0.5) };
    const g = longs(run(cs))[0] as VwapIndSignal;
    expect(g.bar).toBe(s.bar);
    expect(g.entry).toBe(k + 0.4);
    expect(g.tp - g.entry).toBeCloseTo(g.entry - g.extreme, 10);
  });

  it('the cross at the close when VWAP fell inside the candle and the price never reached the level', () => {
    const cs = vee();
    const r0 = run(cs);
    const b = (longs(r0)[0] as VwapIndSignal).bar;
    const k = levelOf(r0, b);
    const prev = cs[b - 1]!;
    // A close just under the level; a low near the day's and the candle's volume pull VWAP down under the EMA.
    const c = k - 0.02;
    cs[b] = { t: prev.t + MIN, o: prev.c, h: c, l: (longs(r0)[0] as VwapIndSignal).extreme + 0.01, c, v: 20_000 };
    const r = run(cs);
    const s = longs(r)[0] as VwapIndSignal;
    expect(r.vwap[b]).toBeLessThan(r.vwap[b - 1] as number);
    expect(r.ema[b]).toBeGreaterThan(r.vwap[b] as number);
    expect(s).toMatchObject({ bar: b, level: null, entry: c, provisional: false });
    // On the candle not closed yet: a signal forming (it may still go).
    const f = run(cs.slice(0, b + 1), {}, cs[b]!.t + 20_000);
    expect(longs(f)).toHaveLength(0);
    expect(f.forming).toMatchObject({ side: 'long', bar: b, level: null, provisional: true });
    expect(f.markers.at(-1)).toEqual({ bar: b, side: 'long', kind: 'signal', state: 'Forming' });
  });

  it('one signal a low: a cross after the first one ended, without a new low, is none; a lower low arms the side again', () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    // Down under VWAP (not under the low), then up through it again.
    const t = cs.at(-1)!.t + MIN;
    const back = path(t, [...steps(cs.at(-1)!.c, -0.8, 10), ...steps(cs.at(-1)!.c - 8, 0.8, 12)], 1000, cs.at(-1)!.c);
    const r = run([...cs, ...back]);
    expect(Math.min(...back.map((c) => c.l))).toBeGreaterThan(s.extreme);
    expect(longs(r)).toHaveLength(1);
    expect(r.ema.slice(cs.length).some((e, i) => e < (r.vwap[cs.length + i] as number))).toBe(true);
    expect(r.ema.at(-1)).toBeGreaterThan(r.vwap.at(-1) as number);
    // The same, under the day's low: a new LONG from the new low.
    const lower = path(t, [...steps(cs.at(-1)!.c, -0.7, 14), ...steps(cs.at(-1)!.c - 9.8, 0.8, 14)], 1000, cs.at(-1)!.c);
    const r2 = run([...cs, ...lower]);
    expect(longs(r2)).toHaveLength(2);
    const second = longs(r2)[1] as VwapIndSignal;
    expect(second.extreme).toBe(Math.min(...lower.map((c) => c.l)));
    expect(second.extremeBar).toBeGreaterThan(cs.length - 1);
  });

  it('FD-VWAP235: a share’s day is the 23/5 one: from 20:00 New York the evening before, its night’s and pre-market’s lows the day’s, signals at any hour', () => {
    // Monday 7 Dec 2026, 19:58 and 19:59 New York, then 21:00 after the pause: Tuesday's day starts there.
    const edge = [...path(Date.UTC(2026, 11, 8, 0, 58), [100, 100.1]), ...path(Date.UTC(2026, 11, 8, 2, 0), [100.2, 100.3])];
    expect(run(edge, {}, undefined, SHARE_VWAP_ZONE).periodStart).toEqual([true, false, true, false]);
    // A LONG at night (21:58 New York), from the night's low.
    const night = vee(Date.UTC(2026, 11, 8, 2, 30));
    const n = longs(run(night, {}, undefined, SHARE_VWAP_ZONE))[0] as VwapIndSignal;
    expect(n.time).toBe(Date.UTC(2026, 11, 8, 2, 58));
    expect(n.extreme).toBe(Math.min(...night.slice(0, n.bar).map((c) => c.l)));
    // Before 6 Dec no source has the night: the day starts at the pre-market's 04:00, and its low is the day's.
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
    expect(run(cs.slice(0, b), on).armed).toEqual([]);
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
    expect(run(flat.slice(0, (longs(f)[0] as VwapIndSignal).bar), on).armed).toHaveLength(1);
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

  it('on the entry’s own candle: its high at the take profit, its close at the stop loss (its low may be before the entry)', () => {
    const { cs, s } = base();
    const b = s.bar;
    const k = s.level as number;
    // Opened under the level and rising through it: the entry is the level.
    const under = { ...cs[b]!, o: k - 0.1 };
    const u = longs(run([...cs.slice(0, b), under]))[0] as VwapIndSignal;
    expect(u).toMatchObject({ bar: b, entry: k, level: k });
    const reach = [...cs.slice(0, b), { ...under, h: u.tp + 0.01 }];
    expect(longs(run(reach))[0]).toMatchObject({ bar: b, outcome: 'tp', closedBar: b });
    const lowFirst = [...cs.slice(0, b), { ...under, l: u.sl - 1 }];
    expect(longs(run(lowFirst))[0]).toMatchObject({ bar: b, outcome: 'active' });
    const closedUnder = [...cs.slice(0, b), { ...under, c: u.sl - 0.01, l: u.sl - 0.02 }];
    expect(longs(run(closedUnder))[0]).toMatchObject({ bar: b, outcome: 'sl', closedBar: b });
    // Opened past the level: the entry is the open, the whole candle after it: its low at the stop loss is the stop loss,
    // closed back above or still forming.
    const gapped = { ...cs[b]!, o: k + 0.4, h: Math.max(cs[b]!.h, k + 0.5) };
    const g = longs(run([...cs.slice(0, b), gapped]))[0] as VwapIndSignal;
    const dipped = [...cs.slice(0, b), { ...gapped, l: g.sl - 0.01, c: k + 0.45 }];
    expect(longs(run(dipped))[0]).toMatchObject({ bar: b, entry: k + 0.4, outcome: 'sl', closedBar: b, exit: g.sl });
    expect(longs(run(dipped, {}, dipped[b]!.t + 30_000))[0]).toMatchObject({ outcome: 'sl' });
    // The mirror.
    expect(run(negate(dipped)).signals.find((x) => x.side === 'short')).toMatchObject({ outcome: 'sl', closedBar: b });
    expect(run(negate(lowFirst)).signals.find((x) => x.side === 'short')).toMatchObject({ outcome: 'active' });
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
    expect('stallExit' in saved || 'stallMin' in saved).toBe(false);
    expect(longs(run(after(cs, hover), saved))[0]).toMatchObject({ outcome: 'active' });
  });

  it('„Exit On Close Back Below VWAP”: off by default; on, a close under VWAP ends it', () => {
    const { cs, s } = base();
    const p = s.entry;
    // A close between the stop loss and VWAP (the stop loss is just under it here), with too little volume to move it.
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

describe('[DE] VWAP (FD-VWAPEMA): the candle not yet closed and the bots', () => {
  it('its price at the level is an entry (made: not „forming”); its touches end a signal, its close does not', () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    const live = cs.slice(0, s.bar + 1);
    const r = run(live, {}, live.at(-1)!.t + 20_000);
    expect(r.closed).toBe(s.bar - 1);
    expect(longs(r)[0]).toMatchObject({ bar: s.bar, provisional: false, outcome: 'active' });
    expect(r.forming).toBeNull();
    expect(r.markers.at(-1)).toEqual({ bar: s.bar, side: 'long', kind: 'signal', state: '' });
    // The next candle forming: its low under the stop loss ends it; a close under it so far alone does not.
    const p = s.entry;
    const touch = [...live, { t: live.at(-1)!.t + MIN, o: p, h: p, l: s.sl - 0.01, c: p, v: 10 }];
    expect(longs(run(touch, {}, touch.at(-1)!.t + 5_000))[0]).toMatchObject({ outcome: 'sl' });
    // The entry's candle forming, opened under the level: its close under the stop loss so far does not end it.
    const under = { ...cs[s.bar]!, o: (s.level as number) - 0.1 };
    const u = longs(run([...cs.slice(0, s.bar), under]))[0] as VwapIndSignal;
    const entryCandleClose = [...cs.slice(0, s.bar), { ...under, c: u.sl - 0.01, l: u.sl - 0.02 }];
    expect(longs(run(entryCandleClose, {}, cs[s.bar]!.t + 5_000))[0]).toMatchObject({ outcome: 'active' });
  });

  it('armed: the level of the candle after the last closed one, for the bots; none once taken or the side off', () => {
    const cs = vee();
    const s = longs(run(cs))[0] as VwapIndSignal;
    const r = run(cs.slice(0, s.bar));
    expect(r.armed).toHaveLength(1);
    expect(r.armed[0]).toMatchObject({ side: 'long', time: cs[s.bar]!.t, extreme: s.extreme, extremeTime: cs[s.extremeBar]!.t });
    expect(r.armed[0]!.level).toBeCloseTo(s.level as number, 10);
    // With the candle forming: the same.
    expect(run(cs.slice(0, s.bar + 1), {}, cs[s.bar]!.t + 1_000).armed.map((a) => a.level)).toEqual(r.armed.map((a) => a.level));
    expect(run(cs.slice(0, s.bar + 1)).armed.filter((a) => a.side === 'long')).toEqual([]);
    expect(run(cs.slice(0, s.bar), { showLong: false }).armed).toEqual([]);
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
    expect(DEFAULT_VWAP_IND_PARAMS).toMatchObject({ emaLength: 9, flatFilter: true, flatBars: 3, flatPct: 0.01, vwapSlopeFilter: true, vwapSlopeBars: 3, vwapSlopePct: 0.01, stallExit: true, stallMin: 10, vwapExit: false, showEma: true, showZones: true, showZoneText: false, showMove: false });
    expect(vwapIndParamsSchema.safeParse({ vwapSlopeBars: 0 }).success).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ emaLength: 1 }).success).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ stallMin: 0 }).success).toBe(false);
    expect(vwapIndParamsSchema.safeParse({ showLong: false, showShort: false }).success).toBe(true);
  });
});
