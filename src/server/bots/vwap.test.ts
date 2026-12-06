// FD-VWAPEMA: the VWAP bot's pure parts: the signals it may enter at a closed candle (FD-VWAPHUG: at the close the EMA
// touched VWAP on), the levels of a trade, FD-VWAPONE a position's exits at a close, FD-VWAPNEAR a skip's journal words.
import { describe, expect, it } from 'vitest';
import type { VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import { inVwapSession, shareSessionDay, shareWeekday, vwapCandidates, vwapLevelsFor, vwapSessionEnd, vwapSessionKey } from './vwap.ts';
import { vwapCloseExit, vwapSkipWords, type VwapBar } from './engine.ts';
import { price } from './format.ts';
import type { BotPosition } from './state.ts';
import { DEFAULT_VWAP_IND_PARAMS } from '../../shared/indicator/vwap-params.ts';
import type { VwapIndResult } from '../../shared/indicator/vwap-indicator.ts';

const MIN = 60_000;
const sig = (s: Partial<VwapIndSignal>): VwapIndSignal => ({ side: 'long', bar: 5, time: 5 * MIN, entry: 100, sl: 98, tp: 106, extreme: 94, extremeBar: 1, outcome: 'active', provisional: false, ...s });
const both = { direction: 'both' as const };

describe('the VWAP bot: the signals of a closed candle', () => {
  it('the signal of the closed candle is entered as it is at that look; later (a look missed, an older candle’s) it is late', () => {
    const atClose = vwapCandidates({ signals: [sig({})] }, 5, both, 100.2, undefined, true);
    expect(atClose).toEqual([{ side: 'long', sl: 98, tp: 106, time: 5 * MIN, entry: 100, extreme: 94 }]);
    // A look without a new candle, or a candle later: late.
    expect(vwapCandidates({ signals: [sig({})] }, 5, both, 100.2, undefined, false)[0]).toMatchObject({ late: { at: 100, confirmTime: 5 * MIN } });
    expect(vwapCandidates({ signals: [sig({})] }, 6, both, 100.2, undefined, true)[0]).toMatchObject({ late: { at: 100, confirmTime: 5 * MIN } });
    // A signal forming (the candle not closed): none.
    expect(vwapCandidates({ signals: [sig({ provisional: true })] }, 5, both, 100.2, undefined, true)).toEqual([]);
  });

  it('only an active one, not taken, in the bot’s direction, while the price is within 10% of the way to the take profit', () => {
    const s = sig({});
    expect(vwapCandidates({ signals: [sig({ outcome: 'tp' })] }, 5, both, 100, undefined, true)).toEqual([]);
    expect(vwapCandidates({ signals: [s] }, 5, both, 100, { long: 5 * MIN }, true)).toEqual([]);
    expect(vwapCandidates({ signals: [s] }, 5, { direction: 'short' }, 100, undefined, true)).toEqual([]);
    expect(vwapCandidates({ signals: [s] }, 5, both, 100.6, undefined, true)).toHaveLength(1);
    expect(vwapCandidates({ signals: [s] }, 5, both, 100.61, undefined, true)).toEqual([]);
    // At or past the stop: not entered.
    expect(vwapCandidates({ signals: [s] }, 5, both, 98, undefined, true)).toEqual([]);
    // A SHORT, the mirror.
    const short = sig({ side: 'short', entry: 100, sl: 102, tp: 94, extreme: 106 });
    expect(vwapCandidates({ signals: [short] }, 5, both, 99.4, undefined, true)).toHaveLength(1);
    expect(vwapCandidates({ signals: [short] }, 5, both, 99.39, undefined, true)).toEqual([]);
  });
});

describe('FD-VWAPONE: a VWAP position’s exits at a close, as the chart’s', () => {
  // Five candles at 100; VWAP 100; the EMA 0.02 % over it, then 0.005 % (back at it: candle 2), then over again.
  const candles = [0, 1, 2, 3, 4].map((i) => ({ t: i * MIN, o: 100, h: 100, l: 100, c: 100, v: 1 }));
  const bar = (closed: number, x: { ema?: number[]; signals?: VwapIndSignal[]; rules?: Partial<VwapBar['rules']> } = {}): VwapBar => ({
    v: { ema: x.ema ?? [100.02, 100.02, 100.005, 100.03, 100.03], vwap: [100, 100, 100, 100, 100], signals: x.signals ?? [] } as unknown as VwapIndResult,
    rules: { ...DEFAULT_VWAP_IND_PARAMS, showLong: true, showShort: true, ...x.rules },
    closed,
    closedTime: closed * MIN,
    close: 100,
    high: 100,
    low: 100,
    candles,
  });
  const pos = (x: Partial<BotPosition> = {}) => ({ symbol: 'BTC/USDT', side: 'long', signalTime: 0, ...x }) as BotPosition;

  it('the EMA back at VWAP on a candle after the signal’s: out, also when that look was missed; off: not', () => {
    expect(vwapCloseExit(pos(), bar(1))).toBeNull();
    expect(vwapCloseExit(pos(), bar(2))).toEqual({ reason: 'vwap', why: 'EMA 9 a atins VWAP înapoi la închiderea lumânării (100).' });
    expect(vwapCloseExit(pos(), bar(4))).toMatchObject({ reason: 'vwap' });
    expect(vwapCloseExit(pos(), bar(4, { rules: { emaExit: false } }))).toBeNull();
    // Its own signal's candle is not after it; a position without its signal's time: the closed candle only.
    expect(vwapCloseExit(pos({ signalTime: 2 * MIN }), bar(4))).toBeNull();
    expect(vwapCloseExit(pos({ signalTime: undefined }), bar(4))).toBeNull();
    expect(vwapCloseExit(pos({ signalTime: undefined }), bar(2))).toMatchObject({ reason: 'vwap' });
    // A SHORT: the mirror (the EMA from under VWAP up to it).
    const under = [99.98, 99.98, 99.995, 99.97, 99.97];
    expect(vwapCloseExit(pos({ side: 'short' }), bar(2, { ema: under }))).toMatchObject({ reason: 'vwap' });
    expect(vwapCloseExit(pos({ side: 'short' }), bar(2, { ema: [99.98, 99.98, 99.98, 99.98, 99.98] }))).toBeNull();
    // Its EMA over VWAP by more than the touch: across it, out.
    expect(vwapCloseExit(pos({ side: 'short' }), bar(2))).toMatchObject({ reason: 'vwap' });
  });

  it('a signal the other way after the position’s (not one forming, not one before): out, the trend turned', () => {
    const flat = { ema: [100.02, 100.02, 100.02, 100.02, 100.02] };
    const short = sig({ side: 'short', bar: 3, time: 3 * MIN, entry: 99.5, sl: 101, tp: 96, extreme: 101 });
    expect(vwapCloseExit(pos(), bar(4, { ...flat, signals: [short] }))).toEqual({ reason: 'opposite', why: `Semnal SHORT la ${price(99.5)}: trendul s-a întors.` });
    expect(vwapCloseExit(pos(), bar(4, { ...flat, signals: [{ ...short, provisional: true }] }))).toBeNull();
    expect(vwapCloseExit(pos({ signalTime: 3 * MIN }), bar(4, { ...flat, signals: [short] }))).toBeNull();
    expect(vwapCloseExit(pos(), bar(4, { ...flat, signals: [sig({ bar: 3, time: 3 * MIN })] }))).toBeNull();
  });
});

describe('FD-VWAPNEAR: a cross skipped after the EMA stayed near VWAP, in the journal', () => {
  it('says the distance and the candles (Romanian plural; one candle: the last)', () => {
    const rules = { ...DEFAULT_VWAP_IND_PARAMS };
    const k = { side: 'long' as const, bar: 5, time: 5 * MIN, reason: 'near' as const };
    expect(vwapSkipWords(k, rules)).toBe('EMA 9 a stat la cel mult 0,15% de VWAP în ultimele 30 de lumânări: fără intrare');
    expect(vwapSkipWords(k, { ...rules, nearBars: 12, nearPct: 0.0005 })).toBe('EMA 9 a stat la cel mult 0,0005% de VWAP în ultimele 12 lumânări: fără intrare');
    expect(vwapSkipWords({ ...k, side: 'short' }, { ...rules, nearBars: 1 })).toBe('EMA 9 a stat la cel mult 0,15% de VWAP pe ultima lumânare: fără intrare');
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
