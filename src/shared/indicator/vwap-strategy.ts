import type { Candle } from './slingshot.ts';
import { vwapBands, type VwapZone } from './vwap.ts';

/**
 * FD-VWAPSIG (2 Dec 2026, the user: „când prețul trece de linia mediană și urcă în sus… prețul crește până la limita
 * de sus a vwap-ului sau chiar depășește linia de sus”): the user's rule, exactly, on the chart's VWAP (Session anchor,
 * hlc3, bands at ±1σ, `vwap.ts`). Research §19 has its backtest (on 1 minute: a mean of zero before costs).
 *
 * - A LONG on a closed candle i: C[i] > VWAP[i] and C[i−1] ≤ VWAP[i−1], both in the same session (the first candle of a
 *   session never signals). A SHORT the other way.
 * - Its take profit: the band its way (the upper for a LONG) of the last closed candle (it moves with every candle).
 * - Its state on the candles after it, in this order: a new session → `eod`; the candle reached the band of the candle
 *   before (its high, for a LONG; the touch is inside the candle, before its close) → `tp`; it closed back on the other
 *   side of VWAP → `vwap` (the opposite signal itself); past the last closed candle, the session over → `eod`.
 */
export type VwapSide = 'long' | 'short';
export type VwapOutcome = 'active' | 'tp' | 'vwap' | 'eod';
/** A signal's state as the cards and the day's summary say it. */
export const VWAP_OUTCOME_RO: Record<VwapOutcome, string> = { active: 'activ', tp: 'TP atins', vwap: 'ieșit la VWAP', eod: 'închis la sfârșitul sesiunii' };

export interface VwapSignal {
  side: VwapSide;
  /** The candle it closed on. */
  bar: number;
  time: number;
  /** That candle's close. */
  entry: number;
  outcome: VwapOutcome;
  /** The candle it ended on (absent while active, or ended by the session's end with no candle after it). */
  closedBar?: number;
  closedTime?: number;
}

export interface VwapLast {
  bar: number;
  time: number;
  close: number;
  vwap: number;
  upper: number;
  lower: number;
  /** (C − VWAP) / σ; null while σ is 0 (the session's first candle). */
  sigma: number | null;
  above: boolean;
}

export interface VwapStrategyResult {
  vwap: number[];
  upper: number[];
  lower: number[];
  periodStart: boolean[];
  /** The signals on the closed candles, oldest first. */
  signals: VwapSignal[];
  /** The last closed candle with a VWAP; null without one. */
  last: VwapLast | null;
  /** The last closed candle's session has no volume: no VWAP (an index). */
  noVolume: boolean;
}

export interface VwapStrategyInput {
  candles: readonly Candle[];
  /** The last closed candle (the forming one after it is not looked at). */
  closed: number;
  zone: VwapZone;
  /** The session of candle i is over at the time of the call (no candle of the next one yet): its signal ends `eod`. */
  sessionOver?: (i: number) => boolean;
  /** FD-VWAPIND: the bands at ± this many σ ([DE] VWAP's Bands Multiplier; 1 by default). */
  mult?: number;
  /**
   * FD-VWAPPRE: a candle at `t` may signal (a share's: in its regular session only, as the chart's [DE] VWAP; VWAP itself
   * starts with the pre-market). Every candle when absent.
   */
  regular?: (t: number) => boolean;
}

const finite = (x: number | undefined): x is number => x !== undefined && Number.isFinite(x);

export function runVwapStrategy(x: VwapStrategyInput): VwapStrategyResult {
  const { candles, zone } = x;
  const closed = Math.min(x.closed, candles.length - 1);
  const s = vwapBands(candles.slice(0, closed + 1), 'Session', zone, x.mult ?? 1);
  const signals: VwapSignal[] = [];
  let open: VwapSignal | null = null;
  for (let i = 1; i <= closed; i++) {
    const c = candles[i] as Candle;
    if (open) {
      const sd = open.side === 'long' ? 1 : -1;
      if (s.periodStart[i]) end(open, 'eod', i - 1);
      else if (sd > 0 ? c.h >= (s.upper[i - 1] as number) : c.l <= (s.lower[i - 1] as number)) end(open, 'tp', i);
      else if (sd * (c.c - (s.vwap[i] as number)) < 0) end(open, 'vwap', i);
      if (open.outcome !== 'active') open = null;
    }
    if (s.periodStart[i] || (x.regular && !x.regular(c.t))) continue;
    const w = s.vwap[i];
    const pw = s.vwap[i - 1];
    if (!finite(w) || !finite(pw)) continue;
    const pc = (candles[i - 1] as Candle).c;
    const side: VwapSide | null = c.c > w && pc <= pw ? 'long' : c.c < w && pc >= pw ? 'short' : null;
    if (!side) continue;
    open = { side, bar: i, time: c.t, entry: c.c, outcome: 'active' };
    signals.push(open);
  }
  if (open && x.sessionOver?.(open.bar)) open.outcome = 'eod';

  function end(sig: VwapSignal, outcome: VwapOutcome, at: number): void {
    sig.outcome = outcome;
    sig.closedBar = at;
    sig.closedTime = (candles[at] as Candle).t;
  }

  let last: VwapLast | null = null;
  const lw = s.vwap[closed];
  if (closed >= 0 && finite(lw)) {
    const c = candles[closed] as Candle;
    const up = s.upper[closed] as number;
    const sd = (up - lw) / (x.mult ?? 1);
    last = { bar: closed, time: c.t, close: c.c, vwap: lw, upper: up, lower: s.lower[closed] as number, sigma: sd > 0 ? (c.c - lw) / sd : null, above: c.c > lw };
  }
  return { vwap: s.vwap, upper: s.upper, lower: s.lower, periodStart: s.periodStart, signals, last, noVolume: closed >= 0 && !finite(lw) };
}

/** The first candle of candle i's session. */
export function sessionStart(r: Pick<VwapStrategyResult, 'periodStart'>, i: number): number {
  let q = i;
  while (q > 0 && !r.periodStart[q]) q--;
  return q;
}

/**
 * FD-VWAPBOT „Doar în direcția zilei”: yesterday's close for candle i, the close of the last candle before its session's
 * first that is in a regular session (`regular`; a coin: every candle, 23:59 UTC). FIX-DAYCLOSE: a share's candles carry
 * the pre-market and the after-hours, so its yesterday is the previous session's last regular candle, not the pre-market's
 * last one. Null without one.
 */
export function dayClose(r: Pick<VwapStrategyResult, 'periodStart'>, candles: readonly Candle[], i: number, regular: (t: number) => boolean = () => true): number | null {
  for (let k = sessionStart(r, i) - 1; k >= 0; k--) {
    const c = candles[k] as Candle;
    if (regular(c.t)) return c.c ?? null;
  }
  return null;
}

/** FD-VWAPBOT, the score's „Panta VWAP”: VWAP now against `n` candles before, in the same session (else 0). */
export function vwapSlope(r: Pick<VwapStrategyResult, 'periodStart' | 'vwap'>, i: number, n = 10): 'up' | 'down' | 'none' {
  const k = i - n;
  if (k < 0) return 'none';
  for (let q = k + 1; q <= i; q++) if (r.periodStart[q]) return 'none';
  const a = r.vwap[i];
  const b = r.vwap[k];
  if (!finite(a) || !finite(b) || a === b) return 'none';
  return a > b ? 'up' : 'down';
}

/** The band of a side (the upper for a LONG) on candle i. */
export const bandOf = (r: Pick<VwapStrategyResult, 'upper' | 'lower'>, side: VwapSide, i: number): number => (side === 'long' ? r.upper[i] : r.lower[i]) as number;

/** FIX-LATEENTRY's tolerance, as Slingshot's: at most this part of the way from the signal's close to the band worse. */
export const VWAP_LATE_TOLERANCE = 0.1;

/**
 * FD-VWAPBOT, a late entry: the signals of candles before the closed one still active, the latest of each side, while
 * the price is between VWAP and the band and at most `VWAP_LATE_TOLERANCE` of the way to the band worse than its close.
 */
export function lateVwapSignals(r: VwapStrategyResult, closed: number, price: number): VwapSignal[] {
  if (!(price > 0)) return [];
  const out: VwapSignal[] = [];
  const sides = new Set<VwapSide>();
  for (let i = r.signals.length - 1; i >= 0; i--) {
    const s = r.signals[i] as VwapSignal;
    if (s.bar >= closed || sides.has(s.side)) continue;
    sides.add(s.side);
    if (s.outcome !== 'active') continue;
    const band = bandOf(r, s.side, closed);
    const w = r.vwap[closed];
    if (!finite(band) || !finite(w)) continue;
    const dir = s.side === 'long' ? 1 : -1;
    const way = dir * (band - s.entry);
    const worse = dir * (price - s.entry);
    if (!(way > 0) || worse > VWAP_LATE_TOLERANCE * way * (1 + 1e-9)) continue;
    if (!(dir * (price - w) > 0 && dir * (band - price) > 0)) continue;
    out.push(s);
  }
  return out;
}

/**
 * FD-VWAPBOT „Ieșire după bandă”: the last two closed candles both the other way (a LONG: red, a close below its open; a
 * SHORT: green), after `from` (the time the price reached the band). A candle with no body breaks the run.
 */
export function twoOpposite(candles: readonly Candle[], closed: number, side: VwapSide, from: number): boolean {
  const a = candles[closed - 1];
  const b = candles[closed];
  if (!a || !b || a.t < from) return false;
  const dir = side === 'long' ? 1 : -1;
  return dir * (a.c - a.o) < 0 && dir * (b.c - b.o) < 0;
}
