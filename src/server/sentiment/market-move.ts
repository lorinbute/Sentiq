// FD-MARKETMOVE: the stock market's own reaction in the stocks part of the index (and so in the day's). On the worst days
// of the year the news alone stayed near neutral (19 Nov 2026: S&P 500 −2,02%, stocks 53,8; 20 Nov: S&P 500 −2%,
// Nasdaq 100 −3,75%, stocks 40,6), because most of the day's stock news are company news (results, ratings).
//
// Each index's move since the previous close is measured in normal days: the median move of its 60 sessions before
// (S&P 500 ±0,51%, Nasdaq 100 ±0,85% in Nov 2026; the user: „o zi proastă pentru S&P 500 este −0,5”). Their mean, m,
// enters the stocks part as one more item, scored tanh(m / 4), with a share of the part that grows with how rare the move
// is, |m| / (|m| + 1,5): a normal day a little, a panic most of it. FIX-STOCKCLOSE (the user: „cum e scorul 50,2 pe
// acțiuni acum, când ziua de ieri a fost cea mai nasoală din ultimii 2 ani?”): after the close the reaction stays whole
// until the next session opens (nothing has traded since: the market is where it closed; it used to halve every 8 hours,
// so by Sunday a Friday crash weighed nothing). FIX-STOCKSHADOW: the session lives in the shadow of the one
// before: its move is from the higher of the previous close and the peak of the last days (their highs, or the close before
// them when the first opened lower; `SHADOW_DAYS`), so a rebound counts once it has won back the fall.
//
// The same for crypto (the user, after the stocks: „vreau un mecanism similar pentru crypto”), a market that never
// closes, so the move over the last 24 hours (the reaction lasts as long as the move is in that window), in the crypto
// part. FIX-CRYPTOMOVE (the user: „o creștere de 3% pe cripto e normal. O creștere de 5% devine interesant și o creștere
// de 10% deja e bine… trebuie să ții cont de cele din listele mele de urmărire”): the coins of the user's watch lists
// (none: BTC and ETH), each counting the same, their mean move against a normal day of ±3% for any coin, and only what
// goes beyond that normal day counts; and in the shadow of the last days (a bounce counts once it has won back the
// day's fall, see `cryptoAt`).
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { addDays, dayKey, zonedTimeToUtc } from '../../shared/time.ts';

const NY = 'America/New_York';
const HOUR = 3_600_000;

/** The indices the reaction reads (the two of the Today page's strip), each counting the same. */
export const MARKET_INDICES = [
  { id: '^SPX', name: 'S&P 500', etf: 'SPY' },
  { id: '^NDX', name: 'Nasdaq 100', etf: 'QQQ' },
] as const;

/**
 * FIX-EXTSCORE (the user: „scorul acțiunilor în zilele astea să fie recalculat, nu să aștepte deschiderea pieței; luni,
 * după 2 zile de piață închisă, să se repornească calculul”): an index does not trade outside its session, the ETF that
 * follows it does (pre-market 04:00, after-hours to 20:00 New York). Its move from its session's close moves the index the
 * same: the after-hours continue the session, the pre-market starts the next one.
 */
export interface ExtendedTape {
  /** The ETF's 30-minute bars (their start, end and close), the pre-market and the after-hours with the session. */
  bars: { start: number; end: number; close: number }[];
  /** Its live price outside the session (read at `at`). */
  quote: { price: number; at: number; session: 'pre' | 'post' } | null;
}

/**
 * `sessions`: the sessions a normal day is measured on (their median move), at least `minSessions` of them;
 * `scale`: the move (in normal days) whose score is tanh(1) = 0,76; `strength`: the move at which the reaction has half
 * of the stocks part.
 */
export const MARKET_RULES = { sessions: 60, minSessions: 20, scale: 4, strength: 1.5, cryptoNormalPct: 3 } as const;

/** FIX-CRYPTOMOVE: a crypto move up to this many normal days does not count (only what goes beyond it). */
export const CRYPTO_THRESHOLD = 1;

/**
 * FIX-SHADOW7: how far back the shadow of a fall reaches, in days: a move is measured from the highest price of these
 * days (before the last 24 hours, before the session in progress) when it is higher, so a fall weighs until it is won
 * back (the user: „aia 5% nu reprezintă nimic dintr-o scădere de 50%… recuperarea este mult mai grea”; „nu pot să vii
 * într-o zi cu 8 și în altă zi cu 66”). Two days (the day before only) let a crash vanish from the third day on, its
 * fall not won back (9 Nov 2026: S&P 500 +2,35% two sessions after −4,4%, still ~2% below, the stocks part 79,6).
 */
export const SHADOW_DAYS = 7;

/** One session of an index (New York day), from its daily bars. */
export interface MarketSession {
  day: string;
  /** 9:30 and 16:00 New York time (an early close is not known: until 16:00 the last price counts as live). */
  openAt: number;
  closeAt: number;
  prevClose: number;
  open: number;
  /** The close; for the session in progress, its last price. */
  close: number;
  /** A normal day's move (a fraction), from the sessions before; null with fewer than `minSessions`. */
  typical: number | null;
  /**
   * FIX-STOCKSHADOW, FIX-SHADOW7: the peak of the last `SHADOW_DAYS` days: their sessions' highs, or the close before the first when higher
   * (it opened lower); null without them.
   */
  peak: number | null;
}

export interface MarketSeries {
  id: string;
  name: string;
  sessions: MarketSession[];
  /** 30-minute bars that have ended (their end and close), for the past hours of a session; the newest last. */
  bars: { end: number; close: number }[];
  /** FIX-EXTSCORE: the ETF's prices outside the session. */
  ext?: ExtendedTape;
  /** FIX-EXTSCORE: the next session's normal day and peak (its pre-market, before the history has it). */
  next?: { typical: number | null; peak: number | null };
}

/**
 * BTC and ETH (FD-MARKETMOVE §crypto), each counting the same, from the admin's default exchange: the common index's
 * coins, and a user's without crypto in their watch lists (FIX-CRYPTOMOVE).
 */
export const CRYPTO_COINS = [
  { id: 'BTC', name: 'BTC', symbol: 'BTC/USDT' },
  { id: 'ETH', name: 'ETH', symbol: 'ETH/USDT' },
] as const;

/** The pair a coin's move is read on, at the admin's default exchange. */
export const coinPair = (coin: string): string => `${coin}/USDT`;

/** A coin's hourly candles (UTC; the newest may be the one forming): its move over 24 hours. */
export interface CryptoSeries {
  id: string;
  name: string;
  hours: Candle[];
}

/** What the reaction is read from: every index's sessions and bars; the coins' candles. */
export interface MarketTape {
  series: MarketSeries[];
  crypto?: CryptoSeries[];
  /** FIX-CRYPTOMOVE: coins the default exchange does not list against USDT (never in `crypto`). */
  unlisted?: string[];
  /** FIX-CRYPTOMOVE: `crypto` holds the user's watch-list coins, or BTC and ETH (the default). */
  cryptoFrom?: 'lists' | 'default';
}

export interface MarketIndexMove {
  id: string;
  name: string;
  /**
   * The move that counts, in percent: an index's, the mean of its move since the previous close and its move from the
   * last days' peak when that is higher (FIX-HALFSHADOW); a coin's from the higher of its price 24 hours ago and its peak
   * of the days before (FIX-CRYPTOMOVE, FIX-SHADOW7).
   */
  changePct: number;
  /** The plain move: an index's since the previous close, a coin's over the last 24 hours, in percent. */
  dayPct?: number;
  /** FIX-HALFSHADOW: an index's move from the peak of the last 7 days, when that is above the previous close. */
  peakPct?: number;
  /** A normal day's move, in percent. */
  typicalPct: number;
  /** changePct ÷ typicalPct: how many normal days. */
  z: number;
}

export interface MarketPoint {
  /** Which part it enters: the US stock market (a session) or crypto (the last 24 hours, never closed). */
  area: 'stocks' | 'crypto';
  /** The New York day of the session read; for crypto, the UTC day. */
  day: string;
  /** The session is still on (its last price; FIX-EXTSCORE: or the pre-market's, the after-hours'); otherwise its close, `closedAt`. */
  live: boolean;
  /** FIX-EXTSCORE: the price is the pre-market's (the session it starts) or the after-hours' (the session it continues). */
  session?: 'pre' | 'post';
  closedAt: number | null;
  indices: MarketIndexMove[];
  /** m: the indices' mean move in normal days. */
  move: number;
  /** FIX-CRYPTOMOVE: the normal days that do not count (crypto 1, stocks 0). */
  threshold: number;
  /** FIX-CRYPTOMOVE: the move beyond them, signed (stocks: `move`). */
  excess: number;
  /** FIX-CRYPTOMOVE (crypto): the coins are the user's watch lists', or BTC and ETH. */
  from?: 'lists' | 'default';
  /** tanh(excess / scale): the reaction's score, as a news item's (−1…+1). */
  sentiment: number;
  /** The reaction alone, on the index's 0–100 scale. */
  value: number;
  /** |excess| / (|excess| + strength). */
  strength: number;
  /** The freshness: 1 (FIX-STOCKCLOSE: also after the close, until the next session opens; crypto never closes). */
  decay: number;
  /** strength × decay: the reaction's share of the stocks part. */
  share: number;
}

/** Median of a non-empty list. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

/**
 * The sessions of an index from its daily bars (at New York midnight, oldest first): each with its previous close and
 * the median move of the `MARKET_RULES.sessions` before it. The last `keep` only.
 */
export function sessionsOf(daily: Candle[], keep = 400): MarketSession[] {
  const out: MarketSession[] = [];
  const moves: number[] = [];
  for (let k = 1; k < daily.length; k++) {
    const prev = daily[k - 1] as Candle;
    const cur = daily[k] as Candle;
    if (!(prev.c > 0) || !(cur.c > 0)) continue;
    if (k >= daily.length - keep) {
      const last = moves.slice(-MARKET_RULES.sessions);
      const day = dayKey(cur.t, NY);
      // FIX-SHADOW7: the highest of the sessions of the last `SHADOW_DAYS` days before this one (their highs), and the
      // close before the first of them (a fall that opened lower).
      let peak = 0;
      let j = k - 1;
      for (; j >= 0 && (daily[j] as Candle).t >= cur.t - SHADOW_DAYS * 86_400_000; j--) {
        const h = (daily[j] as Candle).h;
        if (h > peak) peak = h;
      }
      const before = daily[j]?.c ?? 0;
      if (before > peak) peak = before;
      out.push({
        day,
        openAt: zonedTimeToUtc(day, NY, 9, 30),
        closeAt: zonedTimeToUtc(day, NY, 16, 0),
        prevClose: prev.c,
        open: cur.o,
        close: cur.c,
        typical: last.length >= MARKET_RULES.minSessions ? median(last) : null,
        peak: peak > 0 ? peak : null,
      });
    }
    moves.push(Math.abs(cur.c / prev.c - 1));
  }
  return out;
}

/** The latest session that had opened by `t`. */
function sessionAt(sessions: MarketSession[], t: number): MarketSession | null {
  for (let i = sessions.length - 1; i >= 0; i--) if ((sessions[i] as MarketSession).openAt <= t) return sessions[i] as MarketSession;
  return null;
}

/**
 * The price of a session still on at `t`: the close of the last 30-minute bar ended by `t`; after the last bar, the live
 * price (`close`); before the first bar ended, the open. Without bars of the session, its last price.
 */
function priceAt(s: MarketSession, bars: MarketSeries['bars'], t: number): number {
  const mine = bars.filter((b) => b.end > s.openAt && b.end <= s.closeAt);
  const lastBar = mine.at(-1);
  if (!lastBar || t > lastBar.end) return s.close;
  let price = s.open;
  for (const b of mine) {
    if (b.end > t) break;
    price = b.close;
  }
  return price;
}

/** FIX-EXTSCORE: a price outside the session this long after it was read still counts as live. */
const EXT_LIVE_MS = 35 * 60_000;

/** One index read at `t`: the session measured, the price (the index's, or the ETF's move applied to it), live or not. */
interface Reading {
  x: MarketSeries;
  s: MarketSession;
  price: number;
  live: boolean;
  session?: 'pre' | 'post';
}

/**
 * FIX-EXTSCORE: the ETF's price after the session `s` closed, by `t`: its last 30-minute bar ended by then, or its live
 * quote when newer; moved onto the index from the ETF's own close of `s` (its bar ending at 16:00). Null without them
 * (an early close, no bars).
 */
function extendedAt(x: MarketSeries, s: MarketSession, t: number): { price: number; at: number; day: string; session: 'pre' | 'post' } | null {
  const e = x.ext;
  if (!e) return null;
  const ref = e.bars.find((b) => b.end === s.closeAt)?.close;
  if (!ref || !(ref > 0)) return null;
  let last: { price: number; at: number } | null = null;
  for (const b of e.bars) if (b.start >= s.closeAt && b.end <= t && b.close > 0) last = { price: b.close, at: b.end };
  const q = e.quote;
  if (q && q.at >= s.closeAt && q.at <= t && q.price > 0 && (!last || q.at >= last.at)) last = { price: q.price, at: q.at };
  if (!last) return null;
  const day = dayKey(last.at - 1, NY);
  return { price: s.close * (last.price / ref), at: last.at, day, session: day === s.day ? 'post' : 'pre' };
}

/** The session a pre-market starts: the history's once it has it, else made from the session before (FIX-EXTSCORE). */
function sessionOn(x: MarketSeries, before: MarketSession, day: string): MarketSession | null {
  const known = x.sessions.find((z) => z.day === day);
  if (known) return known;
  if (!x.next) return null;
  return { day, openAt: zonedTimeToUtc(day, NY, 9, 30), closeAt: zonedTimeToUtc(day, NY, 16, 0), prevClose: before.close, open: before.close, close: before.close, typical: x.next.typical, peak: x.next.peak };
}

/** An index at `t`: in its session, the session's price; after it, the ETF's after-hours or the next pre-market. */
function readingAt(x: MarketSeries, t: number): Reading | null {
  const s = sessionAt(x.sessions, t);
  if (!s) return null;
  if (t < s.closeAt) return { x, s, price: priceAt(s, x.bars, t), live: true };
  const e = extendedAt(x, s, t);
  if (!e) return { x, s, price: s.close, live: false };
  const live = t - e.at <= EXT_LIVE_MS;
  if (e.session === 'post') return { x, s, price: e.price, live, session: 'post' };
  const next = sessionOn(x, s, e.day);
  return next ? { x, s: next, price: e.price, live, session: 'pre' } : { x, s, price: s.close, live: false };
}

/**
 * The market's reaction at `t`, or null without data. Only the indices of the latest session (a source a day behind
 * would mix two days). `gamma`: the index's own (the same scale as the news). The latest session stays until the next one
 * opens (FIX-STOCKCLOSE); FIX-EXTSCORE: its after-hours move it, the next one's pre-market starts that one.
 */
export function marketAt(tape: MarketTape | null, t: number, p: { gamma: number }): MarketPoint | null {
  if (!tape) return null;
  const found = tape.series.map((x) => readingAt(x, t)).filter((r): r is Reading => r !== null && r.s.typical !== null && r.s.typical > 0 && r.s.prevClose > 0);
  if (found.length === 0) return null;
  const day = found.map((r) => r.s.day).sort().at(-1) as string;
  const used = found.filter((r) => r.s.day === day);
  const live = used.some((r) => r.live);
  const indices = used.map(({ x, s, price }) => {
    // FIX-STOCKSHADOW (the user, after the crypto: „acum fă la fel și pentru acțiuni, ziua precedentă să conteze pentru
    // scorul de azi”), FIX-HALFSHADOW (the user: „scorul la acțiuni este de 8,1… ridicol”, on a day of S&P 500 +4,1%
    // and Nasdaq 100 +6,4%, still −4,8% under the week's peak; the choice: „jumătate-jumătate”): the day's move and the
    // move from the peak of the last 7 days (FIX-SHADOW7) count the same, so a big rebound comes back towards neutral
    // and a small one after a crash stays low. Without a peak above the previous close, the day's move alone.
    const dayMove = price / s.prevClose - 1;
    const under = s.peak !== null && s.peak > s.prevClose;
    const fromPeak = under ? price / (s.peak as number) - 1 : dayMove;
    const change = (dayMove + fromPeak) / 2;
    return { id: x.id, name: x.name, changePct: change * 100, dayPct: dayMove * 100, ...(under ? { peakPct: fromPeak * 100 } : {}), typicalPct: (s.typical as number) * 100, z: change / (s.typical as number) };
  });
  const ext = used.find((r) => r.session)?.session;
  // A pre-market no longer live (its source silent): from the session it starts.
  const closedAt = live ? null : Math.max(...used.map((r) => (r.session === 'pre' ? r.s.openAt : r.s.closeAt)));
  // FIX-STOCKCLOSE: whole until the next session opens (no fading while nothing trades).
  const point = pointOf('stocks', day, closedAt, indices, 1, p);
  return ext ? { ...point, live, session: ext } : point;
}

/**
 * The reaction from its moves: their mean in normal days, what goes beyond `threshold` of them, the score, the strength
 * and (× freshness) the share.
 */
function pointOf(area: MarketPoint['area'], day: string, closedAt: number | null, indices: MarketIndexMove[], decay: number, p: { gamma: number }, threshold = 0): MarketPoint {
  const move = indices.reduce((a, i) => a + i.z, 0) / indices.length;
  // A move of exactly the threshold (3,00%) is within it, whatever the rounding of the division.
  const beyond = Math.abs(move) - threshold;
  const excess = beyond > 1e-9 ? Math.sign(move) * beyond : 0;
  const strength = Math.abs(excess) / (Math.abs(excess) + MARKET_RULES.strength);
  const sentiment = Math.tanh(excess / MARKET_RULES.scale);
  return {
    area,
    day,
    live: closedAt === null,
    closedAt,
    indices,
    move,
    threshold,
    excess,
    sentiment,
    value: 50 + 50 * Math.tanh(p.gamma * sentiment),
    strength,
    decay,
    share: strength * decay,
  };
}

/** A coin's price is the close of an hourly candle at most this old (stale candles: no reaction rather than an old one). */
const CRYPTO_STALE_MS = 2 * HOUR;

/** A coin's price at `t`: the newest candle's last price while it forms, else the close of the last candle ended by `t`. */
function coinPriceAt(hours: Candle[], t: number): number | null {
  const newest = hours.at(-1);
  if (newest && newest.t <= t && t < newest.t + HOUR) return newest.c > 0 ? newest.c : null;
  let ended: Candle | null = null;
  for (const h of hours) {
    if (h.t + HOUR > t) break;
    ended = h;
  }
  return ended && t - (ended.t + HOUR) <= CRYPTO_STALE_MS && ended.c > 0 ? ended.c : null;
}

/** FIX-CRYPTOMOVE: the highest close of the hourly candles that ended in (from, to]; null without one. */
function peakClose(hours: Candle[], from: number, to: number): number | null {
  let peak: number | null = null;
  for (const h of hours) {
    const end = h.t + HOUR;
    if (end > from && end <= to && h.c > 0 && (peak === null || h.c > peak)) peak = h.c;
  }
  return peak;
}

/**
 * FD-MARKETMOVE (crypto), FIX-CRYPTOMOVE: the tape's coins over the 24 hours before `t`, their mean move against a normal
 * day of ±3% (only what goes beyond it counts); null without data. Always "live". The day lives in the shadow of the
 * days before (the user: „ziua de astăzi trăiește în umbra zilei de ieri… și se vede asta pe prețul activelor”): a
 * coin's move is measured from the higher of its price 24 hours ago and its peak of the `SHADOW_DAYS` days before that,
 * so a bounce counts only once it has won back the fall (−50% then +5% is still −47,5%); a rise without a fall before it
 * is its move over 24 hours.
 */
export function cryptoAt(tape: MarketTape | null, t: number, p: { gamma: number }): MarketPoint | null {
  const indices: MarketIndexMove[] = [];
  const typical = MARKET_RULES.cryptoNormalPct / 100;
  for (const c of tape?.crypto ?? []) {
    const now = coinPriceAt(c.hours, t);
    const before = coinPriceAt(c.hours, t - 24 * HOUR);
    if (now === null || before === null) continue;
    const peak = peakClose(c.hours, t - SHADOW_DAYS * 24 * HOUR, t - 24 * HOUR);
    const from = peak !== null && peak > before ? peak : before;
    const change = now / from - 1;
    indices.push({ id: c.id, name: c.name, changePct: change * 100, dayPct: (now / before - 1) * 100, typicalPct: MARKET_RULES.cryptoNormalPct, z: change / typical });
  }
  if (!indices.length) return null;
  return { ...pointOf('crypto', dayKey(t, 'UTC'), null, indices, 1, p, CRYPTO_THRESHOLD), from: tape?.cryptoFrom ?? 'default' };
}

/** What the reaction needs from the index data (`IndexData`): the daily history, the 30-minute bars, the live quote. */
export interface MarketDeps {
  history(id: string): Promise<{ candles: Candle[] }>;
  intraday(id: string, tf: '30m', count: number): Promise<Candle[]>;
  quote(id: string): Promise<{ last: number | null; change: number | null }>;
  /** A coin's candles from the admin's default exchange (none: no crypto reaction). */
  crypto?: (symbol: string, tf: '1h', count: number) => Promise<Candle[]>;
  /** FIX-CRYPTOMOVE: the crypto coins of every user's watch lists (read besides BTC and ETH). */
  cryptoCoins?: () => Promise<string[]>;
  /** FIX-CRYPTOMOVE: the default exchange lists the pair (false: the coin is left out, never waited for). */
  listed?: (symbol: string) => Promise<boolean>;
  /**
   * FIX-EXTSCORE: an ETF's 30-minute bars with the pre-market and the after-hours, from a day on, and its live quote with
   * the session it is from (none: outside the session the index stays at its close).
   */
  extended?: (etf: string, fromDay: string) => Promise<{ bars: Candle[]; quote: { last: number | null; session?: string } | null }>;
  now: () => number;
}

/** FIX-EXTSCORE: the extended hours read back this many days (the history recomputed reaches 90). */
const EXT_DAYS = 100;
/** A Saturday or a Sunday (a New York day). */
const weekendDay = (day: string): boolean => {
  const d = new Date(`${day}T12:00:00Z`).getUTCDay();
  return d === 0 || d === 6;
};

/** FIX-EXTSCORE: the next session's normal day and peak, as if it had a bar at the last close. */
function nextOf(candles: Candle[]): MarketSeries['next'] {
  const last = candles.at(-1);
  if (!last) return undefined;
  let day = addDays(dayKey(last.t, NY), 1);
  while (weekendDay(day)) day = addDays(day, 1);
  const s = sessionsOf([...candles, { t: zonedTimeToUtc(day, NY), o: last.c, h: last.c, l: last.c, c: last.c, v: 0 }], 1).at(-1);
  return s ? { typical: s.typical, peak: s.peak } : undefined;
}

/** A tape is read again after this long (the quotes are kept 20 s, the bars 30 s, the history 5 min by `IndexData`). */
export const TAPE_TTL_MS = 20_000;
/** 30-minute bars of about a week (13 a session). */
const BARS = 13 * 6;
/** 9:30 New York time, from its midnight (the same on a DST day: the change is at 2:00). */
const OPEN_MS = (9 * 60 + 30) * 60_000;
/** A quote's previous close (last − change) is the history's last close within this (the change is rounded to 0,01). */
const SAME_CLOSE = 2e-4;

/** Hourly candles of 100 days (the history recomputed reaches 90, the news' retention). */
const CRYPTO_HOURS = 24 * 100;
/** FIX-CRYPTOMOVE: the coins read at once (up to 50 a user). */
const COIN_READS = 5;

/** An index's last good history is used this long when a read of it fails (the sources fail now and then). */
export const KEEP_HISTORY_MS = 15 * 60_000;

/**
 * Reads the tape for the index, at most once per `TAPE_TTL_MS`. A failed read of an index's history uses its last good
 * one for `KEEP_HISTORY_MS`, a failed read of its bars the last good bars (else the past hours of the day would all take
 * the last price and the day's chart would jump); after that the index is left out. Null when none has data (the
 * index then has no market part: it is not frozen, see `DailySentimentService.refreshZone`).
 */
export class MarketMoves {
  private readonly deps: MarketDeps;
  private kept: { tape: MarketTape | null; at: number } | null = null;
  private inflight: Promise<MarketTape | null> | null = null;
  /** Per index: the last history and bars read. */
  private readonly good = new Map<string, { candles: Candle[]; at: number; bars: Candle[] }>();
  /** Per coin: the last candles read. */
  private readonly goodCoins = new Map<string, { hours: Candle[]; at: number }>();

  constructor(deps: MarketDeps) {
    this.deps = deps;
  }

  tape(): Promise<MarketTape | null> {
    const k = this.kept;
    if (k && this.deps.now() - k.at < TAPE_TTL_MS) return Promise.resolve(k.tape);
    if (this.inflight) return this.inflight;
    this.inflight = this.read()
      .then((tape) => {
        this.kept = { tape, at: this.deps.now() };
        return tape;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  private async read(): Promise<MarketTape | null> {
    const now = this.deps.now();
    const today = dayKey(now, NY);
    const midnight = zonedTimeToUtc(today, NY);
    const series = await Promise.all(
      MARKET_INDICES.map(async ({ id, name, etf }): Promise<MarketSeries | null> => {
        const good = this.good.get(id);
        let candles: Candle[];
        try {
          candles = (await this.deps.history(id)).candles;
          if (candles.length === 0) throw new Error('no bars');
        } catch {
          if (!good || now - good.at >= KEEP_HISTORY_MS) return null;
          candles = good.candles;
        }
        const raw = await this.deps.intraday(id, '30m', BARS).catch(() => good?.bars ?? []);
        this.good.set(id, { candles, at: candles === good?.candles ? good.at : now, bars: raw.length ? raw : (good?.bars ?? []) });
        const q = await this.deps.quote(id).catch(() => null);
        const lastBar = candles.at(-1);
        if (q?.last && q.last > 0 && lastBar && lastBar.t < midnight && now >= midnight + OPEN_MS && q.change !== null && Math.abs((q.last - q.change) / lastBar.c - 1) < SAME_CLOSE) {
          // Today's session while the history has no bar of it yet (its read of the quote failed, or it is up to
          // 5 minutes old): the quote is measured from the history's last close, so it is today's.
          const first = raw.find((b) => b.t >= midnight + OPEN_MS);
          candles = [...candles, { t: midnight, o: first?.o ?? lastBar.c, h: q.last, l: q.last, c: q.last, v: 0 }];
        }
        const sessions = sessionsOf(candles);
        if (sessions.length === 0) return null;
        const last = sessions.at(-1) as MarketSession;
        // Today's session: its last price from the live quote (the history keeps today's bar up to 5 minutes).
        if (last.day === today && q?.last && q.last > 0) sessions[sessions.length - 1] = { ...last, close: q.last };
        const bars = raw.map((b) => ({ end: b.t + 30 * 60_000, close: b.c })).filter((b) => b.end <= now && b.close > 0);
        // FIX-EXTSCORE: the ETF outside the session (its bars and its live price), and the next session's normal day.
        const ext = this.deps.extended ? await this.deps.extended(etf, addDays(today, -EXT_DAYS)).catch(() => null) : null;
        const q2 = ext?.quote;
        const session: 'pre' | 'post' | null = q2?.session === 'pre' ? 'pre' : q2?.session === 'post' ? 'post' : null;
        const live = q2 && q2.last !== null && q2.last > 0 && session ? { price: q2.last, at: now, session } : null;
        return {
          id,
          name,
          sessions,
          bars,
          ...(ext ? { ext: { bars: ext.bars.map((b) => ({ start: b.t, end: b.t + 30 * 60_000, close: b.c })).filter((b) => b.end <= now && b.close > 0), quote: live } } : {}),
          next: nextOf(candles),
        };
      }),
    );
    const ok = series.filter((x): x is MarketSeries => x !== null);
    const { coins, unlisted } = await this.coins(now);
    return ok.length || coins.length ? { series: ok, crypto: coins, unlisted } : null;
  }

  /**
   * BTC and ETH and every user's watch-list coins (FIX-CRYPTOMOVE), a few at a time; a failed read uses the coin's last
   * good candles for `KEEP_HISTORY_MS`. A coin the exchange does not list is `unlisted` (left out, not waited for).
   */
  private async coins(now: number): Promise<{ coins: CryptoSeries[]; unlisted: string[] }> {
    const read = this.deps.crypto;
    if (!read) return { coins: [], unlisted: [] };
    const extra = await (this.deps.cryptoCoins?.() ?? Promise.resolve([])).catch(() => [] as string[]);
    const ids = [...new Set<string>([...CRYPTO_COINS.map((c) => c.id), ...extra])];
    const coins: CryptoSeries[] = [];
    const unlisted: string[] = [];
    for (let i = 0; i < ids.length; i += COIN_READS) {
      const got = await Promise.all(
        ids.slice(i, i + COIN_READS).map(async (id): Promise<CryptoSeries | 'unlisted' | null> => {
          const good = this.goodCoins.get(id);
          const symbol = coinPair(id);
          try {
            const hours = await read(symbol, '1h', CRYPTO_HOURS);
            if (hours.length === 0) throw new Error('no candles');
            this.goodCoins.set(id, { hours, at: now });
            return { id, name: id, hours };
          } catch {
            if (good && now - good.at < KEEP_HISTORY_MS) return { id, name: id, hours: good.hours };
            const listed = this.deps.listed ? await this.deps.listed(symbol).catch(() => true) : true;
            return listed ? null : 'unlisted';
          }
        }),
      );
      for (const [k, g] of got.entries()) {
        if (g === 'unlisted') unlisted.push(ids[i + k] as string);
        else if (g) coins.push(g);
      }
    }
    // The coins the users no longer watch: their candles are not kept.
    for (const id of [...this.goodCoins.keys()]) if (!ids.includes(id)) this.goodCoins.delete(id);
    return { coins, unlisted };
  }
}
