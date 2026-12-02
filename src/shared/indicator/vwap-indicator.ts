import type { Candle } from './slingshot.ts';
import { clockOf, vwapBands, type VwapZone } from './vwap.ts';
import { VWAP_OUTCOME_RO, type VwapLast } from './vwap-strategy.ts';
import type { VwapIndParams } from './vwap-params.ts';
import { EARLY_CLOSE_MIN, earlyCloseDay } from '../nyse.ts';

/**
 * FD-VWAPIND (2 Dec 2026): "[DE] VWAP" on the chart, the VWAP strategy's rules (FD-VWAPSIG) with the bot's exits
 * (FD-VWAPBOT), as a trade taken on every signal would go:
 *
 * - The session's VWAP and its bands (hlc3, ± `bandMult` σ): shares from the pre-market, 04:00 New York (FD-VWAPPRE,
 *   `SHARE_VWAP_ZONE`), coins from 00:00 UTC.
 * - A LONG on a closed candle i: C[i] > VWAP[i] and C[i−1] ≤ VWAP[i−1], in the same session (its first candle never
 *   signals); a share's only in the regular session (09:30 to its close, 13:00 on an early close). A SHORT the other way.
 *   „Doar în direcția zilei”: a LONG only with C[i] above yesterday's close (a share's: the last regular candle before the
 *   session), a SHORT only below it. A side switched off gives no signals of its own (the other side's still end).
 * - Its levels: with „VWAP Bands” the stop loss at the opposite band of the signal's candle and the take profit at the
 *   band its way of the last closed candle (it moves with every candle); with „Percent” both at the user's percents from
 *   the signal's close. „Ieșire după bandă”: no take profit; after the price reached the band, out at two candles the
 *   other way in a row (the candle that reached it counts as the first).
 * - Its end, on each candle after it, in this order: the session ended (a new session, or a share's after-hours) → `eod`
 *   on the session's last candle; the stop loss touched inside the candle → `sl` (a candle that touched both levels: the
 *   stop loss, as the order of the touches is unknown); the take profit touched → `tp`; two candles the other way after
 *   the band → `reversal`; the candle closed back across VWAP → `vwap`. Past the last candle, the session over → `eod`.
 * - The candle not yet closed: its touches end a signal (they happened), a close does not; a cross on it is a signal
 *   forming (`provisional`), which may still go.
 */
export type VwapIndSide = 'long' | 'short';
export type VwapIndOutcome = 'active' | 'tp' | 'sl' | 'vwap' | 'reversal' | 'eod';
/** A signal's state as the cards (Azi) and the day's summary say it. */
export const VWAP_IND_OUTCOME_RO: Record<VwapIndOutcome, string> = { ...VWAP_OUTCOME_RO, sl: 'stop loss atins', reversal: 'ieșit după bandă' };

export interface VwapIndSignal {
  side: VwapIndSide;
  bar: number;
  time: number;
  /** The signal candle's close (forming: its price now). */
  entry: number;
  sl: number;
  /** The take profit now (the band its way of the last closed candle, or the percent's); null with „Ieșire după bandă”. */
  tp: number | null;
  outcome: VwapIndOutcome;
  closedBar?: number;
  closedTime?: number;
  /** „Ieșire după bandă”: the candle that reached the band. */
  bandBar?: number;
  /** On the candle not yet closed: a signal still forming. */
  provisional: boolean;
}

/** A label on a candle: a signal's (its state) or its end's. */
export interface VwapIndMarker {
  bar: number;
  side: VwapIndSide;
  kind: 'signal' | 'tp' | 'sl' | 'exit';
  state: 'Forming' | '' | 'Failed' | 'Tp' | 'Sl' | 'Exit';
}

export interface VwapIndResult {
  vwap: number[];
  upper: number[];
  lower: number[];
  periodStart: boolean[];
  /** The candles VWAP and its bands are drawn on: all but each day's first (the line breaks between days, FD-VWAPPRE). */
  drawn: boolean[];
  /** The signals of the closed candles, oldest first. */
  signals: VwapIndSignal[];
  /** A signal forming on the candle not yet closed. */
  forming: VwapIndSignal | null;
  markers: VwapIndMarker[];
  /** The last closed candle. */
  closed: number;
  last: VwapLast | null;
  /** The last closed candle's session has no volume: no VWAP (an index). */
  noVolume: boolean;
}

export interface VwapIndInput {
  candles: readonly Candle[];
  zone: VwapZone;
  params: Pick<VwapIndParams, 'showLong' | 'showShort' | 'dayTrend' | 'bandMult' | 'levels' | 'slPct' | 'tpPct' | 'afterBand'>;
  /** A candle's length (ms): the last one is still forming while now is before its time plus this. */
  tfMs: number;
  nowMs: number;
}

const finite = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * A candle at `t` is in the regular session: a share's from the open (09:30 New York) to its close (16:00, 13:00 on an
 * early close); a coin's always. Shared by the chart and the VWAP bots (FIX-DAYCLOSE).
 */
export function regularSessionOf(zone: VwapZone): (t: number) => boolean {
  if (zone.sessionEndMin >= 24 * 60) return () => true;
  return (t) => {
    const c = clockOf(t, zone.timezone);
    return c.min >= zone.sessionStartMin && c.min < (earlyCloseDay(c.day) ? EARLY_CLOSE_MIN : zone.sessionEndMin);
  };
}

export function runVwapIndicator(x: VwapIndInput): VwapIndResult {
  const { candles, zone, params: p } = x;
  const n = candles.length;
  const s = vwapBands(candles, 'Session', zone, p.bandMult);
  const lastIdx = n - 1;
  const hasForming = n > 0 && x.nowMs < (candles[lastIdx] as Candle).t + x.tfMs;
  const closed = hasForming ? lastIdx - 1 : lastIdx;
  // A share's session has an end (16:00, 13:00 on an early close); a coin's runs around the clock.
  const bounded = zone.sessionEndMin < 24 * 60;
  const closeMin = (day: string) => (earlyCloseDay(day) ? EARLY_CLOSE_MIN : zone.sessionEndMin);
  const regular = regularSessionOf(zone);
  const reg = candles.map((c) => regular(c.t));

  // Yesterday's close for each candle: the last regular candle before its session.
  const prevClose: (number | null)[] = [];
  let lastReg: number | null = null;
  let before: number | null = null;
  for (let i = 0; i < n; i++) {
    if (s.periodStart[i]) before = lastReg;
    prevClose.push(before);
    if (reg[i]) lastReg = (candles[i] as Candle).c;
  }

  const sideAt = (i: number, close: number): VwapIndSide | null => {
    if (i < 1 || s.periodStart[i] || !reg[i]) return null;
    const w = s.vwap[i];
    const pw = s.vwap[i - 1];
    if (!finite(w) || !finite(pw)) return null;
    const pc = (candles[i - 1] as Candle).c;
    const side: VwapIndSide | null = close > w && pc <= pw ? 'long' : close < w && pc >= pw ? 'short' : null;
    if (!side || (side === 'long' ? !p.showLong : !p.showShort)) return null;
    if (p.dayTrend) {
      const y = prevClose[i];
      if (!finite(y) || !((side === 'long' ? 1 : -1) * (close - y) > 0)) return null;
    }
    return side;
  };

  const open = (side: VwapIndSide, i: number, entry: number, provisional: boolean): VwapIndSignal => {
    const dir = side === 'long' ? 1 : -1;
    const bands = p.levels === 'VWAP Bands';
    const sl = bands ? ((side === 'long' ? s.lower[i] : s.upper[i]) as number) : entry * (1 - (dir * p.slPct) / 100);
    const tp = p.afterBand ? null : bands ? ((side === 'long' ? s.upper[i] : s.lower[i]) as number) : entry * (1 + (dir * p.tpPct) / 100);
    return { side, bar: i, time: (candles[i] as Candle).t, entry, sl, tp, outcome: 'active', provisional };
  };

  const end = (sig: VwapIndSignal, outcome: VwapIndOutcome, at: number) => {
    sig.outcome = outcome;
    sig.closedBar = at;
    sig.closedTime = (candles[at] as Candle).t;
  };

  /** Candle j after the signal: its end, if any (`isClosed`: its close counts too). */
  const step = (sig: VwapIndSignal, j: number, isClosed: boolean): void => {
    const c = candles[j] as Candle;
    const long = sig.side === 'long';
    const dir = long ? 1 : -1;
    if (s.periodStart[j] || !reg[j]) return end(sig, 'eod', j - 1);
    if (long ? c.l <= sig.sl : c.h >= sig.sl) return end(sig, 'sl', j);
    const band = long ? s.upper[j - 1] : s.lower[j - 1];
    const touched = finite(band) && (long ? c.h >= band : c.l <= band);
    if (p.afterBand) {
      if (sig.bandBar === undefined && touched) sig.bandBar = j;
      if (isClosed && sig.bandBar !== undefined && j - 1 >= sig.bandBar && against(j - 1, dir) && against(j, dir)) return end(sig, 'reversal', j);
    } else if (p.levels === 'VWAP Bands') {
      if (touched) {
        sig.tp = band as number;
        return end(sig, 'tp', j);
      }
    } else if (sig.tp !== null && (long ? c.h >= sig.tp : c.l <= sig.tp)) return end(sig, 'tp', j);
    if (!isClosed) return;
    const w = s.vwap[j];
    if (finite(w) && dir * (c.c - w) < 0) return end(sig, 'vwap', j);
    // The take profit follows the band: this closed candle's, for the next one.
    if (p.levels === 'VWAP Bands' && !p.afterBand) {
      const b = long ? s.upper[j] : s.lower[j];
      if (finite(b)) sig.tp = b;
    }
  };
  /** Candle k went the other way (a LONG: a close below its open); a candle with no body breaks the run. */
  const against = (k: number, dir: number): boolean => {
    const c = candles[k] as Candle;
    return dir * (c.c - c.o) < 0;
  };

  const signals: VwapIndSignal[] = [];
  let cur: VwapIndSignal | null = null;
  for (let i = 1; i <= closed; i++) {
    if (cur) {
      step(cur, i, true);
      if (cur.outcome !== 'active') cur = null;
    }
    const side = sideAt(i, (candles[i] as Candle).c);
    if (!side) continue;
    cur = open(side, i, (candles[i] as Candle).c, false);
    signals.push(cur);
  }
  let forming: VwapIndSignal | null = null;
  if (hasForming && lastIdx >= 1) {
    if (cur) {
      step(cur, lastIdx, false);
      if (cur.outcome !== 'active') cur = null;
    }
    const price = (candles[lastIdx] as Candle).c;
    const side = sideAt(lastIdx, price);
    if (side) forming = open(side, lastIdx, price, true);
  } else if (cur && closed >= 0 && sessionOver((candles[closed] as Candle).t)) end(cur, 'eod', closed);

  /** The session of a candle at `t` is over now. */
  function sessionOver(t: number): boolean {
    const a = clockOf(t, zone.timezone);
    const b = clockOf(x.nowMs, zone.timezone);
    if (b.day !== a.day) return b.day > a.day;
    return bounded && b.min >= closeMin(a.day);
  }

  const markers: VwapIndMarker[] = [];
  for (const sig of forming ? [...signals, forming] : signals) {
    markers.push({ bar: sig.bar, side: sig.side, kind: 'signal', state: sig.provisional ? 'Forming' : sig.outcome === 'sl' ? 'Failed' : '' });
    if (sig.closedBar === undefined) continue;
    const kind = sig.outcome === 'tp' ? 'tp' : sig.outcome === 'sl' ? 'sl' : 'exit';
    markers.push({ bar: sig.closedBar, side: sig.side, kind, state: kind === 'tp' ? 'Tp' : kind === 'sl' ? 'Sl' : 'Exit' });
  }

  let last: VwapLast | null = null;
  const lw = s.vwap[closed];
  if (closed >= 0 && finite(lw)) {
    const c = candles[closed] as Candle;
    const up = s.upper[closed] as number;
    const sd = (up - lw) / p.bandMult;
    last = { bar: closed, time: c.t, close: c.c, vwap: lw, upper: up, lower: s.lower[closed] as number, sigma: sd > 0 ? (c.c - lw) / sd : null, above: c.c > lw };
  }
  // FD-VWAPPRE: on every candle of its day, as TradingView's with the extended hours; a break between days.
  const drawn = candles.map((_, i) => !(s.periodStart[i] && i > 0));
  return { vwap: s.vwap, upper: s.upper, lower: s.lower, periodStart: s.periodStart, drawn, signals, forming, markers, closed, last, noVolume: closed >= 0 && !finite(lw) };
}

/** The latest signal of each side (the one forming first), the one whose levels the chart and the table show. */
export function latestBySide(r: Pick<VwapIndResult, 'signals' | 'forming'>): VwapIndSignal[] {
  const out: VwapIndSignal[] = [];
  for (const side of ['long', 'short'] as const) {
    const f = r.forming?.side === side ? r.forming : null;
    const sig = f ?? [...r.signals].reverse().find((x) => x.side === side);
    if (sig) out.push(sig);
  }
  return out;
}
