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
 * - FD-LOCALLOW (the user: „nu mai există un minim al zilei … minime și maxime … găsim acum 23 de ore pe zi”): the local
 *   low: the lowest low from the candle after the EMA's last close-to-close cross up through VWAP (from the session's
 *   first candle before one: a share's 23/5 day from 20:00 New York the evening before, FD-VWAP235; a coin's from 00:00
 *   UTC) to the one before the cross's candle; between equal lows the last one. It is below VWAP on its candle (the stock
 *   turns off it and climbs back toward VWAP).
 * - The cross: FD-VWAPHUG (the user: „Marcarea se face pe lumânarea pe care EMA traversează VWAP-ul”; „la închidere este
 *   mult prea târziu”) the first candle from the low's on that closes with the 9 EMA touching VWAP (under it by at most
 *   `touchPct` % of the close) or past it, the close before still further under; the entry is that close (as the EMA
 *   drawn, from the closes: the price inside a candle reaching the EMA's level for a moment is no cross). One entry a
 *   low: the EMA's close across VWAP starts the next low's candles once it is further from VWAP than `hugPct` % of the
 *   price; after a signal without it, a LONG needs a lower low or a new cross. FD-VWAPHUG (the user: „EMA-ul practic a
 *   îmbrățișat bara VWAP-ului … să ținem cont de minimul anterior”): the EMA back under VWAP before that (it hugged
 *   it): the cross is ignored, the low stays; a lost trade with the EMA within the band: a new LONG may enter from the
 *   same low at its next touch. On the candle not closed yet, a touch at its close so far is a signal forming.
 * - Not taken: a setup whose EMA went flat after its turn (`flatBars` candles in a row moving at most `flatPct` % of the
 *   price; the turn: the first candle after the low the EMA rose more than that), and FD-VWAP235 a cross through a VWAP
 *   rising on the closed candles before it (a SHORT's: falling; `vwapSlopeBars` candles, on average more than
 *   `vwapSlopePct` % of the price a candle; the video: „crossing down through a flat to rising VWAP”), and FD-VWAPNEAR a
 *   cross after the EMA stayed within `nearPct` % of the close from VWAP on each of the `nearBars` closed candles before
 *   it, in its session (the user: „Stă prea mult aproape de VWAP … Hugging the VWAP nu dă schimbări radicale”), and
 *   FD-LOCALLOW a target not past the fees (`feeFilter`: the unit, as a percent of the entry, at most `feePct`, the round
 *   trip's; the user: „dacă minimul este de așa natură încât să ne permită profit, intrăm”; it does not use the low up):
 *   said in `skipped`, once a low. FD-VWAP235: no time windows; signals at any time of the session.
 * - Its levels, from the measured move: the unit is the entry less the low; the take profit one unit above the entry,
 *   the stop loss a third of it below (risk : reward 1:3). Fixed.
 * - Its end, on each candle after it, in this order: the session ended (a new day: a share's at 20:00 New York, the
 *   pause; at 13:00 on an early close) → `eod` on the session's last candle; the stop loss touched → `sl` (a candle that touched both: the stop loss, the order of the
 *   touches unknown); the take profit touched → `tp`; at a close back across VWAP (`vwapExit`, off by default) → `vwap`;
 *   FD-VWAPONE at the close the EMA touches VWAP back (`emaExit`, on by default; `emaBackAt`) → `vwap`.
 *   FIX-NOSTALL: no exit on time or on „no progress” (not a rule of the video). Past the last candle, the session over
 *   → `eod`.
 * - The candle not yet closed: its touches end a signal (they happened), a close does not; a touch at its close so far
 *   is a signal forming (`provisional`).
 * LONG and SHORT: each its setup and its levels. FD-VWAPONE (the user: „Nu există trade-uri care se suprapun în această
 *   strategie, de niciun fel”): one trade at a time: a signal ends the other side's open one at its entry (`vwap`: the
 *   trend turned); a side's own signal waits for its trade's end, as before.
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
  /** The entry: the close of the candle the EMA touched VWAP on. */
  entry: number;
  sl: number;
  tp: number;
  /** FD-LOCALLOW: the local low (a SHORT: high) the unit counts from, and its candle. */
  extreme: number;
  extremeBar: number;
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
  reason: 'flat' | 'slope' | 'near' | 'fees';
  /** FD-LOCALLOW, `fees`: the target (the unit) as a percent of the entry. */
  targetPct?: number;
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
  /** The signals made, oldest first (the closed candles'). */
  signals: VwapIndSignal[];
  /** A touch at the close so far of the candle not yet closed. */
  forming: VwapIndSignal | null;
  markers: VwapIndMarker[];
  skipped: VwapIndSkip[];
  /** The last closed candle. */
  closed: number;
  last: VwapLast | null;
  /** The last closed candle's session has no volume: no VWAP (an index). */
  noVolume: boolean;
}

export type VwapRuleParams = Pick<
  VwapIndParams,
  | 'showLong'
  | 'showShort'
  | 'bandMult'
  | 'emaLength'
  | 'flatFilter'
  | 'flatBars'
  | 'flatPct'
  | 'vwapSlopeFilter'
  | 'vwapSlopeBars'
  | 'vwapSlopePct'
  | 'feeFilter'
  | 'feePct'
  | 'nearFilter'
  | 'nearBars'
  | 'nearPct'
  | 'hugPct'
  | 'touchPct'
  | 'emaExit'
  | 'vwapExit'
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

/**
 * A side's setup: FD-LOCALLOW its local extreme (since the EMA's last close across VWAP its way, or the session's start)
 * and what happened after it. The EMA's close across VWAP empties it (the next low's candles start after it).
 */
interface Setup {
  extreme: number | null;
  extremeBar: number;
  /** The extreme is beyond VWAP on its candle (a low below it). */
  valid: boolean;
  /** A signal was made after the extreme's candle. */
  consumed: boolean;
  /** The EMA went flat after its turn. */
  dead: boolean;
  turned: boolean;
  flatRun: number;
  /** The reasons already said in `skipped` for this extreme. */
  said: Set<VwapIndSkip['reason']>;
  /** FD-VWAPHUG: the EMA closed across VWAP its way and has not been further from it than the hug band yet. */
  pending: boolean;
}
const newSetup = (): Setup => ({ extreme: null, extremeBar: -1, valid: false, consumed: false, dead: false, turned: false, flatRun: 0, said: new Set(), pending: false });

const SIDES = [
  { side: 'long' as const, dir: 1 },
  { side: 'short' as const, dir: -1 },
];

export function runVwapIndicator(x: VwapIndInput): VwapIndResult {
  const { candles, zone, params: p } = x;
  const n = candles.length;
  const s = vwapBands(candles, 'Session', zone, p.bandMult);
  const ema = emaSeries(candles, p.emaLength);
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

  const gap = (i: number, dir: number): number => emaGapAt(ema, s.vwap, candles, i, dir);

  /**
   * FD-VWAPHUG: the cross on candle i with the setup as it was before it: the EMA touching VWAP (or past it) at its close,
   * not at the close before; its entry (the close), else null.
   */
  const cross = (i: number, dir: number, st: Setup): number | null => {
    if (i < 1 || !reg[i] || s.periodStart[i]) return null;
    if (st.extreme === null || !st.valid || st.consumed) return null;
    return gap(i - 1, dir) < -p.touchPct && gap(i, dir) >= -p.touchPct ? (candles[i] as Candle).c : null;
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

  /** The exits a close decides (candle j closed): back across VWAP, FD-VWAPONE the EMA back at VWAP. True: it ended. */
  const closeExits = (sig: VwapIndSignal, j: number): boolean => {
    const c = candles[j] as Candle;
    const dir = sig.side === 'long' ? 1 : -1;
    const w = s.vwap[j];
    if ((p.vwapExit && finite(w) && dir * (c.c - w) < 0) || (p.emaExit && emaBackAt(ema, s.vwap, candles, j, dir, p.touchPct))) {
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
   * FD-VWAPNEAR: the EMA within `nearPct` % of each candle's close from VWAP (either side) on each of the `nearBars`
   * closed candles before i, counted back to its session's first candle (VWAP starts over there); fewer in the session,
   * or one without the EMA or VWAP: not.
   */
  const nearVwap = (i: number): boolean => {
    if (!p.nearFilter) return false;
    let n = 0;
    for (let k = i - 1; k >= 0 && n < p.nearBars; k--) {
      const e = ema[k] as number;
      const w = s.vwap[k] as number;
      if (!finite(e) || !finite(w) || (Math.abs(e - w) / Math.abs((candles[k] as Candle).c)) * 100 > p.nearPct) return false;
      n++;
      if (s.periodStart[k]) break;
    }
    return n >= p.nearBars;
  };

  /** FD-LOCALLOW: a target (the unit from `entry`) at most the round trip's fees, as a percent of the entry. */
  const belowFees = (unit: number, entry: number): boolean => p.feeFilter && (unit / Math.abs(entry)) * 100 <= p.feePct;

  /** A cross on candle i becomes a signal (or is said skipped); null: none. */
  const signalAt = (i: number, side: VwapIndSide, dir: number, provisionalOk: boolean): VwapIndSignal | null => {
    const st = setups[side];
    if (!on(side) || (active[side] && active[side].outcome === 'active')) return null;
    const entry = cross(i, dir, st);
    if (entry === null) return null;
    const provisional = !provisionalOk;
    const c = candles[i] as Candle;
    const reason: VwapIndSkip['reason'] | null = st.dead ? 'flat' : vwapAgainst(i, dir) ? 'slope' : nearVwap(i) ? 'near' : null;
    if (reason) {
      if (!provisional && !st.said.has(reason)) {
        st.said.add(reason);
        skipped.push({ side, bar: i, time: c.t, reason });
      }
      return null;
    }
    const unit = dir * (entry - (st.extreme as number));
    if (!(unit > 0)) return null;
    if (belowFees(unit, entry)) {
      if (!provisional && !st.said.has('fees')) {
        st.said.add('fees');
        skipped.push({ side, bar: i, time: c.t, reason: 'fees', targetPct: (unit / Math.abs(entry)) * 100 });
      }
      return null;
    }
    return {
      side,
      bar: i,
      time: c.t,
      entry,
      tp: entry + dir * unit,
      sl: entry - (dir * unit) / 3,
      extreme: st.extreme as number,
      extremeBar: st.extremeBar,
      outcome: 'active',
      provisional,
    };
  };

  /**
   * Candle i (closed) in the setups: a new extreme, a signal, FD-VWAPHUG the EMA's cross and hug, the EMA's flatness. The
   * EMA's close across VWAP ends the local low (FD-LOCALLOW: the next one's candles start after it) once the EMA is further
   * from VWAP than the hug band (`hugPct` % of the price); back across VWAP before that, the cross is ignored: the low
   * stays. A lost trade from the low, the EMA within the band: a new entry may come from the same low (its next touch).
   */
  const learn = (i: number, made: Record<VwapIndSide, boolean>): void => {
    const c = candles[i] as Candle;
    const e0 = i >= 1 ? ema[i - 1] : NaN;
    const e1 = ema[i];
    const w0 = i >= 1 ? s.vwap[i - 1] : NaN;
    const w1 = s.vwap[i];
    const near = finite(e1) && finite(w1) ? (Math.abs(e1 - w1) / Math.abs(c.c)) * 100 : NaN;
    for (const { side, dir } of SIDES) {
      const st = setups[side];
      if (reg[i] && (st.extreme === null || dir * (adverse(c, dir) - st.extreme) <= 0)) {
        const w = s.vwap[i];
        Object.assign(st, newSetup(), { extreme: adverse(c, dir), extremeBar: i, valid: finite(w) && dir * (w - adverse(c, dir)) > 0 });
      }
      if (made[side]) st.consumed = true;
      // Not on the session's first candle: VWAP starts over there (the jump is no cross; its low is the session's first).
      if (!s.periodStart[i] && finite(e0) && finite(e1) && finite(w0) && finite(w1) && dir * (e0 - w0) <= 0 && dir * (e1 - w1) > 0) st.pending = true;
      const away = finite(e1) && finite(w1) ? dir * (e1 - w1) : NaN;
      if (st.pending && away > 0 && near > p.hugPct) {
        // A move off VWAP: the low is used; the next one's candles start after this one.
        setups[side] = newSetup();
        continue;
      }
      if (st.pending && away <= 0) st.pending = false;
      const act = active[side];
      const lost = act !== null && act.outcome !== 'active' && act.exit !== undefined && dir * (act.exit - act.entry) < 0;
      if (p.hugPct > 0 && st.consumed && !st.pending && lost && near <= p.hugPct) Object.assign(st, { consumed: false, dead: false, turned: false, flatRun: 0, said: new Set() });
      if (st.extreme === null || i < 1 || st.pending) continue;
      if (i <= st.extremeBar || !p.flatFilter || st.dead || st.consumed || !finite(e0) || !finite(e1)) continue;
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
      // FD-VWAPONE: one trade at a time: the other side's open one ends at this one's entry (the trend turned).
      const other = active[side === 'long' ? 'short' : 'long'];
      if (other && other.outcome === 'active' && other.bar < i) end(other, 'vwap', i, sig.entry);
      signals.push(sig);
      active[side] = sig;
      made[side] = true;
    }
    learn(i, made);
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
    for (const { side, dir } of SIDES) forming ??= signalAt(lastIdx, side, dir, false);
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
  return { vwap: s.vwap, upper: s.upper, lower: s.lower, ema, periodStart: s.periodStart, drawn, signals, forming, markers, skipped, closed, last, noVolume: closed >= 0 && !finite(lw) };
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
/** FD-VWAPHUG: the EMA past VWAP the `dir` way at candle i's close, a percent of the close (a LONG's: above; NaN: not yet). */
export function emaGapAt(ema: readonly number[], vwap: readonly number[], candles: readonly Candle[], i: number, dir: number): number {
  const e = ema[i];
  const w = vwap[i];
  const c = candles[i];
  return c && finite(e) && finite(w) ? ((dir * ((e as number) - (w as number))) / Math.abs(c.c)) * 100 : NaN;
}

/**
 * FD-VWAPONE: a `dir` trade's EMA back at VWAP at candle i's close (the user: „EMA atinge VWAP-ul înapoi”): from more
 * than `touchPct` % of the close past VWAP its way to at most that (the other side's touch), or more than that across
 * VWAP. The chart's exit and the bots'.
 */
export function emaBackAt(ema: readonly number[], vwap: readonly number[], candles: readonly Candle[], i: number, dir: number, touchPct: number): boolean {
  if (i < 1) return false;
  const now = emaGapAt(ema, vwap, candles, i, dir);
  return now < -touchPct || (emaGapAt(ema, vwap, candles, i - 1, dir) > touchPct && now <= touchPct);
}

export function vwapSlope(r: Pick<VwapIndResult, 'periodStart' | 'vwap'>, i: number, n = 10): 'up' | 'down' | 'none' {
  const k = i - n;
  if (k < 0) return 'none';
  for (let q = k + 1; q <= i; q++) if (r.periodStart[q]) return 'none';
  const a = r.vwap[i];
  const b = r.vwap[k];
  if (!finite(a) || !finite(b) || a === b) return 'none';
  return a > b ? 'up' : 'down';
}
