import type { Candle } from './slingshot.ts';
import { clockOf, sessionDayOf, vwapBands, type VwapZone } from './vwap.ts';
import { Ema } from './pine.ts';
import type { VwapIndParams } from './vwap-params.ts';
import { EARLY_CLOSE_MIN, earlyCloseDay } from '../nyse.ts';

/**
 * FD-VWAPEMA (5 Dec 2026, the user: „Scopul este să schimbăm complet indicatorul de VWAP … și boții vor folosi exact
 * această strategie”): "[DE] VWAP", the strategy of the user's video, one engine for the chart, Azi and the VWAP bots.
 *
 * A LONG (a SHORT is its exact mirror: `dir` −1, every comparison `dir × (a − b)`; tested on negated prices):
 * - The day's low: the lowest low of the day's session before the cross's candle (a share's 23/5 day from 20:00 New
 *   York the evening before, its first trades at 21:00, FD-VWAP235; a coin's from 00:00 UTC); between equal lows the last one. It is below VWAP on its candle (the stock turns off it
 *   and climbs back toward VWAP).
 * - The cross: the 9 EMA's first close-to-close cross up through VWAP from the low's candle on (one cross a low: after it,
 *   or after a signal, a LONG needs a new low). The entry is at the cross, not at the candle's close: a candle that starts
 *   with the EMA at or under VWAP has the level K = (VWAP − (1 − α) × EMA) / α of the close before it (α = 2 / (length +
 *   1)): the price at which the EMA reaches VWAP. Its high reaching K enters at K (at its open, opened past K). VWAP is the
 *   close's before, so K is known at the candle's open and does not move: the chart, Azi and the bot see the same entry.
 *   VWAP falling inside the candle, the EMA may close past it without the price at K: the cross is at the close (on the
 *   candle not closed yet: forming).
 * - Not taken: a setup whose EMA went flat after its turn (`flatBars` candles in a row moving at most `flatPct` % of the
 *   price; the turn: the first candle after the low the EMA rose more than that), and FD-VWAP235 a cross through a VWAP
 *   rising on the closed candles before it (a SHORT's: falling; `vwapSlopeBars` candles, on average more than
 *   `vwapSlopePct` % of the price a candle; the video: „crossing down through a flat to rising VWAP”): said in `skipped`,
 *   once. FD-VWAP235: no time windows; signals at any time of the session.
 * - Its levels, from the measured move: the unit is the entry less the low; the take profit one unit above the entry,
 *   the stop loss a third of it below (risk : reward 1:3). Fixed.
 * - Its end, on each candle after it, in this order: the session ended (a new day: a share's at 20:00 New York, the
 *   pause; at 13:00 on an early close) → `eod` on the session's last candle; the stop loss touched → `sl` (a candle that touched both: the stop loss, the order of the
 *   touches unknown); the take profit touched → `tp`; at a close back across VWAP (`vwapExit`, off by default) → `vwap`.
 *   FIX-NOSTALL: no exit on time or on „no progress” (not a rule of the video). On
 *   the entry's own candle (at K): its high reaching the take profit (after the entry: the price rose through K to it),
 *   its close at or past the stop loss (its low may be before the entry; one that opened past K: its low too, all of it
 *   after the entry), the closes' exits. Past the last candle, the session over → `eod`.
 * - The candle not yet closed: its touches end a signal (they happened), a close does not; its price at K is an entry
 *   (made, a fall after it does not undo it); a cross at its close so far is a signal forming (`provisional`).
 * LONG and SHORT are independent: each its setup, its signal and its levels.
 */
export type VwapIndSide = 'long' | 'short';
export type VwapIndOutcome = 'active' | 'tp' | 'sl' | 'vwap' | 'eod';
/** A signal's state as the cards (Azi), the day's summary and the bots say it. */
export const VWAP_IND_OUTCOME_RO: Record<VwapIndOutcome, string> = {
  active: 'activ',
  tp: 'TP atins',
  sl: 'stop loss atins',
  vwap: 'ieșit la VWAP',
  eod: 'închis la sfârșitul sesiunii',
};

export interface VwapIndSignal {
  side: VwapIndSide;
  bar: number;
  time: number;
  /** The entry: the cross level K (the candle's open, opened past it), or the close (a cross at the close). */
  entry: number;
  sl: number;
  tp: number;
  /** The day's low (a SHORT: high) the unit counts from, and its candle. */
  extreme: number;
  extremeBar: number;
  /** The cross level K; null: the cross came at the candle's close. */
  level: number | null;
  outcome: VwapIndOutcome;
  closedBar?: number;
  closedTime?: number;
  /** The price it ended at: its stop loss, its take profit, else the close of the candle it ended on. */
  exit?: number;
  /** On the candle not yet closed: a cross at its close so far (it may still go). */
  provisional: boolean;
}

/** A label on a candle: a signal's (its state) or its end's. */
export interface VwapIndMarker {
  bar: number;
  side: VwapIndSide;
  kind: 'signal' | 'tp' | 'sl' | 'exit';
  state: 'Forming' | '' | 'Failed' | 'Tp' | 'Sl' | 'Exit';
}

/** A cross the rules did not take (the bots' journal says it). */
export interface VwapIndSkip {
  side: VwapIndSide;
  bar: number;
  time: number;
  reason: 'flat' | 'slope';
}

/** FD-VWAPEMA §8: a side ready on the candle after the last closed one: its price at `level` is the entry. */
export interface VwapArmed {
  side: VwapIndSide;
  /** That candle's start. */
  time: number;
  level: number;
  extreme: number;
  extremeTime: number;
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
  /** The EMA at that close (null before it has its length). */
  ema: number | null;
}

export interface VwapIndResult {
  vwap: number[];
  upper: number[];
  lower: number[];
  ema: number[];
  periodStart: boolean[];
  /** The candles VWAP and its bands are drawn on: all but each day's first (the line breaks between days, FD-VWAPPRE). */
  drawn: boolean[];
  /** The signals made, oldest first: the closed candles', and the candle not closed yet's once its price reached K. */
  signals: VwapIndSignal[];
  /** A cross at the close so far of the candle not yet closed. */
  forming: VwapIndSignal | null;
  markers: VwapIndMarker[];
  skipped: VwapIndSkip[];
  armed: VwapArmed[];
  /** The last closed candle. */
  closed: number;
  last: VwapLast | null;
  /** The last closed candle's session has no volume: no VWAP (an index). */
  noVolume: boolean;
}

export type VwapRuleParams = Pick<
  VwapIndParams,
  'showLong' | 'showShort' | 'bandMult' | 'emaLength' | 'flatFilter' | 'flatBars' | 'flatPct' | 'vwapSlopeFilter' | 'vwapSlopeBars' | 'vwapSlopePct' | 'vwapExit'
>;

export interface VwapIndInput {
  candles: readonly Candle[];
  zone: VwapZone;
  params: VwapRuleParams;
  /** A candle's length (ms): the last one is still forming while now is before its time plus this. */
  tfMs: number;
  nowMs: number;
}

const finite = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * A candle at `t` is in the strategy's session: FD-VWAP235 a share's 23/5 day (`eveningStartMin`) whole, but after an
 * early close (13:00 to the evening's start); else a share's regular session (09:30 to 16:00, 13:00 on an early close);
 * a coin's always. Shared by the chart and the VWAP bots (FIX-DAYCLOSE).
 */
export function regularSessionOf(zone: VwapZone): (t: number) => boolean {
  const evening = zone.eveningStartMin;
  if (evening !== undefined)
    return (t) => {
      const c = clockOf(t, zone.timezone);
      return !(earlyCloseDay(c.day) && c.min >= EARLY_CLOSE_MIN && c.min < evening);
    };
  if (zone.sessionEndMin >= 24 * 60) return () => true;
  return (t) => {
    const c = clockOf(t, zone.timezone);
    return c.min >= zone.sessionStartMin && c.min < (earlyCloseDay(c.day) ? EARLY_CLOSE_MIN : zone.sessionEndMin);
  };
}

/** The EMA of the closes, as TradingView's `ta.ema` (seeded with the SMA of the first `length` closes; NaN before). */
export function emaSeries(candles: readonly Candle[], length: number): number[] {
  const e = new Ema(length);
  return candles.map((c) => e.next(c.c));
}

/** A side's setup within the day: its extreme and what happened after it. */
interface Setup {
  extreme: number | null;
  extremeBar: number;
  /** The extreme is beyond VWAP on its candle (a low below it). */
  valid: boolean;
  /** The EMA closed across VWAP after the extreme's candle. */
  crossed: boolean;
  /** A signal was made after the extreme's candle. */
  consumed: boolean;
  /** The EMA went flat after its turn. */
  dead: boolean;
  turned: boolean;
  flatRun: number;
  /** The reasons already said in `skipped` for this extreme. */
  said: Set<VwapIndSkip['reason']>;
}
const newSetup = (): Setup => ({ extreme: null, extremeBar: -1, valid: false, crossed: false, consumed: false, dead: false, turned: false, flatRun: 0, said: new Set() });

const SIDES = [
  { side: 'long' as const, dir: 1 },
  { side: 'short' as const, dir: -1 },
];

export function runVwapIndicator(x: VwapIndInput): VwapIndResult {
  const { candles, zone, params: p } = x;
  const n = candles.length;
  const s = vwapBands(candles, 'Session', zone, p.bandMult);
  const ema = emaSeries(candles, p.emaLength);
  const alpha = 2 / (p.emaLength + 1);
  const lastIdx = n - 1;
  const hasForming = n > 0 && x.nowMs < (candles[lastIdx] as Candle).t + x.tfMs;
  const closed = hasForming ? lastIdx - 1 : lastIdx;
  // A share's regular session has an end (16:00, 13:00 on an early close); a coin's runs around the clock; FD-VWAP235 a
  // share's 23/5 day ends with its date (20:00 New York), or at its early close (`regular`).
  const evening = zone.eveningStartMin !== undefined;
  const bounded = !evening && zone.sessionEndMin < 24 * 60;
  const closeMin = (day: string) => (earlyCloseDay(day) ? EARLY_CLOSE_MIN : zone.sessionEndMin);
  const regular = regularSessionOf(zone);
  const reg = candles.map((c) => regular(c.t));
  const on = (side: VwapIndSide) => (side === 'long' ? p.showLong : p.showShort);
  /** The candle's extreme against the side (a LONG's low) and its way (a LONG's high). */
  const adverse = (c: Candle, dir: number) => (dir > 0 ? c.l : c.h);
  const favourable = (c: Candle, dir: number) => (dir > 0 ? c.h : c.l);

  const setups: Record<VwapIndSide, Setup> = { long: newSetup(), short: newSetup() };
  const active: Record<VwapIndSide, VwapIndSignal | null> = { long: null, short: null };
  const signals: VwapIndSignal[] = [];
  const skipped: VwapIndSkip[] = [];

  /** The cross on candle i with the setup as it was before it: its entry, its level (null: at the close). */
  const cross = (i: number, dir: number, st: Setup): { entry: number; level: number | null } | null => {
    if (i < 1 || !reg[i] || s.periodStart[i]) return null;
    if (st.extreme === null || !st.valid || st.crossed || st.consumed) return null;
    const e0 = ema[i - 1];
    const w0 = s.vwap[i - 1];
    if (!finite(e0) || !finite(w0) || dir * (e0 - w0) > 0) return null;
    const c = candles[i] as Candle;
    const k = (w0 - (1 - alpha) * e0) / alpha;
    if (dir * (favourable(c, dir) - k) >= 0) return { entry: dir * (c.o - k) >= 0 ? c.o : k, level: k };
    const e1 = ema[i];
    const w1 = s.vwap[i];
    if (finite(e1) && finite(w1) && dir * (e1 - w1) > 0) return { entry: c.c, level: null };
    return null;
  };

  /**
   * FD-VWAP235: VWAP against the side on the closed candles before candle i (a LONG's rising, a SHORT's falling): its move
   * over the last `vwapSlopeBars` candles of the session more than `vwapSlopePct` % of the price a candle on average.
   */
  const vwapAgainst = (i: number, dir: number): boolean => {
    if (!p.vwapSlopeFilter || i < 1) return false;
    const to = i - 1;
    let from = to;
    while (from > to - p.vwapSlopeBars && from > 0 && !s.periodStart[from]) from--;
    const a = s.vwap[to];
    const b = s.vwap[from];
    if (from === to || !finite(a) || !finite(b)) return false;
    return dir * (a - b) > (to - from) * (p.vwapSlopePct / 100) * Math.abs((candles[to] as Candle).c);
  };

  const end = (sig: VwapIndSignal, outcome: VwapIndOutcome, at: number, price: number) => {
    sig.outcome = outcome;
    sig.closedBar = at;
    sig.closedTime = (candles[at] as Candle).t;
    sig.exit = price;
  };

  /** The exit a close decides (candle j closed): back across VWAP (FIX-NOSTALL: the only one). True: it ended. */
  const closeExits = (sig: VwapIndSignal, j: number): boolean => {
    const c = candles[j] as Candle;
    const dir = sig.side === 'long' ? 1 : -1;
    const w = s.vwap[j];
    if (p.vwapExit && finite(w) && dir * (c.c - w) < 0) {
      end(sig, 'vwap', j, c.c);
      return true;
    }
    return false;
  };

  /** Candle j after the signal's: its end, if any (`isClosed`: its close counts too). */
  const step = (sig: VwapIndSignal, j: number, isClosed: boolean): void => {
    const c = candles[j] as Candle;
    const dir = sig.side === 'long' ? 1 : -1;
    if (s.periodStart[j] || !reg[j]) return end(sig, 'eod', j - 1, (candles[j - 1] as Candle).c);
    if (dir * (adverse(c, dir) - sig.sl) <= 0) return end(sig, 'sl', j, sig.sl);
    if (dir * (favourable(c, dir) - sig.tp) >= 0) return end(sig, 'tp', j, sig.tp);
    if (isClosed) closeExits(sig, j);
  };

  /**
   * The entry's own candle, after an entry at K: its way to the take profit; its stop loss touched when the whole candle
   * is after the entry (it opened past K: the entry is its open), else its close at the stop loss (its low may be before
   * the entry); the closes' exits.
   */
  const afterEntry = (sig: VwapIndSignal, isClosed: boolean): void => {
    if (sig.level === null) return;
    const c = candles[sig.bar] as Candle;
    const dir = sig.side === 'long' ? 1 : -1;
    const fromOpen = dir * (c.o - sig.level) >= 0;
    if (fromOpen ? dir * (adverse(c, dir) - sig.sl) <= 0 : isClosed && dir * (c.c - sig.sl) <= 0) return end(sig, 'sl', sig.bar, sig.sl);
    if (dir * (favourable(c, dir) - sig.tp) >= 0) return end(sig, 'tp', sig.bar, sig.tp);
    if (isClosed) closeExits(sig, sig.bar);
  };

  /** A cross on candle i becomes a signal (or is said skipped); null: none. */
  const signalAt = (i: number, side: VwapIndSide, dir: number, provisionalOk: boolean): VwapIndSignal | null => {
    const st = setups[side];
    if (!on(side) || (active[side] && active[side].outcome === 'active')) return null;
    const cr = cross(i, dir, st);
    if (!cr) return null;
    const provisional = cr.level === null && !provisionalOk;
    const c = candles[i] as Candle;
    const reason: VwapIndSkip['reason'] | null = st.dead ? 'flat' : vwapAgainst(i, dir) ? 'slope' : null;
    if (reason) {
      if (!provisional && !st.said.has(reason)) {
        st.said.add(reason);
        skipped.push({ side, bar: i, time: c.t, reason });
      }
      return null;
    }
    const unit = dir * (cr.entry - (st.extreme as number));
    if (!(unit > 0)) return null;
    return {
      side,
      bar: i,
      time: c.t,
      entry: cr.entry,
      tp: cr.entry + dir * unit,
      sl: cr.entry - (dir * unit) / 3,
      extreme: st.extreme as number,
      extremeBar: st.extremeBar,
      level: cr.level,
      outcome: 'active',
      provisional,
    };
  };

  /** Candle i (closed) in the setups: a new extreme, the EMA's cross, its flatness. */
  const learn = (i: number, made: Record<VwapIndSide, boolean>): void => {
    const c = candles[i] as Candle;
    for (const { side, dir } of SIDES) {
      const st = setups[side];
      if (reg[i] && (st.extreme === null || dir * (adverse(c, dir) - st.extreme) <= 0)) {
        const w = s.vwap[i];
        Object.assign(st, newSetup(), { extreme: adverse(c, dir), extremeBar: i, valid: finite(w) && dir * (w - adverse(c, dir)) > 0 });
      }
      if (made[side]) st.consumed = true;
      if (st.extreme === null || i < 1) continue;
      const e0 = ema[i - 1];
      const e1 = ema[i];
      const w0 = s.vwap[i - 1];
      const w1 = s.vwap[i];
      // The extreme's own candle counts: a close across VWAP on it is the cross after it (the turn inside the candle).
      if (finite(e0) && finite(e1) && finite(w0) && finite(w1) && dir * (e0 - w0) <= 0 && dir * (e1 - w1) > 0) st.crossed = true;
      if (i <= st.extremeBar || !p.flatFilter || st.dead || st.crossed || st.consumed || !finite(e0) || !finite(e1)) continue;
      const move = dir * (e1 - e0);
      const limit = (p.flatPct / 100) * Math.abs(c.c);
      if (!st.turned) {
        if (move > limit) st.turned = true;
      } else if (Math.abs(e1 - e0) <= limit) {
        if (++st.flatRun >= p.flatBars) st.dead = true;
      } else st.flatRun = 0;
    }
  };

  for (let i = 0; i <= closed; i++) {
    if (s.periodStart[i]) {
      setups.long = newSetup();
      setups.short = newSetup();
    }
    for (const { side } of SIDES) {
      const sig = active[side];
      if (sig && sig.outcome === 'active' && i > sig.bar) step(sig, i, true);
    }
    const made: Record<VwapIndSide, boolean> = { long: false, short: false };
    for (const { side, dir } of SIDES) {
      const sig = signalAt(i, side, dir, true);
      if (!sig) continue;
      signals.push(sig);
      active[side] = sig;
      made[side] = true;
      afterEntry(sig, true);
    }
    learn(i, made);
  }

  // The candle after the last closed one: what is ready on it (the bots enter at its level), from the closed candles.
  const armed: VwapArmed[] = [];
  if (closed >= 0) {
    const nextT = hasForming ? (candles[lastIdx] as Candle).t : (candles[closed] as Candle).t + x.tfMs;
    const sameDay = sessionDayOf(nextT, zone) === sessionDayOf((candles[closed] as Candle).t, zone);
    const e0 = ema[closed];
    const w0 = s.vwap[closed];
    if (x.tfMs > 0 && sameDay && regular(nextT) && finite(e0) && finite(w0)) {
      for (const { side, dir } of SIDES) {
        const st = setups[side];
        if (!on(side) || (active[side] && active[side].outcome === 'active')) continue;
        if (st.extreme === null || !st.valid || st.crossed || st.consumed || st.dead || dir * (e0 - w0) > 0 || vwapAgainst(closed + 1, dir)) continue;
        const level = (w0 - (1 - alpha) * e0) / alpha;
        if (!(dir * (level - st.extreme) > 0)) continue;
        armed.push({ side, time: nextT, level, extreme: st.extreme, extremeTime: (candles[st.extremeBar] as Candle).t });
      }
    }
  }

  let forming: VwapIndSignal | null = null;
  if (hasForming && lastIdx >= 1) {
    if (s.periodStart[lastIdx]) {
      setups.long = newSetup();
      setups.short = newSetup();
    }
    for (const { side } of SIDES) {
      const sig = active[side];
      if (sig && sig.outcome === 'active') step(sig, lastIdx, false);
    }
    for (const { side, dir } of SIDES) {
      const sig = signalAt(lastIdx, side, dir, false);
      if (!sig) continue;
      if (sig.provisional) {
        forming ??= sig;
        continue;
      }
      signals.push(sig);
      active[side] = sig;
      afterEntry(sig, false);
    }
  } else if (closed >= 0) {
    for (const { side } of SIDES) {
      const sig = active[side];
      if (sig && sig.outcome === 'active' && sessionOver((candles[closed] as Candle).t)) end(sig, 'eod', closed, (candles[closed] as Candle).c);
    }
  }

  /** The session of a candle at `t` is over now (FD-VWAP235: a share's 23/5 day at its date's end or its early close). */
  function sessionOver(t: number): boolean {
    const a = sessionDayOf(t, zone);
    const b = sessionDayOf(x.nowMs, zone);
    if (b !== a) return b > a;
    if (evening) return !regular(x.nowMs);
    return bounded && clockOf(x.nowMs, zone.timezone).min >= closeMin(a);
  }

  const markers: VwapIndMarker[] = [];
  for (const sig of forming ? [...signals, forming] : signals) {
    markers.push({ bar: sig.bar, side: sig.side, kind: 'signal', state: sig.provisional ? 'Forming' : sig.outcome === 'sl' ? 'Failed' : '' });
    if (sig.closedBar === undefined) continue;
    const kind = sig.outcome === 'tp' ? 'tp' : sig.outcome === 'sl' ? 'sl' : 'exit';
    markers.push({ bar: sig.closedBar, side: sig.side, kind, state: kind === 'tp' ? 'Tp' : kind === 'sl' ? 'Sl' : 'Exit' });
  }
  markers.sort((a, b) => a.bar - b.bar);

  let last: VwapLast | null = null;
  const lw = s.vwap[closed];
  if (closed >= 0 && finite(lw)) {
    const c = candles[closed] as Candle;
    const up = s.upper[closed] as number;
    const sd = (up - lw) / p.bandMult;
    const e = ema[closed];
    last = { bar: closed, time: c.t, close: c.c, vwap: lw, upper: up, lower: s.lower[closed] as number, sigma: sd > 0 ? (c.c - lw) / sd : null, above: c.c > lw, ema: finite(e) ? e : null };
  }
  // FD-VWAPPRE: on every candle of its day, as TradingView's with the extended hours; a break between days.
  const drawn = candles.map((_, i) => !(s.periodStart[i] && i > 0));
  return { vwap: s.vwap, upper: s.upper, lower: s.lower, ema, periodStart: s.periodStart, drawn, signals, forming, markers, skipped, armed, closed, last, noVolume: closed >= 0 && !finite(lw) };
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

/** FD-VWAPBOT, the score's „Panta VWAP”: VWAP now against `n` candles before, in the same session (else 0). */
export function vwapSlope(r: Pick<VwapIndResult, 'periodStart' | 'vwap'>, i: number, n = 10): 'up' | 'down' | 'none' {
  const k = i - n;
  if (k < 0) return 'none';
  for (let q = k + 1; q <= i; q++) if (r.periodStart[q]) return 'none';
  const a = r.vwap[i];
  const b = r.vwap[k];
  if (!finite(a) || !finite(b) || a === b) return 'none';
  return a > b ? 'up' : 'down';
}
