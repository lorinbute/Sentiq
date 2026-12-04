// FD-TRADEDAYS, TD-TRADEDAYS §1: the history's days. Each day of the period has its closed trades counted (how many,
// the sum taken from the budget, what was won, what was lost, the total); the open ones are summed apart. One
// computation for the site and the iOS app. Pure: the route gives the rates.
import { isUsdQuote } from '../../shared/bot.ts';
import { addDays, dayBounds, dayKey } from '../../shared/time.ts';
import type { TradeHistoryRow } from './trade-history.ts';

/** The trades of a day (or the open ones), in the history's `sumsCurrency`. */
export interface DaySums {
  /** Closed that day (open: still open), with or without a known result. */
  trades: number;
  /** With a result above 0 / below 0. */
  wins: number;
  losses: number;
  /** The results above 0, summed. */
  won: number;
  /** The results below 0, summed (0 or less). */
  lost: number;
  /** won + lost: the day's P&L. */
  net: number;
  /** The sums taken from the budget (the margin, without leverage; a share's cost), summed. */
  used: number;
  /** Trades whose sum is not known (or has no rate): counted, not in `used`. */
  usedUnknown: number;
  /** Trades without a result (or whose currency has no rate): counted, not in won / lost / net. */
  unknown: number;
}

/** A calendar day of the period, in the user's time zone. */
export interface TradeDay extends DaySums {
  /** YYYY-MM-DD. */
  day: string;
  /** The period's first day when it starts after its midnight (7z / 30z / 90z): when it starts; else null. */
  since: number | null;
}

/** A period never has more days than this (90 days and the day it starts in); a guard for the loop. */
const MAX_DAYS = 400;

export const emptySums = (): DaySums => ({ trades: 0, wins: 0, losses: 0, won: 0, lost: 0, net: 0, used: 0, usedUnknown: 0, unknown: 0 });

/** Money with no floating-point noise (a coin's results keep their decimals). */
const round8 = (v: number): number => Math.round(v * 1e8) / 1e8 || 0;

const rounded = <T extends DaySums>(s: T): T => ({ ...s, won: round8(s.won), lost: round8(s.lost), net: round8(s.net), used: round8(s.used) });

/** The currency the sums are in: the rows' own when they share one, else (USDT and USDC, an EUR share) USD. */
export function sumsCurrency(rows: readonly Pick<TradeHistoryRow, 'currency'>[], fallback = 'USD'): string {
  const all = new Set(rows.map((r) => r.currency.toUpperCase()));
  if (all.size === 0) return fallback;
  return all.size === 1 ? (rows[0] as Pick<TradeHistoryRow, 'currency'>).currency : 'USD';
}

/**
 * One unit of `from` in `to`: 1 for the same currency, and for a dollar or a stablecoin into USD; else the dollar rate
 * the route read (`usd`), when the sums are in USD; null: none.
 */
export function rateInto(to: string, usd: (currency: string) => number | null): (from: string) => number | null {
  return (from) => {
    if (from.toUpperCase() === to.toUpperCase()) return 1;
    if (to.toUpperCase() !== 'USD') return null;
    return isUsdQuote(from) ? 1 : usd(from.toUpperCase());
  };
}

/**
 * The sum a trade took from the budget: its margin (FIX-HISTAMOUNT); a share or a coin bought without leverage, when
 * the broker does not say: its quantity × its entry; null otherwise.
 */
export function usedOf(r: Pick<TradeHistoryRow, 'margin' | 'market' | 'qty' | 'entry' | 'leverage'>): number | null {
  if (r.margin !== null && Number.isFinite(r.margin) && r.margin > 0) return r.margin;
  const cash = r.market === 'stock' || r.market === 'crypto' || r.market === 'spot';
  if (!cash || (r.leverage !== null && r.leverage > 1) || r.qty === null || r.entry === null) return null;
  const v = Math.abs(r.qty) * r.entry;
  return Number.isFinite(v) && v > 0 ? v : null;
}

function add(s: DaySums, r: TradeHistoryRow, rate: (currency: string) => number | null): void {
  s.trades += 1;
  const k = rate(r.currency);
  if (r.pnl === null || !Number.isFinite(r.pnl) || k === null) s.unknown += 1;
  else {
    const v = r.pnl * k;
    if (v > 0) {
      s.wins += 1;
      s.won += v;
    } else if (v < 0) {
      s.losses += 1;
      s.lost += v;
    }
    s.net += v;
  }
  const used = usedOf(r);
  if (used === null || k === null) s.usedUnknown += 1;
  else s.used += used * k;
}

/** Every calendar day from `from`'s to `to`'s, oldest first, empty; the first one's `since` when it starts late. */
function periodDays(tz: string, from: number, to: number): Map<string, TradeDay> {
  const days = new Map<string, TradeDay>();
  const first = dayKey(from, tz);
  const last = dayKey(Math.max(from, to), tz);
  for (let d = first, n = 0; d <= last && n < MAX_DAYS; d = addDays(d, 1), n++) days.set(d, { day: d, since: null, ...emptySums() });
  const head = days.get(first);
  if (head && from > dayBounds(first, tz).start) head.since = from;
  return days;
}

/**
 * The period's days (every calendar day from `from` to `to` in `tz`, the oldest first, those without trades too) and
 * the open trades' sums (null: none). A closed trade counts on the day it closed; one outside the period is left out.
 * `rate(currency)`: one unit of a row's currency in the sums' currency (null: no rate).
 */
export function tradeDays(rows: readonly TradeHistoryRow[], o: { tz: string; from: number; to: number; rate: (currency: string) => number | null }): { days: TradeDay[]; open: DaySums | null } {
  const days = periodDays(o.tz, o.from, o.to);
  let open: DaySums | null = null;
  for (const r of rows) {
    if (r.open) {
      open ??= emptySums();
      add(open, r, o.rate);
      continue;
    }
    if (r.closedAt === null) continue;
    const day = days.get(dayKey(r.closedAt, o.tz));
    if (day) add(day, r, o.rate);
  }
  return { days: [...days.values()].map(rounded), open: open && rounded(open) };
}

/** One account's days for „Toate”: in its own sums' currency. */
export interface DaysPart {
  days: TradeDay[];
  open: DaySums | null;
  currency: string;
}

function addSums(into: DaySums, s: DaySums, k: number | null): void {
  into.trades += s.trades;
  if (k === null) {
    // No rate: its trades are counted, none of its sums.
    into.unknown += s.trades;
    into.usedUnknown += s.trades;
    return;
  }
  into.wins += s.wins;
  into.losses += s.losses;
  into.won += s.won * k;
  into.lost += s.lost * k;
  into.net += s.net * k;
  into.used += s.used * k;
  into.unknown += s.unknown;
  into.usedUnknown += s.usedUnknown;
}

/**
 * FD-TRADESALL: the accounts' days added up, day by day (the period's days from `from` to `to`): in their currency
 * when they share one, else in USD (`usd(currency)`: a currency's dollar rate; an account without one has its trades
 * counted, not summed).
 */
export function mergeDays(
  parts: readonly DaysPart[],
  o: { tz: string; from: number; to: number; usd: (currency: string) => number | null },
): { days: TradeDay[]; open: DaySums | null; currency: string } {
  // An account without trades in the period does not make the others' sums go into dollars.
  const currency = sumsCurrency(parts.filter((p) => p.open !== null || p.days.some((d) => d.trades > 0)));
  const rate = rateInto(currency, o.usd);
  const days = periodDays(o.tz, o.from, o.to);
  let open: DaySums | null = null;
  for (const p of parts) {
    const k = rate(p.currency);
    for (const d of p.days) {
      const into = days.get(d.day);
      if (into) addSums(into, d, k);
    }
    if (p.open) {
      open ??= emptySums();
      addSums(open, p.open, k);
    }
  }
  return { days: [...days.values()].map(rounded), open: open && rounded(open), currency };
}
