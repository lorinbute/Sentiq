import type { Candle } from './slingshot.ts';

/**
 * FD-AIADVICE §3: the chart's VWAP for the server (the chart's own is `src/web/indicators/vendor/standard/vwap.ts` with
 * oakscriptjs' `ta.vwap`, which the server does not have). The same rule, tested equal to the chart's on the same
 * candles (`vwap.test.ts`):
 *
 *   src   = hlc3
 *   vwap  = sum(volume * src) / sum(volume)                       since the anchor period's first candle
 *   stdev = sqrt(max(0, sum(volume * src^2) / sum(volume) - vwap^2))
 *   bands = vwap ± stdev × multiplier                             („Standard Deviation”, multiplier 1 by default)
 *
 * A period starts on the first candle, on a candle whose previous source is not a number, and where the anchor's
 * calendar key changes: the day (Session), the week from Monday (Week) or the month (Month), in the exchange's time
 * zone, at the session's start (the chart's `zoneOf`): coins in UTC from 00:00; US shares in
 * New York from the regular open, 09:30. A share's pre-market candles (04:00–09:30) stay in the period before, as on
 * the chart (its context has the regular session only): Monday's pre-market in last week's, a holiday's next morning
 * in the last trading day's. FD-VWAP235: a zone whose day starts the evening before (`eveningStartMin`: a share's 23/5
 * day, from 20:00 New York) counts a candle at or after that minute in the next date's period. No volume (an index): no
 * VWAP (NaN).
 */
export type VwapAnchor = 'Session' | 'Week' | 'Month';

/** The exchange's time zone and the minutes its regular session starts and ends (the chart's `zoneOf`). */
export interface VwapZone {
  timezone: string;
  sessionStartMin: number;
  /** A share's regular session ends at 16:00; around the clock, 24:00. */
  sessionEndMin: number;
  /** The minute VWAP's day starts (its anchor; the regular session's start when absent). */
  anchorStartMin?: number;
  /**
   * FD-VWAP235: the day starts the evening before, at this minute: a time at or after it is the next date's. The session is
   * the whole day, to an early close (13:00) on the NYSE's early-close days (`sessionStartMin` / `sessionEndMin` unused).
   */
  eveningStartMin?: number;
}
export const SHARE_ZONE: VwapZone = { timezone: 'America/New_York', sessionStartMin: 9 * 60 + 30, sessionEndMin: 16 * 60 };
/**
 * FD-VWAPPRE (2 Dec 2026): the VWAP strategy's share day started with the pre-market, 04:00 New York. FD-VWAP235 (5 Dec
 * 2026, the user: „urmează să se dea drumul la trading 23/5 începând cu 6 decembrie 2026. nu mai există pre și post. o
 * pauză de o oră pe zi. în rest este non stop. ignorăm conceptul de pre market și post market”): the exchanges' 23/5 day,
 * from 20:00 New York the evening before (the nightly pause 20:00–21:00; its first trades at 21:00, the night's trades
 * dated the next day) to 20:00. Before 6 Dec no source has the night: the day's first candle is the pre-market's, 04:00,
 * as before. The chart's standard VWAP and the AI's (`SHARE_ZONE`) keep the 09:30 open.
 */
export const SHARE_VWAP_ZONE: VwapZone = { timezone: 'America/New_York', sessionStartMin: 0, sessionEndMin: 20 * 60, eveningStartMin: 20 * 60 };
export const UTC_ZONE: VwapZone = { timezone: 'Etc/UTC', sessionStartMin: 0, sessionEndMin: 24 * 60 };

/** The minute of the day of a time in the time zone. */
export const minuteOf = (t: number, timezone: string): number => dayOf(t, timezone).min;

/** FD-VWAPIND: a time's date (YYYY-MM-DD) and minute of the day in the time zone. */
export function clockOf(t: number, timezone: string): { day: string; min: number } {
  const { y, m, d, min } = dayOf(t, timezone);
  return { day: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, min };
}

/** FD-VWAP235: how far a zone's day is ahead of the clock (ms): from its evening start on, the next date's. */
const eveningShift = (zone: VwapZone): number => (zone.eveningStartMin === undefined ? 0 : (24 * 60 - zone.eveningStartMin) * 60_000);

/** FD-VWAP235: the day (YYYY-MM-DD) a time's session is of: its date in the zone, the next one from the evening start. */
export function sessionDayOf(t: number, zone: VwapZone): string {
  return clockOf(t + eveningShift(zone), zone.timezone).day;
}

export interface VwapSeries {
  vwap: number[];
  upper: number[];
  lower: number[];
  /** The candle starts an anchor period. */
  periodStart: boolean[];
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function dayOf(t: number, timezone: string): { y: number; m: number; d: number; min: number } {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(timezone, f);
  }
  let y = 0;
  let m = 0;
  let d = 0;
  let min = 0;
  for (const p of f.formatToParts(t)) {
    if (p.type === 'year') y = Number(p.value);
    else if (p.type === 'month') m = Number(p.value);
    else if (p.type === 'day') d = Number(p.value);
    else if (p.type === 'hour') min += Number(p.value) * 60;
    else if (p.type === 'minute') min += Number(p.value);
  }
  return { y, m, d, min };
}

/** The anchor period's key of a candle's time (epoch ms) in the exchange's time zone, by its calendar date. */
export function anchorKey(t: number, anchor: VwapAnchor, timezone: string): number {
  const { y, m, d } = dayOf(t, timezone);
  if (anchor === 'Month') return y * 12 + (m - 1);
  const day = Date.UTC(y, m - 1, d) / 86_400_000;
  if (anchor === 'Session') return day;
  // The week from Monday: the day number of its Monday.
  return day - ((new Date(day * 86_400_000).getUTCDay() + 6) % 7);
}

/** A time on the weekday before `t`'s date in the time zone (Friday for a Monday). */
function previousWeekday(t: number, timezone: string): number {
  const { y, m, d } = dayOf(t, timezone);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const back = wd === 1 ? 3 : wd === 0 ? 2 : 1;
  // Noon UTC of that date: the same date in UTC and in New York.
  return Date.UTC(y, m - 1, d - back, 12);
}

export function vwapBands(candles: readonly Candle[], anchor: VwapAnchor, zone: VwapZone, mult = 1): VwapSeries {
  const n = candles.length;
  const vwap: number[] = [];
  const upper: number[] = [];
  const lower: number[] = [];
  const periodStart: boolean[] = [];
  let sumPV = Number.NaN;
  let sumV = Number.NaN;
  let sumPPV = Number.NaN;
  let prevKey = Number.NaN;
  let prevSrc = Number.NaN;
  for (let i = 0; i < n; i++) {
    const c = candles[i]!;
    const s = (c.h + c.l + c.c) / 3;
    const v = Number.isFinite(c.v) ? c.v : Number.NaN;
    // Before the session's start (a share's pre-market) the candle is in the period before: its key does not change
    // (the first candle's: the previous weekday's period, the session it follows). FD-VWAP235: a day from the evening
    // before counts its evening in the next date.
    const evening = zone.eveningStartMin !== undefined;
    const before = !evening && dayOf(c.t, zone.timezone).min < (zone.anchorStartMin ?? zone.sessionStartMin);
    const key = before ? (i > 0 ? prevKey : anchorKey(previousWeekday(c.t, zone.timezone), anchor, zone.timezone)) : anchorKey(c.t + eveningShift(zone), anchor, zone.timezone);
    const start = i === 0 || key !== prevKey || Number.isNaN(prevSrc);
    prevKey = key;
    prevSrc = s;
    periodStart.push(start);
    if (start) {
      sumPV = s * v;
      sumV = v;
      sumPPV = s * s * v;
    } else {
      sumPV += s * v;
      sumV += v;
      sumPPV += s * s * v;
    }
    const w = sumV === 0 ? Number.NaN : sumPV / sumV;
    const sd = Math.sqrt(Math.max(0, sumPPV / sumV - w * w));
    vwap.push(w);
    upper.push(w + mult * sd);
    lower.push(w - mult * sd);
  }
  return { vwap, upper, lower, periodStart };
}
