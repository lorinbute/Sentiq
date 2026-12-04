// FD-TRADEDAYS: what the history's days and the „Câștig zilnic” chart show, from the server's days (pure).
import type { TradeDay, TradeHistoryRow } from '../shared/api-types.ts';
import { DAY_MS, dayKey } from '../shared/time.ts';

/** A day of the chart: its P&L, the P&L summed since the period's start, its trades. */
export interface DayPoint {
  day: string;
  net: number;
  cum: number;
  trades: number;
  used: number;
  unknown: number;
  since: number | null;
}

export interface DayChart {
  points: DayPoint[];
  /** Days with trades whose total is above / below 0 (a day at 0, or with no known result, is neither). */
  winDays: number;
  lossDays: number;
  /** Days with at least one closed trade. */
  tradedDays: number;
  /** The period's total: its days summed. */
  total: number;
  /** The days with the highest and the lowest total (null: no day won / lost). */
  best: DayPoint | null;
  worst: DayPoint | null;
}

/** A day that counts as won or lost: one with trades whose result is known for at least one of them. */
const decided = (d: TradeDay) => d.trades > 0 && d.trades > d.unknown;

export function dayChart(days: readonly TradeDay[]): DayChart {
  let cum = 0;
  const points = days.map((d): DayPoint => {
    cum = Math.round((cum + d.net) * 1e8) / 1e8;
    return { day: d.day, net: d.net, cum, trades: d.trades, used: d.used, unknown: d.unknown, since: d.since };
  });
  const counted = days.filter(decided);
  const byNet = points.filter((p, i) => decided(days[i] as TradeDay));
  const best = byNet.reduce<DayPoint | null>((b, p) => (p.net > 0 && (!b || p.net > b.net) ? p : b), null);
  const worst = byNet.reduce<DayPoint | null>((w, p) => (p.net < 0 && (!w || p.net < w.net) ? p : w), null);
  return {
    points,
    winDays: counted.filter((d) => d.net > 0).length,
    lossDays: counted.filter((d) => d.net < 0).length,
    tradedDays: days.filter((d) => d.trades > 0).length,
    total: cum,
    best,
    worst,
  };
}

/** The chart is drawn for a period of several days with at least one closed trade (FD-TRADEDAYS §4). */
export const showsChart = (days: readonly TradeDay[] | undefined): days is TradeDay[] => !!days && days.length > 1 && days.some((d) => d.trades > 0);

/** The end of a scale over `v` (≥ 0): the next of 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × a power of ten (0 stays 0). */
export function niceCeil(v: number): number {
  if (!(v > 0) || !Number.isFinite(v)) return 0;
  const e = 10 ** Math.floor(Math.log10(v));
  const m = v / e;
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((x) => m <= x + 1e-9) ?? 10;
  return Math.round(step * e * 1e8) / 1e8;
}

/** The two scales: the trend's (its lowest and highest, 0 always in) and the bars' (symmetric around 0). */
export function chartScales(points: readonly DayPoint[]): { lo: number; hi: number; bar: number } {
  const cums = points.map((p) => p.cum);
  let hi = niceCeil(Math.max(0, ...cums));
  let lo = -niceCeil(-Math.min(0, ...cums));
  if (hi === 0 && lo === 0) hi = 1;
  if (lo === 0) lo = 0;
  const bar = niceCeil(Math.max(0, ...points.map((p) => Math.abs(p.net)))) || 1;
  return { lo, hi, bar };
}

/** A day key as a time to format (noon UTC: the same date in any zone the formatter is given as UTC). */
export const dayNoon = (day: string): number => Date.parse(`${day}T12:00:00Z`);

/** „Azi”, „Ieri”, or null: the word a day is called by. */
export function dayWord(day: string, tz: string, now = Date.now()): 'Azi' | 'Ieri' | null {
  return day === dayKey(now, tz) ? 'Azi' : day === dayKey(now - DAY_MS, tz) ? 'Ieri' : null;
}

/** One group of the history: the open trades, or a day's closed ones (the newest day first). */
export interface RowGroup<R> {
  /** 'open', or the day (YYYY-MM-DD). */
  key: string;
  rows: R[];
}

/**
 * The rows by group (FD-TRADEDAYS §2): the open ones first (wherever they are in the list: „Toate” sorts them by their
 * opening), then each day of a closing, the newest first, the rows keeping their order.
 */
export function dayGroups<R extends Pick<TradeHistoryRow, 'open' | 'closedAt' | 'openedAt'>>(rows: readonly R[], tz: string): RowGroup<R>[] {
  const open: R[] = [];
  const days = new Map<string, R[]>();
  for (const r of rows) {
    if (r.open) {
      open.push(r);
      continue;
    }
    const key = dayKey(r.closedAt ?? r.openedAt ?? 0, tz);
    const list = days.get(key);
    if (list) list.push(r);
    else days.set(key, [r]);
  }
  const out: RowGroup<R>[] = open.length ? [{ key: 'open', rows: open }] : [];
  for (const key of [...days.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))) out.push({ key, rows: days.get(key) as R[] });
  return out;
}
