// FD-VWAPBOT (2 Dec 2026): the VWAP bot's pure parts: the candidates of a closed candle (the user's signal, the day's
// direction), the levels of a trade, and the session's end (its positions close a minute before it; none enters then).
import type { BotMarket, BotSide, VwapConfig } from '../../shared/bot.ts';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { bandOf, dayClose, lateVwapSignals, type VwapSignal, type VwapStrategyResult } from '../../shared/indicator/vwap-strategy.ts';
import { EARLY_CLOSE, earlyCloseDay, nyClock, nyToUtc, REG_CLOSE, REG_OPEN } from '../market/ext-hours.ts';

/** A minute before the session's end the bot closes its VWAP positions and enters no more (an order still reaches the market). */
export const SESSION_EXIT_MS = 60_000;

/** A signal the bot may enter: its side, the opposite band (the stop with „VWAP”) and the band its way at the signal. */
export interface VwapCandidate {
  side: BotSide;
  sl: number;
  tp: number;
  /** The signal's candle. */
  time: number;
  /** A signal of a candle the bot did not see (FIX-LATEENTRY): its close and that candle's time. */
  late?: { at: number; confirmTime: number };
}

/** The candidate of a signal: the bands of its own candle. */
function candidateOf(v: VwapStrategyResult, s: VwapSignal, late: boolean): VwapCandidate {
  const opposite: BotSide = s.side === 'long' ? 'short' : 'long';
  return { side: s.side, sl: bandOf(v, opposite, s.bar), tp: bandOf(v, s.side, s.bar), time: s.time, ...(late ? { late: { at: s.entry, confirmTime: s.time } } : {}) };
}

/**
 * The candidates of a look, with why the day's direction refused one (said in the journal): the signals of the closed
 * candle; else (no new candle, or none on it) the late ones still good at `price`; in the bot's direction, not taken
 * before (`taken`: per side, the last signal's time entered).
 */
export function vwapCandidates(
  v: VwapStrategyResult,
  candles: readonly Candle[],
  closed: number,
  cfg: Pick<VwapConfig, 'direction' | 'dayTrend'>,
  price: number,
  taken: Partial<Record<BotSide, number>> | undefined,
  newBar: boolean,
  fmt: (v: number) => string = String,
  /** FIX-DAYCLOSE: a candle is in the regular session (a share's; yesterday is its last regular candle). */
  regular: (t: number) => boolean = () => true,
): { candidates: VwapCandidate[]; refused: { side: BotSide; why: string; time: number }[] } {
  const want = (side: BotSide) => cfg.direction === 'both' || cfg.direction === side;
  const fresh = newBar ? v.signals.filter((s) => s.bar === closed && want(s.side)) : [];
  const late = lateVwapSignals(v, closed, price).filter((s) => want(s.side) && !fresh.some((f) => f.side === s.side));
  const out: VwapCandidate[] = [];
  const refused: { side: BotSide; why: string; time: number }[] = [];
  for (const [s, isLate] of [...fresh.map((x) => [x, false] as const), ...late.map((x) => [x, true] as const)]) {
    if (taken?.[s.side] === s.time) continue;
    if (cfg.dayTrend) {
      const y = dayClose(v, candles, s.bar, regular);
      const dir = s.side === 'long' ? 1 : -1;
      if (y === null) {
        refused.push({ side: s.side, time: s.time, why: '„Doar în direcția zilei”: lipsește închiderea de ieri în lumânările botului.' });
        continue;
      }
      if (!(dir * (s.entry - y) > 0)) {
        refused.push({ side: s.side, time: s.time, why: `„Doar în direcția zilei”: închiderea semnalului (${fmt(s.entry)}) e ${dir > 0 ? 'sub' : 'peste'} închiderea de ieri (${fmt(y)}).` });
        continue;
      }
    }
    out.push(candidateOf(v, s, isLate));
  }
  return { candidates: out, refused };
}

/**
 * The stop loss and the take profit of a VWAP trade entered at `price`, or why it cannot be entered: with „VWAP” the
 * opposite band of the signal and the band its way (the bot moves it with every candle); with „Risc / câștig” the
 * user's percents from the entry; „Ieșire după bandă”: no take profit.
 */
export function vwapLevelsFor(cfg: Pick<VwapConfig, 'levels' | 'slPct' | 'tpPct' | 'afterBand'>, s: Pick<VwapCandidate, 'side' | 'sl' | 'tp'>, price: number): { sl: number; tp: number | null } | { error: string } {
  const dir = s.side === 'long' ? 1 : -1;
  const own = cfg.levels === 'vwap';
  const sl = own ? s.sl : price * (1 - (dir * cfg.slPct) / 100);
  if (!(Number.isFinite(sl) && dir * (price - sl) > 0)) return { error: own ? 'Prețul a trecut deja de banda opusă (stop loss-ul).' : 'Prețul a trecut deja de stop loss.' };
  // The band its way: a price already there has no room (with or without a take profit).
  if (!(dir * (s.tp - price) > 0)) return { error: 'Prețul a atins deja banda.' };
  if (cfg.afterBand) return { sl, tp: null };
  const tp = own ? s.tp : price * (1 + (dir * cfg.tpPct) / 100);
  if (!(dir * (tp - price) > 0)) return { error: 'Prețul a atins deja take profit-ul.' };
  if (!(tp > 0)) return { error: 'Take profit-ul ar fi la un preț sub zero.' };
  return { sl, tp };
}

/**
 * When the session a moment is in ends (UTC ms): a share's at 16:00 New York (13:00 on an early close: today's from the
 * market's state when known, else the NYSE's rules), a coin's at the next 00:00 UTC. `todayClose`: the market's close
 * today, in New York minutes, when the state says it.
 */
export function vwapSessionEnd(market: BotMarket, t: number, todayClose: number | null = null): number {
  if (market !== 'stock') return Math.floor(t / 86_400_000) * 86_400_000 + 86_400_000;
  const { day, dayStart } = nyClock(t);
  const close = todayClose ?? (earlyCloseDay(day) ? EARLY_CLOSE : REG_CLOSE);
  return nyToUtc(dayStart + close * 60_000);
}

/** The session a moment is in, as a key (a share's New York day, a coin's UTC day): a position of another one is past. */
export const vwapSessionKey = (market: BotMarket, t: number): string => (market === 'stock' ? nyClock(t).day : new Date(t).toISOString().slice(0, 10));

/** A share's regular session is on (09:30 to its close, New York): VWAP's signals come only then. */
export function inRegularSession(t: number, todayClose: number | null): boolean {
  const { day, min } = nyClock(t);
  const close = todayClose ?? (earlyCloseDay(day) ? EARLY_CLOSE : REG_CLOSE);
  return min >= REG_OPEN && min < close;
}
