// FD-VWAPBOT (2 Dec 2026): the VWAP bot's pure parts. FD-VWAPEMA (5 Dec 2026): the video's strategy ([DE] VWAP's rules,
// `runVwapIndicator`): the signals of a closed candle (FD-VWAPHUG: at the close the EMA touches VWAP on) and the ones
// still good late, the levels of a trade, and the session's end (its positions close a minute before it; none enters
// then). FD-VWAP235: a share's session is the exchanges' 23/5 day.
import type { BotMarket, BotSide, VwapConfig } from '../../shared/bot.ts';
import type { VwapIndResult, VwapIndSignal } from '../../shared/indicator/vwap-indicator.ts';
import { sessionDayOf, SHARE_VWAP_ZONE } from '../../shared/indicator/vwap.ts';
import { EARLY_CLOSE, earlyCloseDay, NIGHT_START, nyClock, nyToUtc, POST_END, REG_CLOSE, shareWeekday } from '../market/ext-hours.ts';

export { shareWeekday };

/** A minute before the session's end the bot closes its VWAP positions and enters no more (an order still reaches the market). */
export const SESSION_EXIT_MS = 60_000;

/** FIX-LATEENTRY's tolerance, as Slingshot's: at most this part of the way from the signal's entry to its take profit worse. */
export const VWAP_LATE_TOLERANCE = 0.1;

/** A signal the bot may enter: its side, its levels (the measured move), its entry and when it entered. */
export interface VwapCandidate {
  side: BotSide;
  sl: number;
  tp: number;
  /** The signal's candle. */
  time: number;
  /** The signal's entry: the close of its candle (FD-VWAPHUG: the EMA touched VWAP at it). */
  entry: number;
  /** FD-LOCALLOW: the local low (a SHORT: high) the unit counts from. */
  extreme: number;
  /** A signal of a candle the bot did not enter on in time (FIX-LATEENTRY): its entry and its candle's time. */
  late?: { at: number; confirmTime: number };
}

const dirOf = (side: BotSide) => (side === 'long' ? 1 : -1);

/** The price is still good for a signal: between its stop loss and its take profit, at most the tolerance worse than its entry. */
function stillGood(side: BotSide, entry: number, sl: number, tp: number, price: number): boolean {
  const dir = dirOf(side);
  const way = dir * (tp - entry);
  return price > 0 && way > 0 && dir * (price - sl) > 0 && dir * (tp - price) > 0 && dir * (price - entry) <= VWAP_LATE_TOLERANCE * way * (1 + 1e-9);
}

const fromSignal = (s: VwapIndSignal, late: boolean): VwapCandidate => ({
  side: s.side,
  sl: s.sl,
  tp: s.tp,
  time: s.time,
  entry: s.entry,
  extreme: s.extreme,
  ...(late ? { late: { at: s.entry, confirmTime: s.time } } : {}),
});

/**
 * The candidates at a closed candle (`newBar`; else a look without one): each side's latest signal, still active, not
 * taken before (`taken`: per side, the last signal's time entered), in the bot's direction, while the price now is still
 * good for it. One of the closed candle at its close is entered as it is; one the bot did not enter then (a restart, a
 * look missed: an earlier candle's) is late.
 */
export function vwapCandidates(
  v: Pick<VwapIndResult, 'signals'>,
  closed: number,
  cfg: Pick<VwapConfig, 'direction'>,
  price: number,
  taken: Partial<Record<BotSide, number>> | undefined,
  newBar: boolean,
): VwapCandidate[] {
  const want = (side: BotSide) => cfg.direction === 'both' || cfg.direction === side;
  const out: VwapCandidate[] = [];
  for (const side of ['long', 'short'] as const) {
    if (!want(side)) continue;
    const s = [...v.signals].reverse().find((x) => x.side === side && x.bar <= closed);
    if (!s || s.outcome !== 'active' || s.provisional || taken?.[side] === s.time) continue;
    // A signal of the closed candle is the look's at that candle only (later it is late, at every look while good).
    const atClose = newBar && s.bar === closed;
    if (!stillGood(side, s.entry, s.sl, s.tp, price)) continue;
    out.push(fromSignal(s, !atClose));
  }
  return out;
}

/** The stop loss and the take profit of a VWAP trade entered at `price`, or why it cannot be entered. */
export function vwapLevelsFor(cfg: Pick<VwapConfig, 'levels' | 'slPct' | 'tpPct'>, s: Pick<VwapCandidate, 'side' | 'sl' | 'tp'>, price: number): { sl: number; tp: number } | { error: string } {
  const dir = dirOf(s.side);
  const own = cfg.levels === 'move';
  const sl = own ? s.sl : price * (1 - (dir * cfg.slPct) / 100);
  const tp = own ? s.tp : price * (1 + (dir * cfg.tpPct) / 100);
  if (!(Number.isFinite(sl) && dir * (price - sl) > 0)) return { error: 'Prețul a trecut deja de stop loss.' };
  if (!(Number.isFinite(tp) && dir * (tp - price) > 0)) return { error: 'Prețul a atins deja take profit-ul.' };
  if (!(tp > 0)) return { error: 'Take profit-ul ar fi la un preț sub zero.' };
  return { sl, tp };
}

/**
 * FD-VWAP235: the day (New York, YYYY-MM-DD) a share's 23/5 session at `t` is of: from 20:00 the next date's (the night's
 * trades are dated the next day), as [DE] VWAP counts it.
 */
export const shareSessionDay = (t: number): string => sessionDayOf(t, SHARE_VWAP_ZONE);

/**
 * A share's early close on its session's day, New York minutes: the market's state's when it says a close before 16:00
 * (`todayClose`), else the NYSE's rules (13:00); null: none.
 */
function earlyClose(day: string, todayClose: number | null): number | null {
  if (todayClose !== null) return todayClose < REG_CLOSE ? todayClose : null;
  return earlyCloseDay(day) ? EARLY_CLOSE : null;
}

/**
 * When the session a moment is in ends (UTC ms): FD-VWAP235 a share's 23/5 day at 20:00 New York (the pause), or at its
 * early close (13:00: the market's state when it says one, else the NYSE's rules); a coin's at the next 00:00 UTC.
 * `todayClose`: the market's close on the session's day, in New York minutes, when the state says it.
 */
export function vwapSessionEnd(market: BotMarket, t: number, todayClose: number | null = null): number {
  if (market !== 'stock') return Math.floor(t / 86_400_000) * 86_400_000 + 86_400_000;
  const day = shareSessionDay(t);
  return nyToUtc(Date.parse(`${day}T00:00:00Z`) + (earlyClose(day, todayClose) ?? POST_END) * 60_000);
}

/** The session a moment is in, as a key (a share's 23/5 day, a coin's UTC day): a position of another one is past. */
export const vwapSessionKey = (market: BotMarket, t: number): string => (market === 'stock' ? shareSessionDay(t) : new Date(t).toISOString().slice(0, 10));

/**
 * FD-VWAP235: a share's 23/5 session is on: a day Monday to Friday (from Sunday 21:00 to Friday 20:00 New York), not in
 * the nightly pause (20:00–21:00), not after its early close. A holiday has no candles (no signal comes).
 */
export function inVwapSession(t: number, todayClose: number | null): boolean {
  if (!shareWeekday(t)) return false;
  const day = shareSessionDay(t);
  const { day: date, min } = nyClock(t);
  if (min >= POST_END && min < NIGHT_START) return false;
  const early = earlyClose(day, todayClose);
  return !(early !== null && date === day && min >= early);
}
