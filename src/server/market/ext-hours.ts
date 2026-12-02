// FD-EXTHOURS (TD-EXTHOURS): a share's candles outside the regular session (pre-market 04:00 – open, after-hours close –
// 20:00 and, when a source gives it, the night 20:00 – 04:00, New York time), built from CNBC's bars. The regular
// session's candles stay Twelve Data's. As on TradingView, a candle never crosses a session's edge: each session's
// candles start at its own beginning (an hour's pre-market candles at 04:00, 05:00 … 09:00–09:30; after-hours at 16:00).
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { earlyCloseDay } from '../../shared/nyse.ts';

const NY = 'America/New_York';
const MIN = 60_000;
const DAY = 86_400_000;
/** New York minutes of the day. */
export const PRE_START = 4 * 60;
export const REG_OPEN = 9 * 60 + 30;
export const REG_CLOSE = 16 * 60;
/** The exchanges' only early close (the day after Thanksgiving, Christmas Eve…). */
export const EARLY_CLOSE = 13 * 60;
export const POST_END = 20 * 60;

/** A day's regular session, in New York minutes of the day. */
export interface Session {
  open: number;
  close: number;
}

const fmt = new Intl.DateTimeFormat('en-US', { timeZone: NY, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** New York's offset from UTC by the UTC hour (summer time changes on the hour). */
const offsets = new Map<number, number>();

/** New York's offset from UTC (ms) at an instant. */
export function nyOffset(t: number): number {
  const h = Math.floor(t / 3_600_000);
  let o = offsets.get(h);
  if (o === undefined) {
    const parts = fmt.formatToParts(h * 3_600_000);
    const v = (k: string) => Number(parts.find((p) => p.type === k)?.value);
    o = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour') % 24, v('minute')) - h * 3_600_000;
    if (offsets.size > 50_000) offsets.clear();
    offsets.set(h, o);
  }
  return o;
}

/** "2026-11-20" by a day's local start (thousands of bars a read share a few days). */
const dayNames = new Map<number, string>();

/** An instant in New York: its day ("2026-11-20"), the minute of that day and the day's start as a local stamp. */
export function nyClock(t: number): { day: string; min: number; dayStart: number } {
  const local = t + nyOffset(t);
  const dayStart = Math.floor(local / DAY) * DAY;
  let day = dayNames.get(dayStart);
  if (day === undefined) {
    day = new Date(dayStart).toISOString().slice(0, 10);
    if (dayNames.size > 20_000) dayNames.clear();
    dayNames.set(dayStart, day);
  }
  return { day, min: Math.floor((local - dayStart) / MIN), dayStart };
}

/** A New York local stamp (a day's start plus minutes, as if UTC) → UTC ms. */
export function nyToUtc(local: number): number {
  const first = local - nyOffset(local);
  return local - nyOffset(first);
}

/**
 * The session an instant falls in and where that session begins and ends (local stamps): the regular session
 * (`null`: Twelve Data's), pre-market, after-hours or the night (from 20:00 to 04:00 the next day).
 */
export function extSegment(t: number, sessionOf: (day: string) => Session): { start: number; end: number } | null {
  const { day, min, dayStart } = nyClock(t);
  if (min < PRE_START) return { start: dayStart - DAY + POST_END * MIN, end: dayStart + PRE_START * MIN };
  if (min >= POST_END) return { start: dayStart + POST_END * MIN, end: dayStart + DAY + PRE_START * MIN };
  const s = sessionOf(day);
  if (min < s.open) return { start: dayStart + PRE_START * MIN, end: dayStart + s.open * MIN };
  if (min >= s.close) return { start: dayStart + s.close * MIN, end: dayStart + POST_END * MIN };
  return null;
}

/** The candle of `tfMs` an instant outside the session belongs to (its start, UTC ms); null in the session. */
export function extBucket(t: number, tfMs: number, sessionOf: (day: string) => Session): number | null {
  const seg = extSegment(t, sessionOf);
  if (!seg) return null;
  const local = t + nyOffset(t);
  return nyToUtc(seg.start + Math.floor((local - seg.start) / tfMs) * tfMs);
}

/**
 * The regular sessions Twelve Data's candles show, by New York day: 09:30 to 16:00, or to 13:00 on a day whose last
 * candle starts before 13:00 (an early close). `today`, read from the market's state, wins for its day (its candles are
 * not all there yet).
 */
export function sessionsOf(regular: Candle[], today: { day: string; session: Session } | null): (day: string) => Session {
  const last = new Map<string, number>();
  for (const c of regular) {
    const { day, min } = nyClock(c.t);
    last.set(day, Math.max(last.get(day) ?? 0, min));
  }
  return (day) => {
    if (today && day === today.day) return today.session;
    const l = last.get(day);
    return { open: REG_OPEN, close: l !== undefined && l < EARLY_CLOSE ? EARLY_CLOSE : REG_CLOSE };
  };
}

/**
 * FIX-CNBCVOLUME (1 dec. 2026, the user: „repară și volumul CNBC cum ai propus”): CNBC's after-hours volumes are not the
 * trades' (AAPL's 16:00 bar of 30 Nov: 2,117 mil. against 25 mil. in the whole session; NVDA's: 14,240 mil. against
 * 154 mil.; 626 mil. at 13:00 on the early close of 27 Nov), so a bar from the session's close to 20:00 counts no
 * volume: no column in Volume, no weight in the VWAP. The pre-market's are plausible (about 0.4 mil. a day for AAPL)
 * and stay.
 */
export function afterHours(t: number, sessionOf: (day: string) => Session): boolean {
  const { day, min } = nyClock(t);
  return min < POST_END && min >= sessionOf(day).close;
}

/**
 * CNBC's bars, oldest first (any interval that divides `tfMs` and the sessions' edges: 1, 5 or 30 minutes), outside
 * the regular session → candles of `tfMs`, from `fromT` on. Open of the first bar, high and low of all, close of the
 * last, volumes summed (none after the close: FIX-CNBCVOLUME).
 */
export function extCandles(bars: Candle[], tfMs: number, sessionOf: (day: string) => Session, fromT: number): Candle[] {
  const out = new Map<number, Candle>();
  for (const b of bars) {
    if (b.t < fromT) continue;
    const t = extBucket(b.t, tfMs, sessionOf);
    if (t === null) continue;
    const v = afterHours(b.t, sessionOf) ? 0 : b.v;
    const c = out.get(t);
    if (c) {
      c.h = Math.max(c.h, b.h);
      c.l = Math.min(c.l, b.l);
      c.c = b.c;
      c.v += v;
    } else out.set(t, { t, o: b.o, h: b.h, l: b.l, c: b.c, v });
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

/**
 * FD-CNBCBARS: the regular sessions by the NYSE's rules (09:30–16:00, 13:00 on an early close); `today`, read from the
 * market's state, wins for its day.
 */
export function sessionsByRules(today: { day: string; session: Session } | null): (day: string) => Session {
  return (day) => (today && day === today.day ? today.session : { open: REG_OPEN, close: earlyCloseDay(day) ? EARLY_CLOSE : REG_CLOSE });
}

/**
 * FD-CNBCBARS: the start of the candle of `tfMs` an instant belongs to (UTC ms), as Twelve Data's and TradingView's: in
 * the regular session from its open (09:30, 10:30 … on 1h), outside it from its part's start (`extBucket`).
 */
export function candleStart(t: number, tfMs: number, sessionOf: (day: string) => Session): number {
  const ext = extBucket(t, tfMs, sessionOf);
  if (ext !== null) return ext;
  const { day, dayStart } = nyClock(t);
  const open = dayStart + sessionOf(day).open * MIN;
  const local = t + nyOffset(t);
  return nyToUtc(open + Math.floor((local - open) / tfMs) * tfMs);
}

/** FD-CNBCBARS: when a candle starting at `t` ends (UTC ms): after `tfMs`, or at its part's edge (16:00 for 15:30 on 1h). */
export function candleEnd(t: number, tfMs: number, sessionOf: (day: string) => Session): number {
  const seg = extSegment(t, sessionOf);
  const { day, dayStart } = nyClock(t);
  const edge = seg ? nyToUtc(seg.end) : nyToUtc(dayStart + sessionOf(day).close * MIN);
  return Math.min(t + tfMs, edge);
}

/**
 * FD-CNBCBARS: a share's candles of `tfMs` from CNBC's bars (1, 5 or 30 minutes, any mix that does not overlap, oldest
 * first), the regular session's and those outside it: open of the first bar, high and low of all, close of the last,
 * volumes summed; the after-hours' count none (FIX-CNBCVOLUME).
 */
export function cnbcCandles(bars: readonly Candle[], tfMs: number, sessionOf: (day: string) => Session): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  for (const b of bars) {
    const t = candleStart(b.t, tfMs, sessionOf);
    const v = afterHours(b.t, sessionOf) ? 0 : b.v;
    if (cur && cur.t === t) {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += v;
    } else {
      cur = { t, o: b.o, h: b.h, l: b.l, c: b.c, v };
      out.push(cur);
    }
  }
  return out;
}

/**
 * FIX-TDVOLUME (2 Dec 2026, the user: „bine, pune cnbc”): the regular session's candles keep Twelve Data's prices and
 * take CNBC's volume, the whole market's. Twelve Data's real-time US feed counts only the venues that need no licence,
 * „approximately 5% of total US trading volume” (its help page, in every plan; the whole market is a licence apart);
 * CNBC's, as TradingView's, all of it: ANT's 09:30 minute of 2 Dec had about 200 thousand at Twelve Data, 2.21 million at
 * CNBC. Next to CNBC's pre-market (FD-VWAPPRE) the pre-market weighed about a third of VWAP instead of 4.5%: 108.9 at
 * 13:50 against TradingView's 110.06 (CNBC's bars from 04:00: 110.06 too).
 *
 * A candle's volume: CNBC's bars starting in it, up to its session's close (the after-hours bars' volumes are not the
 * trades', FIX-CNBCVOLUME). From the first day CNBC's bars cover whole (its first bar at the open at the latest) on; a day
 * before keeps Twelve Data's (no day mixes the two). A candle CNBC has no bar of yet (the newest, until its bars are read
 * again): none. `bars` and `session` oldest first.
 */
export function withCnbcVolume(session: Candle[], bars: readonly Candle[], tfMs: number, sessionOf: (day: string) => Session): Candle[] {
  const first = bars[0];
  if (!first) return session;
  const f = nyClock(first.t);
  const covered = (day: string) => day > f.day || (day === f.day && f.min <= REG_OPEN);
  let i = 0;
  return session.map((c) => {
    const { day, dayStart } = nyClock(c.t);
    if (!covered(day)) return c;
    const end = Math.min(c.t + tfMs, nyToUtc(dayStart + sessionOf(day).close * MIN));
    while (i < bars.length && (bars[i] as Candle).t < c.t) i++;
    let v = 0;
    for (let j = i; j < bars.length && (bars[j] as Candle).t < end; j++) v += (bars[j] as Candle).v;
    return v === c.v ? c : { ...c, v };
  });
}

/** The regular session's candles with the extended ones between them; a time both have keeps the session's. */
export function withExtended(regular: Candle[], ext: Candle[]): Candle[] {
  const taken = new Set(regular.map((c) => c.t));
  return [...regular, ...ext.filter((c) => !taken.has(c.t))].sort((a, b) => a.t - b.t);
}

/**
 * The candle forming now outside the session, from the live price: the last one grows (high, low, close) while its
 * period lasts; a new period starts one, opened at the close before it. In the session, or with a stale price, nothing.
 */
export function withLivePrice(candles: Candle[], price: number, now: number, tfMs: number, sessionOf: (day: string) => Session): Candle[] {
  const t = extBucket(now, tfMs, sessionOf);
  const last = candles.at(-1);
  if (t === null || !last || !(price > 0)) return candles;
  if (last.t === t) return [...candles.slice(0, -1), { ...last, h: Math.max(last.h, price), l: Math.min(last.l, price), c: price }];
  if (last.t > t) return candles;
  return [...candles, { t, o: last.c, h: Math.max(last.c, price), l: Math.min(last.c, price), c: price, v: 0 }];
}

/** The CNBC interval whose bars make candles of a timeframe (it divides the timeframe and the sessions' 30-minute edges). */
export function extBaseInterval(tfMs: number): '1M' | '5M' | '30M' {
  if (tfMs < 5 * MIN) return '1M';
  if (tfMs < 30 * MIN) return '5M';
  return '30M';
}

/** FD-VWAPSIG: the NYSE's early closes (13:00), shared with the chart's [DE] VWAP (FD-VWAPIND). */
export { earlyCloseDay } from '../../shared/nyse.ts';

/**
 * FD-VWAPSIG: a share's bars (`min` long, CNBC's 1M) put together into `tfMin`-minute candles as the chart's are: the
 * regular session's from its open (09:30), the last one cut by the close; FD-VWAPPRE: the pre-market's from 04:00, the
 * last one cut by the open (09:00–09:30 on 1h).
 */
export function aggregateSession(bars: readonly Candle[], tfMin: number): Candle[] {
  if (tfMin <= 1) return [...bars];
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let key = '';
  for (const b of bars) {
    const { day, min, dayStart } = nyClock(b.t);
    const base = min < REG_OPEN ? PRE_START : REG_OPEN;
    const slot = Math.floor((min - base) / tfMin);
    const k = `${day}|${base}|${slot}`;
    if (k !== key || !cur) {
      if (cur) out.push(cur);
      cur = { t: nyToUtc(dayStart + (base + slot * tfMin) * MIN), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
      key = k;
    } else {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += b.v;
    }
  }
  if (cur) out.push(cur);
  return out;
}
