// FD-VWAPEMA: the VWAP bot's pure parts: the signals it may enter at a closed candle, the entry at the cross on the candle
// in progress, the levels of a trade.
import { describe, expect, it } from 'vitest';
import type { VwapArmed, VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import { inVwapSession, shareSessionDay, shareWeekday, vwapCandidates, vwapCrossCandidates, vwapLevelsFor, vwapSessionEnd, vwapSessionKey } from './vwap.ts';

const MIN = 60_000;
const sig = (s: Partial<VwapIndSignal>): VwapIndSignal => ({ side: 'long', bar: 5, time: 5 * MIN, entry: 100, sl: 98, tp: 106, extreme: 94, extremeBar: 1, level: 100, outcome: 'active', provisional: false, ...s });
const both = { direction: 'both' as const };

describe('the VWAP bot: the signals of a closed candle', () => {
  it('a cross at the close of the closed candle is entered as it is; one at its level (a look missed) and older ones are late', () => {
    const atClose = vwapCandidates({ signals: [sig({ level: null })] }, 5, both, 100.2, undefined, true, MIN);
    expect(atClose).toEqual([{ side: 'long', sl: 98, tp: 106, time: 5 * MIN, entry: 100, extreme: 94, at: 6 * MIN }]);
    const atLevel = vwapCandidates({ signals: [sig({})] }, 5, both, 100.2, undefined, true, MIN);
    expect(atLevel[0]).toMatchObject({ at: 5 * MIN, late: { at: 100, confirmTime: 5 * MIN } });
    // A look without a new candle: late.
    expect(vwapCandidates({ signals: [sig({ level: null })] }, 5, both, 100.2, undefined, false, MIN)[0]?.late).toBeDefined();
  });

  it('only an active one, not taken, in the bot’s direction, while the price is within 10% of the way to the take profit', () => {
    const s = sig({});
    expect(vwapCandidates({ signals: [sig({ outcome: 'tp' })] }, 5, both, 100, undefined, true, MIN)).toEqual([]);
    expect(vwapCandidates({ signals: [s] }, 5, both, 100, { long: 5 * MIN }, true, MIN)).toEqual([]);
    expect(vwapCandidates({ signals: [s] }, 5, { direction: 'short' }, 100, undefined, true, MIN)).toEqual([]);
    expect(vwapCandidates({ signals: [s] }, 5, both, 100.6, undefined, true, MIN)).toHaveLength(1);
    expect(vwapCandidates({ signals: [s] }, 5, both, 100.61, undefined, true, MIN)).toEqual([]);
    // At or past the stop: not entered.
    expect(vwapCandidates({ signals: [s] }, 5, both, 98, undefined, true, MIN)).toEqual([]);
    // A SHORT, the mirror.
    const short = sig({ side: 'short', entry: 100, sl: 102, tp: 94, extreme: 106 });
    expect(vwapCandidates({ signals: [short] }, 5, both, 99.4, undefined, true, MIN)).toHaveLength(1);
    expect(vwapCandidates({ signals: [short] }, 5, both, 99.39, undefined, true, MIN)).toEqual([]);
  });
});

describe('the VWAP bot: the entry at the cross', () => {
  const armed: VwapArmed[] = [
    { side: 'long', time: 10 * MIN, level: 100, extreme: 94, extremeTime: MIN },
    { side: 'short', time: 10 * MIN, level: 99, extreme: 105, extremeTime: 2 * MIN },
  ];
  it('in its candle, the price at or past the level: the level the entry, a unit to the take profit, a third to the stop', () => {
    const at = (price: number, now = 10 * MIN + 5_000, open = 99.5) => vwapCrossCandidates(armed, both, price, now, MIN, undefined, open);
    expect(at(99.5).candidates).toEqual([]);
    expect(at(100).candidates).toEqual([{ side: 'long', sl: 98, tp: 106, time: 10 * MIN, entry: 100, extreme: 94, at: 10 * MIN, cross: true }]);
    expect(at(98.9, undefined, 99.5).candidates.map((c) => [c.side, c.entry, c.sl, c.tp])).toEqual([['short', 99, 101, 93]]);
    // Opened past the level (the cross in the gap): the entry is the open, the levels from it, as the chart's.
    expect(at(100.2, undefined, 100.3).candidates).toEqual([{ side: 'long', sl: 98.2, tp: 106.6, time: 10 * MIN, entry: 100.3, extreme: 94, at: 10 * MIN, cross: true }]);
    // Before or after its candle: nothing.
    expect(at(100, 10 * MIN - 1).candidates).toEqual([]);
    expect(at(100, 11 * MIN).candidates).toEqual([]);
    // Taken, or not the bot's direction.
    expect(vwapCrossCandidates(armed, both, 100, 10 * MIN, MIN, { long: 10 * MIN }, 99.5).candidates).toEqual([]);
    expect(vwapCrossCandidates(armed, { direction: 'short' }, 100, 10 * MIN, MIN, undefined, 99.5).candidates).toEqual([]);
  });

  it('past the tolerance (10% of the way to the take profit): far, not a candidate', () => {
    const r = vwapCrossCandidates(armed, both, 100.61, 10 * MIN, MIN, undefined, 99.5);
    expect(r.candidates).toEqual([]);
    expect(r.far.map((c) => c.side)).toEqual(['long']);
  });
});

describe('the VWAP bot: the levels', () => {
  it('the measured move: the signal’s; the percents: from the price; past one of them: refused', () => {
    expect(vwapLevelsFor({ levels: 'move', slPct: 1, tpPct: 2 }, { side: 'long', sl: 98, tp: 106 }, 100.3)).toEqual({ sl: 98, tp: 106 });
    const pct = vwapLevelsFor({ levels: 'percent', slPct: 1, tpPct: 2 }, { side: 'short', sl: 102, tp: 94 }, 100);
    expect(pct).toEqual({ sl: 101, tp: 98 });
    expect(vwapLevelsFor({ levels: 'move', slPct: 1, tpPct: 2 }, { side: 'long', sl: 98, tp: 106 }, 97.9)).toEqual({ error: 'Prețul a trecut deja de stop loss.' });
    expect(vwapLevelsFor({ levels: 'move', slPct: 1, tpPct: 2 }, { side: 'long', sl: 98, tp: 106 }, 106)).toEqual({ error: 'Prețul a atins deja take profit-ul.' });
  });
});

describe('FD-VWAP235: a share’s 23/5 session', () => {
  /** New York (EST, UTC−5 in December) → UTC ms. */
  const ny = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h + 5, m);
  it('its day from 20:00 New York the evening before: Sunday 21:00 is Monday’s, Friday 20:00 on Saturday’s', () => {
    expect(shareSessionDay(ny(6, 21))).toBe('2026-12-07');
    expect(shareSessionDay(ny(7, 19, 59))).toBe('2026-12-07');
    expect(shareSessionDay(ny(7, 20))).toBe('2026-12-08');
    expect(vwapSessionKey('stock', ny(7, 21, 30))).toBe('2026-12-08');
    expect(vwapSessionKey('spot', ny(7, 21, 30))).toBe('2026-12-08');
    expect(vwapSessionKey('spot', ny(7, 18))).toBe('2026-12-07');
    expect([ny(6, 19, 59), ny(6, 21), ny(11, 19, 59), ny(11, 20), ny(12, 12)].map(shareWeekday)).toEqual([false, true, true, false, false]);
  });

  it('on from Sunday 21:00 to Friday 20:00, but in the nightly pause and after an early close', () => {
    const on = (t: number, close: number | null = null) => inVwapSession(t, close);
    expect([ny(6, 20, 30), ny(6, 21), ny(7, 3), ny(7, 9), ny(7, 17), ny(7, 19, 59), ny(7, 20), ny(7, 20, 59), ny(7, 21)].map((t) => on(t))).toEqual([false, true, true, true, true, true, false, false, true]);
    expect(on(ny(11, 20, 30))).toBe(false);
    // Christmas Eve (Thursday): 13:00 by the NYSE's rules, or the market's state's close; the next night is Christmas's.
    expect([ny(24, 12, 59), ny(24, 13), ny(24, 19)].map((t) => on(t))).toEqual([true, false, false]);
    expect(on(ny(8, 13, 30), 13 * 60)).toBe(false);
    expect(on(ny(8, 13, 30), 16 * 60)).toBe(true);
  });

  it('its end: 20:00 New York (19:59 the bots’ exit), 13:00 on an early close; a coin’s at 00:00 UTC', () => {
    expect(vwapSessionEnd('stock', ny(7, 10))).toBe(ny(7, 20));
    expect(vwapSessionEnd('stock', ny(6, 22))).toBe(ny(7, 20));
    expect(vwapSessionEnd('stock', ny(24, 10))).toBe(ny(24, 13));
    expect(vwapSessionEnd('stock', ny(8, 10), 13 * 60)).toBe(ny(8, 13));
    expect(vwapSessionEnd('stock', ny(8, 10), 16 * 60)).toBe(ny(8, 20));
    expect(vwapSessionEnd('futures', ny(7, 21))).toBe(Date.UTC(2026, 11, 9));
  });
});
