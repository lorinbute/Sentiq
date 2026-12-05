// Stock market data (FD-SENTIQ §4, TD-SENTIQ §5): candles from Twelve Data (free key) or Nasdaq (no key),
// quotes / search / earnings / market status from Nasdaq, and a local budget for Twelve Data's free plan.
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { sessionDayOf, SHARE_VWAP_ZONE } from '../../shared/indicator/vwap.ts';
import { INDEX_TIMEFRAMES, isIndexId } from '../../shared/indices.ts';
import { tfSeconds, type Timeframe } from '../../shared/time.ts';
import type { Db } from '../db/database.ts';
import { HttpError, httpRequest } from '../net/http.ts';
import { CnbcClient, type CnbcQuote } from './cnbc.ts';
import { candleEnd, candleStart, cnbcCandles, EARLY_CLOSE, earlyCloseDay, extBaseInterval, extCandles, in235Night, nyClock, POST_END, PRE_START, REG_CLOSE, REG_OPEN, sessionsByRules, sessionsOf, withCnbcVolume, withExtended, withLivePrice } from './ext-hours.ts';
import { type CboeClient, IndexData, sourceOf } from './indices.ts';
import { MarketError, type CandlesResult } from './market.ts';
import { withStreamed, type YahooStream } from './yahoo-stream.ts';

export const STOCK_SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const NY = 'America/New_York';
/** Nasdaq's API answers browsers only. */
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

/** Twelve Data intervals for our timeframes (it has no 3m, 6h, 8h, 12h). */
export const TD_INTERVALS: Partial<Record<Timeframe, string>> = { '1m': '1min', '5m': '5min', '15m': '15min', '30m': '30min', '1h': '1h', '2h': '2h', '4h': '4h', '1d': '1day', '1w': '1week' };
/** Without a Twelve Data key only daily data exists (Nasdaq). */
export const NASDAQ_TIMEFRAMES: readonly Timeframe[] = ['1d', '1w'];

export function stockTimeframes(hasKey: boolean): Timeframe[] {
  return hasKey ? (Object.keys(TD_INTERVALS) as Timeframe[]) : [...NASDAQ_TIMEFRAMES];
}

// ---------------------------------------------------------------- company names

const NAME_SUFFIX =
  /(?:[\s,.\-–]+|^)(?:common stocks?|ordinary shares|american depositary shares|depositary shares|ads|class [a-c]|series [a-c]|inc|incorporated|corporation|corp|company|co|ltd|limited|plc|n\.?v|s\.?a|ag|se|holdings?|\(the\))\.?$/i;
/** First words that are ordinary words, never a company on their own ("General Motors" ≠ "General"). */
const PLAIN_FIRST = new Set(['general', 'american', 'united', 'first', 'national', 'international', 'advanced', 'applied', 'global', 'royal', 'southern', 'northern', 'western', 'eastern', 'digital', 'energy', 'super', 'micro', 'public', 'bank', 'home', 'target', 'texas', 'new', 'old', 'south', 'north', 'west', 'east', 'black', 'blue', 'green', 'red', 'white', 'golden', 'silver', 'great', 'pacific', 'atlantic', 'capital', 'citizens', 'state', 'standard']);
/** Second words that make the first one the name people use ("Palantir Technologies" → "Palantir"). */
const GENERIC_SECOND = new Set(['global', 'holdings', 'holding', 'group', 'technologies', 'technology', 'platforms', 'systems', 'industries', 'enterprises', 'brands', 'markets', 'communications', 'international', 'therapeutics', 'pharmaceuticals', 'financial', 'motors', 'networks', 'software', 'labs', 'entertainment', 'interactive', 'semiconductor', 'semiconductors', 'resources', 'energy', 'healthcare', 'health', 'bancorp', 'payments', 'airlines', 'robotics', 'biosciences', 'sciences', 'solutions', 'services', 'wholesale', 'motor']);

/** "Alphabet Inc. Class A Common Stock" → "Alphabet"; "The Walt Disney Company" → "Walt Disney". */
export function cleanCompanyName(name: string): string {
  let n = name.replace(/\s+/g, ' ').trim().replace(/^the\s+/i, '');
  for (let i = 0; i < 8; i++) {
    const next = n.replace(NAME_SUFFIX, '').replace(/[\s,.\-–]+$/, '').trim();
    if (next === n || next.length < 2) break;
    n = next;
  }
  return n;
}

/** Default news aliases of a stock (FD-SENTIQ §4.1): its clean name, plus the first word when that is the brand. */
export function defaultStockAliases(name: string | null | undefined): string[] {
  if (!name) return [];
  const clean = cleanCompanyName(name);
  const out = [clean];
  const words = clean.split(' ');
  const [first, second] = words;
  if (words.length === 2 && first && second && first.length >= 4 && !PLAIN_FIRST.has(first.toLowerCase()) && GENERIC_SECOND.has(second.toLowerCase())) out.push(first);
  const seen = new Set<string>();
  return out.filter((a) => a.length >= 3 && a.length <= 40 && !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
}

// ---------------------------------------------------------------- time zones

/** Offset (ms) of a time zone from UTC at an instant. */
function tzOffset(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(utcMs);
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(v('year'), v('month') - 1, v('day'), v('hour') % 24, v('minute'), v('second')) - Math.floor(utcMs / 1000) * 1000;
}

/** A wall-clock time in a zone (e.g. "2026-10-12 15:30:00" in New York) → UTC ms. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - tzOffset(guess, tz);
  // Near a DST change the first offset can be the other side's: correct once.
  t = guess - tzOffset(t, tz);
  return t;
}

const parseYmdHms = (s: string): [number, number, number, number, number, number] | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s.trim());
  return m ? [+m[1]!, +m[2]!, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)] : null;
};

/** Nasdaq numbers: "$340.97", "25,900,600", "+1.29%", "N/A". */
export function nasdaqNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/[$,%\s]/g, '');
  if (s === '' || s === 'N/A' || s === '--') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------- Twelve Data budget

/** A Twelve Data plan's limits (FD-TDPLAN): read from the key at `/api_usage`; `perDay` null = no daily limit. */
export interface TdPlan {
  /** basic, grow, pro, ultra, enterprise… as Twelve Data names it. */
  category: string;
  perMinute: number;
  perDay: number | null;
}

/** FD-YAHOOLIVE: the bars (oldest first) of the last `count` candles of `tfMs`: from the end back to the first of them. */
export function lastCandlesBars(bars: readonly Candle[], count: number, tfMs: number, sessionOf: (day: string) => { open: number; close: number }): Candle[] {
  const starts = new Set<number>();
  let i = bars.length;
  while (i > 0) {
    const t = candleStart((bars[i - 1] as Candle).t, tfMs, sessionOf);
    if (!starts.has(t)) {
      if (starts.size === count) break;
      starts.add(t);
    }
    i--;
  }
  return bars.slice(i);
}

/** FD-YAHOOLIVE: the candles a chart's every-second read gives (the one forming, the one before it closing, one more). */
export const LIVE_TAIL = 3;

/** FIX-CHARTFAST: a chart's live price (CNBC, free) is read again after this long. */
export const CHART_LIVE_MS = 4_500;
/** FIX-CHARTFAST: a chart's Twelve Data candles, once a new closed one should have come, are read again after this long. */
export const CHART_BAR_MS = 10_000;
/** FIX-BOTWATCH: how often a bot waiting for a bar reads its candles, at most (the user: „la fiecare 5 secunde maxim”). */
export const BOT_WATCH_MS = 5_000;
/** FIX-BOTWATCH: a symbol's reads a minute, at most, while its bar is awaited. */
export const BOT_READS_PER_MINUTE = 60_000 / BOT_WATCH_MS;

/** The job that reads the plan (FD-TDPLAN). */
export const TD_PLAN_JOB = 'twelvedata.plan';
/** FD-KEYIDLE: while its user uses Sentiq, a key's plan is read again once older than this. */
export const TD_PLAN_EVERY_MS = 6 * 3_600_000;

/** Where a key's day count and plan are kept: one pair per user since FD-TDKEYS (`td:usage` / `td:plan` before). */
export const tdUsageKey = (scope?: string) => (scope ? `td:usage:${scope}` : 'td:usage');
export const tdPlanKey = (scope?: string) => (scope ? `td:plan:${scope}` : 'td:plan');

/** The free plan's limits: what Sentiq assumes until the key's plan was read. */
export const TD_BASIC_PLAN: TdPlan = { category: 'basic', perMinute: 8, perDay: 800 };
/** The plan another instance read is picked up this often. */
const PLAN_RELOAD_MS = 5 * 60_000;

interface StoredPlan extends TdPlan {
  /** When it was read. */
  at: number;
  /** The last four characters of the key it was read for: a plan read for another key is ignored. */
  keyHint: string;
}

const parseStoredPlan = (raw: string | undefined): StoredPlan | null => {
  try {
    const v = JSON.parse(raw ?? '') as Partial<StoredPlan>;
    if (typeof v.perMinute !== 'number' || !(v.perMinute > 0) || (v.perDay !== null && !(typeof v.perDay === 'number' && v.perDay > 0))) return null;
    return { category: String(v.category ?? 'unknown'), perMinute: v.perMinute, perDay: v.perDay ?? null, at: Number(v.at) || 0, keyHint: String(v.keyHint ?? '') };
  } catch {
    return null;
  }
};

/**
 * Twelve Data credits: per minute and, on plans that have one, per day (UTC). The limits are the key's plan, read from
 * Twelve Data (FD-TDPLAN), the free plan's until then. The day's count and the plan are persisted: a restart does not
 * reset the day, and the Mac and Azure use the same plan. Since FD-TDKEYS each user's key has its own (`scope`).
 */
/** FIX-TDBOTS: who asks for credits: a bot (its candles and prices) or anything else (charts, Today, scanner, logos). */
export type TdWho = 'bot' | 'app';
/** FIX-TDBOTS: what a bot read in this long counts in the reserve kept for the bots. */
export const BOT_RESERVE_WINDOW_MS = 15 * 60_000;

export class CreditBudget {
  private minute: number[] = [];
  /** FIX-TDBOTS: the bots' reads of the last `BOT_RESERVE_WINDOW_MS` (one credit each), by what they read. */
  /** FIX-TDBOTS: what the bots read (a symbol and timeframe, a price), when, and its reads a minute (FIX-BOTWATCH). */
  private readonly botReads = new Map<string, { at: number; perMinute: number }>();
  private day = '';
  private used = 0;
  private readonly db: Db | null;
  private readonly now: () => number;
  private plan: StoredPlan | null = null;
  private readonly fixed: TdPlan | null;
  private planReadAt = 0;
  private planReading: Promise<void> | null = null;
  /** Where the day's count and the plan are kept (`market_cache`): `td:usage:<user>`, `td:plan:<user>`. */
  private readonly usageKey: string;
  private readonly planKey: string;

  /** `perMinute` / `perDay`: fixed limits (tests); otherwise the plan's. `scope`: whose key (a user id). */
  constructor(opts: { db?: Db | null; now?: () => number; perMinute?: number; perDay?: number | null; scope?: string } = {}) {
    this.db = opts.db ?? null;
    this.now = opts.now ?? Date.now;
    this.usageKey = tdUsageKey(opts.scope);
    this.planKey = tdPlanKey(opts.scope);
    this.fixed = opts.perMinute !== undefined || opts.perDay !== undefined ? { category: 'fixed', perMinute: opts.perMinute ?? 8, perDay: opts.perDay === undefined ? 800 : opts.perDay } : null;
    this.ready = this.load();
  }

  /** The limits in force. */
  get perMinute(): number {
    return (this.fixed ?? this.plan ?? TD_BASIC_PLAN).perMinute;
  }

  get perDay(): number | null {
    return (this.fixed ?? this.plan ?? TD_BASIC_PLAN).perDay;
  }

  /** Read once at start: the credits already used today (taken meanwhile are kept: the larger count wins), and the plan. */
  readonly ready: Promise<void>;
  private saving: Promise<void> = Promise.resolve();

  private async load(): Promise<void> {
    if (!this.db) return;
    try {
      const row = await this.db.get<{ value: string }>('SELECT value FROM market_cache WHERE [key] = ?', [this.usageKey]);
      if (row) {
        const v = JSON.parse(row.value) as { day: string; used: number };
        if (this.day === '' || this.day === v.day) {
          this.day = v.day;
          this.used = Math.max(this.used, v.used);
        }
      }
    } catch {
      // start fresh
    }
    await this.reloadPlan();
  }

  /** The plan as stored (by this instance or the other one). */
  private async reloadPlan(): Promise<void> {
    if (!this.db) return;
    this.planReadAt = this.now();
    try {
      const row = await this.db.get<{ value: string }>('SELECT value FROM market_cache WHERE [key] = ?', [this.planKey]);
      this.plan = parseStoredPlan(row?.value);
    } catch {
      // keep the last one
    }
  }

  /** Picks up, in the background, a plan the other instance read meanwhile. */
  private maybeReloadPlan(): void {
    if (!this.db || this.planReading || this.now() - this.planReadAt < PLAN_RELOAD_MS) return;
    this.planReading = this.reloadPlan().finally(() => (this.planReading = null));
  }

  /** The plan read for the key ending in `keyHint` (FD-TDPLAN): its limits apply from now on. */
  async setPlan(p: TdPlan, keyHint: string): Promise<void> {
    // After the first read: a read still under way would put the stored (older) plan back over this one.
    await this.ready;
    this.plan = { category: p.category, perMinute: p.perMinute, perDay: p.perDay, at: this.now(), keyHint };
    this.planReadAt = this.now();
    if (this.db) {
      await this.db.run(`UPDATE market_cache SET value = @v, fetched_at = @t WHERE [key] = @k; IF @@ROWCOUNT = 0 INSERT INTO market_cache([key], value, fetched_at) VALUES (@k, @v, @t)`, {
        k: this.planKey,
        v: JSON.stringify(this.plan),
        t: this.now(),
      });
    }
  }

  /** The key was removed or replaced: back to the free plan's limits until the new key's plan is read. */
  async clearPlan(): Promise<void> {
    await this.ready;
    this.plan = null;
    this.planReadAt = this.now();
    if (this.db) await this.db.run('DELETE FROM market_cache WHERE [key] = ?', [this.planKey]);
  }

  /** The stored plan, when it belongs to the key ending in `keyHint`. */
  planFor(keyHint: string): StoredPlan | null {
    return this.plan && this.plan.keyHint === keyHint ? this.plan : null;
  }

  /** Like `planFor`, read again from the database first (the other instance may have read it meanwhile). */
  async storedPlan(keyHint: string): Promise<StoredPlan | null> {
    await this.ready;
    await this.reloadPlan();
    return this.planFor(keyHint);
  }

  /** Resolves once the count was read and every write so far has finished (tests, shutdown). */
  async settled(): Promise<void> {
    await this.ready;
    await this.saving;
  }

  /** Writes the latest count, one write at a time (a slow one never overwrites a newer count). */
  private persist(): void {
    const db = this.db;
    if (!db) return;
    this.saving = this.saving
      .then(() =>
        db.run(`UPDATE market_cache SET value = @v, fetched_at = @t WHERE [key] = @k; IF @@ROWCOUNT = 0 INSERT INTO market_cache([key], value, fetched_at) VALUES (@k, @v, @t)`, {
          k: this.usageKey,
          v: JSON.stringify({ day: this.day, used: this.used }),
          t: this.now(),
        }),
      )
      .then(
        () => undefined,
        () => undefined,
      );
  }

  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  status(): { used: number; perDay: number | null; minuteUsed: number; perMinute: number; day: string; plan: { category: string; at: number | null; assumed: boolean } } {
    this.maybeReloadPlan();
    const now = this.now();
    const current = this.fixed ?? this.plan ?? TD_BASIC_PLAN;
    const plan = { category: current.category, at: this.plan && !this.fixed ? this.plan.at : null, assumed: !this.fixed && !this.plan };
    if (this.day !== this.today()) return { used: 0, perDay: this.perDay, minuteUsed: 0, perMinute: this.perMinute, day: this.today(), plan };
    return { used: this.used, perDay: this.perDay, minuteUsed: this.minute.filter((t) => now - t < 60_000).length, perMinute: this.perMinute, day: this.day, plan };
  }

  /**
   * FIX-TDBOTS: the credits of each minute kept for the bots: as many as the different things (symbol and timeframe, a
   * price) they read in the last 15 minutes, since they read them at the same moment (a candle's close). The rest may
   * use at least a quarter of the minute.
   */
  reserve(): number {
    const now = this.now();
    let sum = 0;
    for (const [k, r] of this.botReads) {
      if (now - r.at >= BOT_RESERVE_WINDOW_MS) this.botReads.delete(k);
      else sum += r.perMinute;
    }
    // FIX-BOTWATCH: a symbol a bot waits on reads up to every `BOT_WATCH_MS` (12 a minute), anything else once.
    return Math.min(sum, this.botCap());
  }

  /** FIX-BOTWATCH: the most of a minute the bots may keep (the rest, a quarter at least, stays for the charts). */
  botCap(): number {
    return this.perMinute - Math.max(1, Math.ceil(this.perMinute / 4));
  }

  /** FIX-TDBOTS: a bot read `what` (a symbol and timeframe, or a price): it counts in the reserve for 15 minutes. */
  noteBot(what: string, perMinute = 1): void {
    const prev = this.botReads.get(what);
    const now = this.now();
    this.botReads.delete(what);
    // The most it was read at lately (the watch's 12 a minute stay while its look reads the same once).
    this.botReads.set(what, { at: now, perMinute: Math.max(perMinute, prev && now - prev.at < BOT_RESERVE_WINDOW_MS ? prev.perMinute : 0) });
    while (this.botReads.size > 500) this.botReads.delete(this.botReads.keys().next().value as string);
  }

  /**
   * Takes credits, or throws with the moment they are available again. FIX-TDBOTS: a bot (`who` = 'bot') may use the
   * whole minute; anything else leaves the bots' reserve.
   */
  take(n = 1, who: TdWho = 'app'): void {
    this.maybeReloadPlan();
    const now = this.now();
    const today = this.today();
    if (this.day !== today) {
      this.day = today;
      this.used = 0;
    }
    this.minute = this.minute.filter((t) => now - t < 60_000);
    const perDay = this.perDay;
    if (perDay !== null && this.used + n > perDay) {
      const tomorrow = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10) + 1);
      throw new MarketError('EXCHANGE_ERROR', `limita zilnică Twelve Data (${perDay} cereri) a fost atinsă; revine la ${new Date(tomorrow).toISOString().slice(11, 16)} UTC`);
    }
    if (this.minute.length + n > this.perMinute) {
      const free = (this.minute[0] as number) + 60_000;
      throw new MarketError('EXCHANGE_ERROR', `limita Twelve Data de ${this.perMinute} cereri pe minut a fost atinsă; revine în ${Math.ceil((free - now) / 1000)} s`);
    }
    const kept = who === 'bot' ? 0 : this.reserve();
    if (kept > 0 && this.minute.length + n > this.perMinute - kept) {
      // The oldest credit whose freeing brings the use under the limit left to the rest.
      const free = (this.minute[Math.max(0, this.minute.length + n - (this.perMinute - kept) - 1)] as number) + 60_000;
      throw new MarketError('EXCHANGE_ERROR', `${kept} din cele ${this.perMinute} cereri Twelve Data pe minut sunt păstrate pentru boți; revine în ${Math.max(1, Math.ceil((free - now) / 1000))} s`);
    }
    for (let i = 0; i < n; i++) this.minute.push(now);
    this.used += n;
    this.persist();
  }

  /** Another key (FD-TDKEYS): its use starts from nothing, plus `spent` credits it already used (its check). */
  async reset(spent = 0): Promise<void> {
    // After the first read: it keeps the larger of the stored and the counted use, which would undo this.
    await this.ready;
    const now = this.now();
    this.day = this.today();
    this.used = spent;
    this.minute = Array.from({ length: spent }, () => now);
    this.persist();
  }

  /** The server told us we are over its limit: no more requests for the rest of this minute. */
  exhaustMinute(): void {
    const now = this.now();
    while (this.minute.length < this.perMinute) this.minute.push(now);
  }
}

// ---------------------------------------------------------------- clients

async function getJson(url: string, headers: Record<string, string>, what: string): Promise<unknown> {
  const r = await httpRequest(url, { headers, timeoutMs: 20_000 });
  if (r.status === 429) throw new MarketError('EXCHANGE_ERROR', `${what}: prea multe cereri`);
  if (r.status !== 200) throw new MarketError('EXCHANGE_ERROR', `${what}: HTTP ${r.status}`);
  try {
    return JSON.parse(r.body) as unknown;
  } catch {
    throw new MarketError('EXCHANGE_ERROR', `${what}: răspuns neașteptat`);
  }
}

export interface StockQuote {
  symbol: string;
  name: string | null;
  last: number | null;
  change: number | null;
  changePct: number | null;
  /** "Market Open", "Market Closed", "Pre-Market", "After-Hours" (as Nasdaq says it). */
  status: string | null;
  fetchedAt: number;
  /** An index's quote from a delayed source (Cboe, up to 15 minutes; FD-INDEXINTRA). */
  delayed?: boolean;
  /**
   * FD-EXTHOURS: which price `last` is (a share's, from CNBC): the regular session's, or the last one of the pre-market,
   * the after-hours or the night, with its change from the session's close. Absent: Nasdaq's quote (or an index's).
   */
  session?: QuoteSession;
}

/** FD-EXTHOURS: the session a share's live price is from. */
export type QuoteSession = 'pre' | 'regular' | 'post' | 'night';

/** FD-EXTHOURS: CNBC writes a share class with a dot (BRK.B), never a hyphen. */
export const cnbcSymbol = (sym: string): string => sym.replace(/-/g, '.');

const CNBC_STATUS: Record<string, string> = { REG_MKT: 'Market Open', PRE_MKT: 'Pre-Market', POST_MKT: 'After-Hours' };
const NASDAQ_STATUS: Record<MarketStatus['state'], string> = { open: 'Market Open', pre: 'Pre-Market', after: 'After-Hours', closed: 'Market Closed' };

/**
 * FD-EXTHOURS: a share's live quote from CNBC's: in the session its price and the day's change; outside it the last
 * price of the hours outside (pre-market, after-hours, the night) and its change from the session's close, when there
 * is one; otherwise the session's close. Null when CNBC does not know the symbol. `market`: the US market's state
 * (Nasdaq), which names the status when known.
 */
export function cnbcStockQuote(sym: string, q: CnbcQuote, now: number, market: MarketStatus | null): StockQuote | null {
  if (q.code !== 0 || q.last === null || !(q.last > 0)) return null;
  const ext = q.status !== 'REG_MKT' ? q.ext : null;
  const session: QuoteSession = !ext ? 'regular' : /PRE/i.test(ext.type) ? 'pre' : /POST|AFTER/i.test(ext.type) ? 'post' : 'night';
  return {
    symbol: sym,
    name: q.name,
    last: ext ? ext.last : q.last,
    change: ext ? ext.change : q.change,
    changePct: ext ? ext.changePct : q.changePct,
    status: market ? NASDAQ_STATUS[market.state] : (CNBC_STATUS[q.status ?? ''] ?? 'Market Closed'),
    fetchedAt: now,
    session,
  };
}

export interface StockSearchHit {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
}

export interface MarketStatus {
  /** open | pre | after | closed */
  state: 'open' | 'pre' | 'after' | 'closed';
  label: string;
  /** Next regular open / close, UTC ms. */
  opensAt: number | null;
  closesAt: number | null;
  fetchedAt: number;
}

export interface EarningsRow {
  symbol: string;
  name: string;
  /** pre | after | unknown */
  time: 'pre' | 'after' | 'unknown';
  quarter: string | null;
  epsForecast: string | null;
  lastYearEps: string | null;
}

const MONTHS: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

/** "Oct 13, 2026 09:30 AM ET" → UTC ms. */
export function parseNasdaqEt(s: unknown): number | null {
  const m = /^(\w{3}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) (AM|PM)/.exec(String(s ?? ''));
  if (!m) return null;
  const month = MONTHS[m[1] as string];
  if (!month) return null;
  let h = +m[4]! % 12;
  if (m[6] === 'PM') h += 12;
  return zonedToUtc(+m[3]!, month, +m[2]!, h, +m[5]!, 0, NY);
}

/** Nasdaq's asset classes: shares, funds and (for its own indices) index. */
export type NasdaqClass = 'stocks' | 'etf' | 'index';

export class NasdaqClient {
  private readonly headers = { 'User-Agent': BROWSER_UA, Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' };
  /** stocks / etf per symbol (the history endpoint needs the right asset class). */
  private readonly assetClass = new Map<string, NasdaqClass>();

  private async get(path: string): Promise<Record<string, unknown> | null> {
    const j = (await getJson(`https://api.nasdaq.com${path}`, this.headers, 'Nasdaq')) as { data?: unknown; status?: { rCode?: number } };
    return j && typeof j.data === 'object' && j.data !== null ? (j.data as Record<string, unknown>) : null;
  }

  /** `fixed`: the class is known (an index, FD-INDICES); otherwise stocks, then etf, remembered per symbol. */
  private async withClass<T>(sym: string, fn: (cls: NasdaqClass) => Promise<T | null>, fixed?: NasdaqClass): Promise<T | null> {
    if (fixed) return fn(fixed);
    const known = this.assetClass.get(sym);
    for (const cls of known ? [known] : (['stocks', 'etf'] as const)) {
      const r = await fn(cls);
      if (r !== null) {
        this.assetClass.set(sym, cls);
        return r;
      }
    }
    return null;
  }

  async quote(sym: string, now: number, cls?: NasdaqClass): Promise<StockQuote> {
    const d = await this.withClass(sym, (c) => this.get(`/api/quote/${encodeURIComponent(sym)}/info?assetclass=${c}`), cls);
    if (!d) throw new MarketError('UNKNOWN_SYMBOL', `${sym} nu e listat la Nasdaq / NYSE`);
    const p = (d.primaryData ?? {}) as Record<string, unknown>;
    return {
      symbol: sym,
      name: typeof d.companyName === 'string' ? d.companyName : null,
      last: nasdaqNumber(p.lastSalePrice),
      change: nasdaqNumber(p.netChange),
      changePct: nasdaqNumber(p.percentageChange),
      status: typeof d.marketStatus === 'string' ? d.marketStatus : null,
      fetchedAt: now,
    };
  }

  /** Daily bars between two dates (newest last); Nasdaq keeps about 10 years. */
  async daily(sym: string, fromDay: string, toDay: string, limit: number, cls?: NasdaqClass): Promise<Candle[]> {
    const d = await this.withClass(
      sym,
      async (c) => {
        const data = await this.get(`/api/quote/${encodeURIComponent(sym)}/historical?assetclass=${c}&fromdate=${fromDay}&todate=${toDay}&limit=${limit}`);
        const rows = (data?.tradesTable as { rows?: unknown[] } | undefined)?.rows;
        return Array.isArray(rows) ? rows : null;
      },
      cls,
    );
    if (!d) throw new MarketError('UNKNOWN_SYMBOL', `${sym} nu are istoric la Nasdaq`);
    const out: Candle[] = [];
    for (const r of d as Record<string, unknown>[]) {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(r.date ?? ''));
      const o = nasdaqNumber(r.open);
      const h = nasdaqNumber(r.high);
      const l = nasdaqNumber(r.low);
      const c = nasdaqNumber(r.close);
      if (!m || o === null || h === null || l === null || c === null) continue;
      out.push({ t: zonedToUtc(+m[3]!, +m[1]!, +m[2]!, 0, 0, 0, NY), o, h, l, c, v: nasdaqNumber(r.volume) ?? 0 });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  /** Today's minute prices → one daily bar (open, high, low, last), when the market traded today. */
  async today(sym: string, cls?: NasdaqClass): Promise<Candle | null> {
    const d = await this.withClass(sym, (c) => this.get(`/api/quote/${encodeURIComponent(sym)}/chart?assetclass=${c}`), cls);
    const pts = (d?.chart as { x?: number; y?: number }[] | undefined) ?? [];
    const prices = pts.map((p) => ({ t: Number(p.x), p: nasdaqNumber(p.y) })).filter((x): x is { t: number; p: number } => Number.isFinite(x.t) && x.p !== null);
    if (prices.length === 0) return null;
    // The x values are New York wall-clock times written as if they were UTC.
    const first = new Date(prices[0]!.t);
    const day = zonedToUtc(first.getUTCFullYear(), first.getUTCMonth() + 1, first.getUTCDate(), 0, 0, 0, NY);
    return { t: day, o: prices[0]!.p, h: Math.max(...prices.map((x) => x.p)), l: Math.min(...prices.map((x) => x.p)), c: prices.at(-1)!.p, v: 0 };
  }

  async search(q: string): Promise<StockSearchHit[]> {
    const j = (await getJson(`https://api.nasdaq.com/api/autocomplete/slookup/10?search=${encodeURIComponent(q)}`, this.headers, 'Nasdaq')) as { data?: unknown };
    return (Array.isArray(j.data) ? (j.data as Record<string, unknown>[]) : [])
      .filter((r) => typeof r.symbol === 'string' && STOCK_SYMBOL_RE.test(String(r.symbol)) && ['STOCKS', 'ETF'].includes(String(r.asset ?? 'STOCKS')))
      .map((r) => ({ symbol: String(r.symbol), name: String(r.name ?? r.symbol), exchange: String(r.exchange ?? ''), type: String(r.asset ?? 'STOCKS') === 'ETF' ? 'ETF' : 'Acțiune' }));
  }

  async marketStatus(now: number): Promise<MarketStatus> {
    const d = await this.get('/api/market-info');
    if (!d) throw new MarketError('EXCHANGE_ERROR', 'Nasdaq: starea pieței indisponibilă');
    const label = String(d.marketIndicator ?? '');
    const state: MarketStatus['state'] = /open/i.test(label) ? 'open' : /pre/i.test(label) ? 'pre' : /after/i.test(label) ? 'after' : 'closed';
    return { state, label, opensAt: parseNasdaqEt(d.marketOpeningTime), closesAt: parseNasdaqEt(d.marketClosingTime), fetchedAt: now };
  }

  /** FD-WATCHLISTS §3: the company's description, sector and industry; null when Nasdaq has none (a fund, "Unsupported Asset Class"). */
  async companyProfile(symbol: string): Promise<{ name: string | null; description: string | null; sector: string | null; industry: string | null } | null> {
    const d = await this.get(`/api/company/${encodeURIComponent(symbol)}/company-profile`);
    if (!d) return null;
    const v = (k: string) => {
      const x = (d[k] as { value?: unknown } | undefined)?.value;
      return typeof x === 'string' && x.trim() ? x.replace(/\s+/g, ' ').trim() : null;
    };
    return { name: v('CompanyName'), description: v('CompanyDescription'), sector: v('Sector'), industry: v('Industry') };
  }

  async earnings(day: string): Promise<EarningsRow[]> {
    const d = await this.get(`/api/calendar/earnings?date=${day}`);
    const rows = (d?.rows as Record<string, unknown>[] | undefined) ?? [];
    return rows
      .filter((r) => typeof r.symbol === 'string')
      .map((r) => {
        const t = String(r.time ?? '');
        return {
          symbol: String(r.symbol).toUpperCase(),
          name: String(r.name ?? r.symbol),
          time: t.includes('pre') ? 'pre' : t.includes('after') ? 'after' : 'unknown',
          quarter: typeof r.fiscalQuarterEnding === 'string' ? r.fiscalQuarterEnding : null,
          epsForecast: typeof r.epsForecast === 'string' && r.epsForecast.trim() ? r.epsForecast.trim() : null,
          lastYearEps: typeof r.lastYearEPS === 'string' && r.lastYearEPS.trim() ? r.lastYearEPS.trim() : null,
        };
      });
  }

  /** The Nasdaq-100 index. */
  async ndx(now: number): Promise<{ last: number | null; changePct: number | null; fetchedAt: number }> {
    const d = await this.get('/api/quote/NDX/info?assetclass=index');
    const p = (d?.primaryData ?? {}) as Record<string, unknown>;
    return { last: nasdaqNumber(p.lastSalePrice), changePct: nasdaqNumber(p.percentageChange), fetchedAt: now };
  }
}

export class TwelveDataClient {
  private readonly budget: CreditBudget;
  private readonly key: () => Promise<string | null>;
  constructor(key: () => Promise<string | null>, budget: CreditBudget) {
    this.key = key;
    this.budget = budget;
  }

  async hasKey(): Promise<boolean> {
    return Boolean(await this.key());
  }

  private async get(path: string, params: Record<string, string>, credits: number, keyOverride?: string, who: TdWho = 'app'): Promise<Record<string, unknown>> {
    const key = keyOverride ?? (await this.key());
    if (!key) throw new MarketError('UNSUPPORTED_TIMEFRAME', `Cheia ta Twelve Data lipsește (${TD_KEY_PLACE})`);
    // A user's budget is made on their first request (FD-TDKEYS): its stored plan and day count first.
    await this.budget.ready;
    if (credits > 0) this.budget.take(credits, who);
    const qs = new URLSearchParams({ ...params, apikey: key }).toString();
    let r;
    try {
      r = await httpRequest(`https://api.twelvedata.com${path}?${qs}`, { headers: { Accept: 'application/json' } });
    } catch (err) {
      throw new MarketError('EXCHANGE_ERROR', `Twelve Data: ${(err as HttpError).message}`);
    }
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(r.body) as Record<string, unknown>;
    } catch {
      throw new MarketError('EXCHANGE_ERROR', `Twelve Data: răspuns neașteptat (HTTP ${r.status})`);
    }
    if (j.status === 'error' || r.status !== 200) {
      const code = Number(j.code ?? r.status);
      const msg = String(j.message ?? `HTTP ${r.status}`).slice(0, 200);
      if (code === 429) {
        this.budget.exhaustMinute();
        throw new MarketError('EXCHANGE_ERROR', `Twelve Data: limita de cereri a fost atinsă (${msg})`);
      }
      if (code === 401 || code === 403) throw new MarketError('EXCHANGE_ERROR', `Twelve Data: cheia nu e validă sau planul nu include simbolul (${msg})`);
      if (code === 400 || code === 404) throw new MarketError('UNKNOWN_SYMBOL', `Twelve Data: ${msg}`);
      throw new MarketError('EXCHANGE_ERROR', `Twelve Data: ${msg}`);
    }
    return j;
  }

  /** FIX-LOGOBACKUP: the address of a company's logo picture (one credit); null when Twelve Data gives none. */
  async logo(sym: string): Promise<string | null> {
    const j = await this.get('/logo', { symbol: sym }, 1);
    return typeof j.url === 'string' && j.url ? j.url : null;
  }

  /** FIX-STOCKLIVE: the last trade's price now (one credit): the candle forming, which /time_series does not give. */
  async price(sym: string, who: TdWho = 'app'): Promise<number | null> {
    const j = await this.get('/price', { symbol: sym }, 1, undefined, who);
    return nasdaqNumber(j.price);
  }

  /**
   * `timezone`: FIX-FXTIME (the user: „15:59:00 left on a 5 minutes candle”): Twelve Data gives a pair's times in
   * Sydney's time without saying so (no `exchange_timezone`): read as New York's they were 16 hours ahead. Asked in
   * UTC, they are read in UTC.
   */
  async timeSeries(sym: string, interval: string, outputsize: number, timezone?: 'UTC', who: TdWho = 'app'): Promise<{ candles: Candle[]; exchange: string }> {
    const j = await this.get('/time_series', { symbol: sym, interval, outputsize: String(Math.min(5000, Math.max(1, outputsize))), order: 'ASC', ...(timezone ? { timezone } : {}) }, 1, undefined, who);
    const meta = (j.meta ?? {}) as Record<string, unknown>;
    const tz = timezone ?? (typeof meta.exchange_timezone === 'string' && meta.exchange_timezone ? meta.exchange_timezone : NY);
    const values = Array.isArray(j.values) ? (j.values as Record<string, unknown>[]) : [];
    const candles: Candle[] = [];
    for (const v of values) {
      const p = parseYmdHms(String(v.datetime ?? ''));
      const o = nasdaqNumber(v.open);
      const h = nasdaqNumber(v.high);
      const l = nasdaqNumber(v.low);
      const c = nasdaqNumber(v.close);
      if (!p || o === null || h === null || l === null || c === null) continue;
      candles.push({ t: zonedToUtc(...p, tz), o, h, l, c, v: nasdaqNumber(v.volume) ?? 0 });
    }
    return { candles: candles.sort((a, b) => a.t - b.t), exchange: String(meta.exchange ?? '') };
  }

  async search(q: string): Promise<StockSearchHit[]> {
    const j = await this.get('/symbol_search', { symbol: q, outputsize: '20' }, 0);
    return (Array.isArray(j.data) ? (j.data as Record<string, unknown>[]) : [])
      .filter((r) => String(r.country ?? '') === 'United States' && /Common Stock|ETF|Depositary/i.test(String(r.instrument_type ?? '')) && STOCK_SYMBOL_RE.test(String(r.symbol ?? '')))
      .map((r) => ({ symbol: String(r.symbol), name: String(r.instrument_name ?? r.symbol), exchange: String(r.exchange ?? ''), type: /ETF/i.test(String(r.instrument_type)) ? 'ETF' : 'Acțiune' }));
  }

  /**
   * The key's plan (FD-TDPLAN, one credit): `plan_limit` a minute and, only on plans that have one, `plan_daily_limit`.
   * `keyOverride`: a key not saved yet.
   */
  async plan(keyOverride?: string): Promise<TdPlan> {
    const j = await this.get('/api_usage', {}, 1, keyOverride);
    const perMinute = Number(j.plan_limit);
    if (!Number.isFinite(perMinute) || perMinute <= 0) throw new MarketError('EXCHANGE_ERROR', 'Twelve Data: răspuns neașteptat la citirea planului');
    const daily = j.plan_daily_limit === undefined || j.plan_daily_limit === null ? null : Number(j.plan_daily_limit);
    return { category: String(j.plan_category ?? 'unknown').toLowerCase(), perMinute, perDay: daily !== null && Number.isFinite(daily) && daily > 0 ? daily : null };
  }

  /** Checks a key before it is saved (one credit). */
  async verify(key: string): Promise<void> {
    const j = await this.get('/time_series', { symbol: 'AAPL', interval: '1day', outputsize: '1' }, 1, key);
    if (!Array.isArray(j.values)) throw new MarketError('EXCHANGE_ERROR', 'Twelve Data: răspuns neașteptat la verificarea cheii');
  }
}

// ---------------------------------------------------------------- StockData

/** Where each user puts their own Twelve Data key (FD-TDKEYS). */
export const TD_KEY_PLACE = 'Setări → Ale mele → Date pentru acțiuni';

/** One user's Twelve Data (FD-TDKEYS): their key's client and its credits. */
interface TdAccount {
  client: TwelveDataClient;
  budget: CreditBudget;
}

interface CacheEntry {
  candles: Candle[];
  fetchedAt: number;
  count: number;
  exchange: string;
  /**
   * Read outside the regular session (pre-market, after-hours, night, weekend, holiday): the sources give regular-hours
   * bars only, so nothing changes until the session opens again.
   */
  closedAt: boolean;
}

const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const SOURCE_NAME: Record<string, string> = { twelvedata: 'Twelve Data', nasdaq: 'Nasdaq', cboe: 'Cboe', cnbc: 'CNBC' };
/** FIX-TDBOTS: candle series kept in memory (each user's Twelve Data ones, Nasdaq's, the indices'). */
const CANDLE_CACHE_MAX = 400;
/** FD-VWAPSIG: how long a share's session bars (CNBC) are kept: under the Today page's minute. */
export const SESSION_BARS_MS = 50_000;

/** Known to be outside the regular session (an unknown state counts as open: the short TTL then applies). */
const outsideSession = (status: MarketStatus | null): boolean => status !== null && status.state !== 'open';
/**
 * FD-VWAP235: nothing new comes from CNBC: the market says closed, and it is not a 23/5 night (Nasdaq's state has no
 * night: its labels are open, pre-market, after-hours and closed; from 6 Dec 2026 the night trades).
 */
const quiet = (status: MarketStatus | null, now: number): boolean => status?.state === 'closed' && !in235Night(now);

/**
 * FIX-SESSIONOPEN: the state by the clock: inside the regular session Nasdaq announced (its open to its close, the same
 * day) the market is open, whatever a "pre" read a minute before (or a late one) says; in the hour after the close
 * it announced, it is no longer. Without both times (a weekend's), the state read.
 */
export function statusByClock(s: MarketStatus, now: number): MarketStatus {
  if (s.opensAt === null || s.closesAt === null || !(s.closesAt > s.opensAt) || s.closesAt - s.opensAt > 86_400_000) return s;
  if (s.state !== 'open' && now >= s.opensAt && now < s.closesAt) return { ...s, state: 'open', label: 'Market Open' };
  // Within an hour of it: a close long past is no read of today's session (it would be another day's times).
  if (s.state === 'open' && now >= s.closesAt && now - s.closesAt < 3_600_000) return { ...s, state: 'after', label: 'After-Hours' };
  return s;
}

/** Weekly bars (weeks starting Monday, New York time) from daily ones. */
export function weeklyFromDaily(days: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const d of days) {
    const local = new Date(d.t + tzOffset(d.t, NY));
    const dow = (local.getUTCDay() + 6) % 7; // Monday = 0
    const monday = zonedToUtc(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate() - dow, 0, 0, 0, NY);
    const last = out.at(-1);
    if (last && last.t === monday) {
      last.h = Math.max(last.h, d.h);
      last.l = Math.min(last.l, d.l);
      last.c = d.c;
      last.v += d.v;
    } else out.push({ t: monday, o: d.o, h: d.h, l: d.l, c: d.c, v: d.v });
  }
  return out;
}

/**
 * Stocks and indices. Nasdaq (daily, quotes, search) and the indices' sources are free and common; Twelve Data (1m – 4h,
 * and the daily too with a key) is each user's own since FD-TDKEYS: their key, their credits, their candles.
 */
export class StockData {
  readonly nasdaq: NasdaqClient;
  /** US indices (FD-INDICES): an id with "^" in front is served from here. */
  readonly indices: IndexData;
  private readonly cache = new Map<string, CacheEntry>();
  /** FIX-STOCKLIVE: each user's live price of a share (one credit), kept 25 s. */
  private readonly livePrices = new Map<string, { price: number; at: number }>();
  /** FIX-STOCKLIVE: the candles Twelve Data has not published yet, built from the live prices read, by the cache key. */
  private readonly liveBars = new Map<string, Candle[]>();
  /** FD-YAHOOLIVE: Yahoo's price stream (the server's; none in the tests): a chart's minutes CNBC has not published. */
  private readonly yahoo: YahooStream | null;
  /** FD-YAHOOLIVE: whether each user has a key, for the every-second read. */
  private readonly keyKept = new Map<number, { has: boolean; at: number }>();
  /** FD-CNBCBARS: by share, the minutes CNBC has not published yet, from the live price (a chart's reads). */
  private readonly liveMinutes = new Map<string, Candle[]>();
  private readonly inflight = new Map<string, Promise<CandlesResult>>();
  private readonly quotes = new Map<string, StockQuote>();
  /** FD-EXTHOURS: shares' quotes and bars outside the session (CNBC, free). */
  private readonly cnbc: CnbcClient;
  /** FD-EXTHOURS: CNBC's bars of a share by symbol and interval: every hour of the days read, kept and topped up. */
  private readonly extBars = new Map<string, { fromDay: string; bars: Candle[]; fetchedAt: number }>();
  /** FD-EXTHOURS: when CNBC last failed for a symbol and interval (asked again after a minute). */
  private readonly extFailed = new Map<string, number>();
  /** FD-VWAPSIG: each share's 1-minute regular bars of its last two sessions (CNBC), for everyone, and when they were read. */
  private readonly sessionCache = new Map<string, { bars: Candle[]; at: number }>();
  private readonly sessionInflight = new Map<string, Promise<Candle[]>>();
  private readonly extInflight = new Map<string, Promise<Candle[] | null>>();
  private readonly sparks = new Map<string, { symbol: string; closes: number[]; fetchedAt: number }>();
  private readonly accounts = new Map<number, TdAccount>();
  private status: MarketStatus | null = null;
  private readonly db: Db | null;
  private readonly now: () => number;
  private readonly key: (userId: number) => Promise<string | null>;
  private readonly fixedBudget: CreditBudget | null;

  /** `key`: a user's Twelve Data key; `budget`: one budget for every user (tests), else each user's own. */
  constructor(opts: { db?: Db | null; key: (userId: number) => Promise<string | null>; now?: () => number; nasdaq?: NasdaqClient; budget?: CreditBudget; cboe?: CboeClient; cnbc?: CnbcClient; yahoo?: YahooStream | null }) {
    this.db = opts.db ?? null;
    this.yahoo = opts.yahoo ?? null;
    this.now = opts.now ?? Date.now;
    this.fixedBudget = opts.budget ?? null;
    this.nasdaq = opts.nasdaq ?? new NasdaqClient();
    this.key = opts.key;
    this.cnbc = opts.cnbc ?? new CnbcClient();
    this.indices = new IndexData({ nasdaq: this.nasdaq, cboe: opts.cboe, cnbc: this.cnbc, now: this.now, status: () => this.confirmedStatus() });
  }

  private account(userId: number): TdAccount {
    let a = this.accounts.get(userId);
    if (!a) {
      const budget = this.fixedBudget ?? new CreditBudget({ db: this.db, now: this.now, scope: String(userId) });
      a = { budget, client: new TwelveDataClient(() => this.key(userId), budget) };
      this.accounts.set(userId, a);
    }
    return a;
  }

  /** The user's Twelve Data client (their key). */
  td(userId: number): TwelveDataClient {
    return this.account(userId).client;
  }

  /** The credits of the user's key. */
  budget(userId: number): CreditBudget {
    return this.account(userId).budget;
  }

  hasKey(userId: number): Promise<boolean> {
    return this.td(userId).hasKey();
  }

  /**
   * FIX-LOGOBACKUP: Twelve Data's logo address for a share TradingView has no logo for, with the user's key (one credit);
   * null without a key or when Twelve Data has none.
   */
  async logoUrl(sym: string, userId: number): Promise<string | null> {
    if (!(await this.hasKey(userId))) return null;
    try {
      return await this.td(userId).logo(sym);
    } catch (err) {
      if (err instanceof MarketError && err.code === 'UNKNOWN_SYMBOL') return null;
      throw err;
    }
  }

  /** The user was deleted: their credits' state and their candles leave memory. */
  forget(userId: number): void {
    this.accounts.delete(userId);
    for (const k of this.cache.keys()) if (k.startsWith(`td|${userId}|`)) this.cache.delete(k);
  }

  /**
   * US market state, re-read at most every 5 minutes. FIX-SESSIONOPEN (the user: a share's chart opened before the
   * session „nu se mai actualizează deloc dacă începe sesiunea”): the open / close Nasdaq announced, once passed, counts
   * at once (the state by the clock), and the state is re-read every 20 s until Nasdaq says so too: a "pre" read at
   * 9:29 no longer keeps the candles of before the open (and no live candle) until 9:34.
   */
  async marketStatus(): Promise<MarketStatus | null> {
    const now = this.now();
    const kept = this.status;
    // The clock and Nasdaq disagree (the session began or ended since): asked again soon, until Nasdaq says so too.
    const due = kept !== null && statusByClock(kept, now).state !== kept.state;
    if (kept && now - kept.fetchedAt < (due ? 20_000 : 5 * 60_000)) return statusByClock(kept, now);
    try {
      this.status = await this.nasdaq.marketStatus(now);
    } catch {
      // keep the last known state
    }
    return this.status && statusByClock(this.status, now);
  }

  /** The market state, only when Nasdaq confirmed it in the last 15 minutes (else null: unknown). */
  async confirmedStatus(): Promise<MarketStatus | null> {
    const last = await this.marketStatus();
    return last && this.now() - last.fetchedAt < 15 * 60_000 ? last : null;
  }

  /** A share's timeframes for the user: 1m – 1w with their Twelve Data key, 1d and 1w (Nasdaq) without. */
  async timeframes(userId: number): Promise<Timeframe[]> {
    return stockTimeframes(await this.hasKey(userId));
  }

  /**
   * Reads the user's Twelve Data key's plan and applies its limits (FD-TDPLAN): after a key is saved, on request and,
   * while the user uses Sentiq, every 6 hours (FD-KEYIDLE). Without a key, the plan is forgotten. A failed read keeps
   * the last plan (and throws). `olderThanMs`: only when the plan stored for this key is older than that (else null).
   */
  async refreshPlan(userId: number, key: string | null = null, olderThanMs?: number): Promise<TdPlan | null> {
    const k = key ?? (await this.key(userId));
    const { client, budget } = this.account(userId);
    if (!k) {
      await budget.clearPlan();
      return null;
    }
    if (olderThanMs !== undefined) {
      const stored = await budget.storedPlan(k.slice(-4));
      if (stored && this.now() - stored.at < olderThanMs) return null;
    }
    const p = await client.plan(k);
    await budget.setPlan(p, k.slice(-4));
    return p;
  }

  /** The timeframes of one symbol for the user: an index's (FD-INDEXINTRA, no key needed), a share's by their key. */
  async timeframesFor(sym: string, userId: number): Promise<Timeframe[]> {
    return isIndexId(sym) ? [...INDEX_TIMEFRAMES] : this.timeframes(userId);
  }

  /**
   * How long candles stay fresh: shorter for short timeframes; read outside the session, until it opens again (the
   * state is re-read every 5 minutes, so the first bars of a new session come at most that late).
   */
  private fresh(tf: Timeframe, entry: CacheEntry, status: MarketStatus | null, now: number, maxAge?: number): boolean {
    // FIX-STOCKLIVE: Twelve Data publishes a candle once it has closed (about a minute late): its candles kept a minute,
    // the forming one built from the live price (`liveCandles`), read every 30 s. FIX-BOTWATCH, FIX-CHARTFAST: shorter
    // when asked (a bot waiting for a bar, a chart), never while the market is closed (nothing new comes).
    const base = tfSeconds(tf) <= 3600 ? 60_000 : tfSeconds(tf) <= 4 * 3600 ? 5 * 60_000 : 15 * 60_000;
    if (now - entry.fetchedAt < Math.min(base, maxAge ?? base)) return true;
    return entry.closedAt && outsideSession(status);
  }

  /** `maxAge` (FIX-BOTWATCH, a bot's watch): the kept candles of Twelve Data at most this old while its market trades. */
  async candles(symbol: string, tf: Timeframe, count: number, userId: number, live = false, who: TdWho = 'app', maxAge?: number): Promise<CandlesResult> {
    const sym = symbol.toUpperCase();
    if (isIndexId(sym)) return this.indexCandles(sym, tf, count);
    if (!STOCK_SYMBOL_RE.test(sym)) throw new MarketError('UNKNOWN_SYMBOL', `Simbol invalid: ${symbol}`);
    const hasKey = await this.hasKey(userId);
    const useTd = hasKey && TD_INTERVALS[tf] !== undefined;
    if (!useTd && !NASDAQ_TIMEFRAMES.includes(tf)) {
      throw new MarketError(
        'UNSUPPORTED_TIMEFRAME',
        hasKey
          ? `Timeframe-ul ${tf} nu există la Twelve Data (alege 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d sau 1w)`
          : `Timeframe-ul ${tf} are nevoie de cheia ta Twelve Data (${TD_KEY_PLACE}; planul gratuit ajunge); fără ea sunt disponibile 1d și 1w`,
      );
    }
    // Twelve Data's candles are the user's (bought with their key); Nasdaq's are everyone's.
    const key = useTd ? `td|${userId}|${sym}|${tf}` : `nq|${sym}|${tf}`;
    // FD-CNBCBARS: a share's intraday candles from CNBC (everyone's, free); Twelve Data's only when CNBC has none.
    if (useTd && tfSeconds(tf) < 86_400) {
      const flight = `cn|${sym}|${tf}|${count}${live ? '|live' : ''}${who === 'bot' ? '|bot' : ''}`;
      const pending = this.inflight.get(flight);
      if (pending) return pending;
      const p = this.cnbcIntraday(sym, tf, count, live, maxAge)
        .then(async (r) => {
          if ('ok' in r) return r.ok;
          try {
            return await this.tdCandles(sym, tf, count, key, userId, live, who, maxAge);
          } catch (err) {
            // Twelve Data refuses too: CNBC's candles read before, with a note.
            if (r.kept) return r.kept;
            throw err;
          }
        })
        .catch((err: unknown) => this.withSuggestions(sym, err, userId))
        .finally(() => this.inflight.delete(flight));
      this.inflight.set(flight, p);
      return p;
    }
    // FIX-TDBOTS: a bot's read counts in the bots' reserve and never waits on another's (that one may be refused).
    if (useTd && who === 'bot') this.budget(userId).noteBot(`${sym}|${tf}`, maxAge !== undefined ? BOT_READS_PER_MINUTE : 1);
    // A chart's read (with the candles built from the live price) apart from a bot's or the scanner's.
    const flight = `${live ? `${key}|live` : key}${who === 'bot' ? '|bot' : ''}`;
    const pending = this.inflight.get(flight);
    if (pending) return pending;
    const p = this.load(sym, tf, count, key, useTd ? 'td' : 'nq', userId, live, who, maxAge)
      .catch((err: unknown) => this.withSuggestions(sym, err, userId))
      .finally(() => this.inflight.delete(flight));
    this.inflight.set(flight, p);
    return p;
  }

  /**
   * FD-YAHOOLIVE: a share chart's last `LIVE_TAIL` candles, asked every second: CNBC's kept bars and Yahoo's minutes only.
   * Never Twelve Data's (a credit a second): CNBC without the share or down, its candles read before, else an error (the
   * chart keeps its own until the next full read).
   */
  async liveTail(symbol: string, tf: Timeframe, userId: number): Promise<CandlesResult> {
    const sym = symbol.toUpperCase();
    if (!STOCK_SYMBOL_RE.test(sym) || isIndexId(sym)) throw new MarketError('UNKNOWN_SYMBOL', `Simbol invalid: ${symbol}`);
    if (!((await this.hasKeyKept(userId)) && TD_INTERVALS[tf] !== undefined && tfSeconds(tf) < 86_400)) throw new MarketError('UNSUPPORTED_TIMEFRAME', `Timeframe-ul ${tf} nu are actualizare la secundă`);
    const flight = `live|${sym}|${tf}`;
    const pending = this.inflight.get(flight);
    if (pending) return pending;
    const p = this.cnbcIntraday(sym, tf, LIVE_TAIL, true)
      .then((r) => {
        if ('ok' in r) return r.ok;
        if (r.kept) return r.kept;
        throw new MarketError('EXCHANGE_ERROR', 'CNBC nu răspunde');
      })
      .finally(() => this.inflight.delete(flight));
    this.inflight.set(flight, p);
    return p;
  }

  /** FD-YAHOOLIVE: whether a user has a key, kept a minute (asked every second: no database read each time). */
  private async hasKeyKept(userId: number): Promise<boolean> {
    const now = this.now();
    const kept = this.keyKept.get(userId);
    if (kept && now - kept.at < 60_000) return kept.has;
    const has = await this.hasKey(userId);
    this.keyKept.set(userId, { has, at: now });
    while (this.keyKept.size > 500) this.keyKept.delete(this.keyKept.keys().next().value as number);
    return has;
  }

  /** FD-YAHOOLIVE: Yahoo's stream closed (the server's end). */
  stopLive(): void {
    this.yahoo?.stop();
  }

  /** FD-CNBCBARS: Twelve Data's intraday candles of a share, when CNBC has none (FIX-TDBOTS: a bot's in its reserve). */
  private tdCandles(sym: string, tf: Timeframe, count: number, key: string, userId: number, live: boolean, who: TdWho, maxAge?: number): Promise<CandlesResult> {
    if (who === 'bot') this.budget(userId).noteBot(`${sym}|${tf}`, maxAge !== undefined ? BOT_READS_PER_MINUTE : 1);
    return this.load(sym, tf, count, key, 'td', userId, live, who, maxAge);
  }

  /**
   * FD-CNBCBARS (2 Dec 2026, the user: „da, fă așa”, after Twelve Data sent CRWV's 1-minute candles 5 minutes apart and
   * its real-time volume is about 5% of the market's, FIX-TDVOLUME): a share's intraday candles from CNBC's bars, the
   * whole market's, as TradingView's, for everyone (no credits).
   *
   * - The days before today from the timeframe's bars (`extBaseInterval`: 1, 5 or 30 minutes; CNBC keeps about 100
   *   days), today's from its 1-minute bars read past CNBC's cache: a 5- or 30-minute bar of today would be the running
   *   one, a snapshot of it. Enough days for `count` candles (the illiquid's minutes without trades: half more).
   * - A chart (`live`): the minutes CNBC has not published yet (it publishes one 9–39 s after it ends) from the live
   *   price, CNBC's, read every `CHART_LIVE_MS`; the bars read again after `CHART_BAR_MS`. A bot's: those of the bars only,
   *   read again after `maxAge` (a bar awaited).
   * - A candle is closed once CNBC has the bar of its last minute (or a later one), or a minute after its end (a minute
   *   without trades has no bar): a bot never takes a candle CNBC has not finished.
   * - CNBC without the share, or not answering: `{ kept }`, its candles read before (with a note) if any, for Twelve
   *   Data's to be tried first.
   */
  private async cnbcIntraday(sym: string, tf: Timeframe, count: number, live: boolean, maxAge?: number): Promise<{ ok: CandlesResult } | { kept: CandlesResult | null }> {
    const now = this.now();
    const status = await this.confirmedStatus().catch(() => null);
    const tfMs = tfSeconds(tf) * 1000;
    const tfMin = tfMs / 60_000;
    const today = nyClock(now).day;
    const perDay = Math.ceil((REG_OPEN - PRE_START) / tfMin) + Math.ceil((REG_CLOSE - REG_OPEN) / tfMin) + Math.ceil((POST_END - REG_CLOSE) / tfMin);
    const days = Math.min(120, Math.ceil(((count * 1.5) / perDay) * (7 / 5)) + 4);
    const fromDay = nyClock(now - days * 86_400_000).day;
    const interval = extBaseInterval(tfMs);
    const closed = quiet(status, now);
    const base = closed ? 15 * 60_000 : 30_000;
    // While the market is closed nothing new comes: 15 minutes for all.
    const age = closed ? base : (maxAge ?? (live ? CHART_BAR_MS : base));
    const minutes = await this.extBarsFor(sym, '1M', interval === '1M' ? fromDay : today, status, now, Math.min(base, age));
    const history = interval === '1M' ? [] : await this.extBarsFor(sym, interval, fromDay, status, now, 15 * 60_000);
    const failing = this.extFailed.has(`${sym}|1M`) || (interval !== '1M' && this.extFailed.has(`${sym}|${interval}`));
    const mins = (minutes ?? []).filter((b) => interval === '1M' || nyClock(b.t).day === today);
    const bars = interval === '1M' ? mins : [...(history ?? []).filter((b) => nyClock(b.t).day < today), ...mins];
    if (!bars.length) return { kept: null };
    // Today's session from the market's state (an early close says so), the days before by the NYSE's rules.
    const sameDay = (t: number | null) => t !== null && nyClock(t).day === today;
    const session = { open: status && sameDay(status.opensAt) ? nyClock(status.opensAt as number).min : REG_OPEN, close: status && sameDay(status.closesAt) ? nyClock(status.closesAt as number).min : earlyCloseDay(today) ? EARLY_CLOSE : REG_CLOSE };
    const sessionOf = sessionsByRules({ day: today, session });
    const lastMinute = mins.at(-1)?.t ?? Number.NEGATIVE_INFINITY;
    // FD-YAHOOLIVE: a chart's minutes CNBC has not published, Yahoo's (about one price a second, with the volume); while
    // Yahoo has none (its stream down, a share without trades since), CNBC's price every `CHART_LIVE_MS`.
    if (live) this.yahoo?.want(sym);
    // Only while a part of the day trades (04:00–20:00, the market not closed), as the CNBC price's minutes.
    const trading = status?.state !== 'closed';
    const streamed =
      live && !failing && trading
        ? (this.yahoo?.minutes(sym, lastMinute) ?? []).filter((b) => {
            const m = nyClock(b.t).min;
            return m >= PRE_START && m < POST_END;
          })
        : [];
    const fromPrice = !live || failing ? [] : await this.liveMinuteBars(sym, now, lastMinute, (bars.at(-1) as Candle).c, status, session);
    const own = withStreamed(fromPrice, streamed);
    // Only the bars of the last `count` candles put together (the chart's every-second read wants three, not thousands).
    const candles = cnbcCandles([...lastCandlesBars(bars, count, tfMs, sessionOf), ...own], tfMs, sessionOf).slice(-count);
    const covered = lastMinute + 60_000;
    let lastClosedIndex = candles.length - 1;
    while (lastClosedIndex >= 0) {
      const end = candleEnd((candles[lastClosedIndex] as Candle).t, tfMs, sessionOf);
      if (end <= covered || now >= end + 60_000) break;
      lastClosedIndex--;
    }
    const lastPrice = candles.at(-1)?.c ?? 1;
    const result: CandlesResult = { exchange: 'cnbc', symbol: sym, tf, candles, pricePrecision: lastPrice < 1 ? 4 : 2, lastClosedIndex, fetchedAt: now };
    return failing ? { kept: { ...result, notice: 'CNBC nu răspunde: lumânările noi lipsesc.' } } : { ok: result };
  }

  /**
   * FD-CNBCBARS: the chart's minutes after CNBC's last bar (`after`), from the live price while its part of the day
   * trades (the pre-market's, the session's or the after-hours' price, the market's state agreeing): the minute
   * running grows (high, low, close), a new one opens at the close before it; volume none until CNBC's bar replaces it.
   */
  private async liveMinuteBars(sym: string, now: number, after: number, prevClose: number, status: MarketStatus | null, session: { open: number; close: number }): Promise<Candle[]> {
    let list = (this.liveMinutes.get(sym) ?? []).filter((b) => b.t > after && b.t <= now);
    const m = nyClock(now).min;
    const part = m >= PRE_START && m < session.open ? 'pre' : m >= session.open && m < session.close ? 'regular' : m >= session.close && m < POST_END ? 'post' : null;
    const state = part === 'pre' ? 'pre' : part === 'regular' ? 'open' : part === 'post' ? 'after' : null;
    if (part && status?.state === state) {
      const q = await this.quote(sym, CHART_LIVE_MS).catch(() => null);
      const price = q && q.session === part && q.last !== null && q.last > 0 ? q.last : null;
      const t = Math.floor(now / 60_000) * 60_000;
      if (price !== null && t > after) {
        const at = list.findIndex((b) => b.t === t);
        if (at >= 0) {
          const b = list[at] as Candle;
          list[at] = { ...b, h: Math.max(b.h, price), l: Math.min(b.l, price), c: price };
        } else {
          const open = list.at(-1)?.c ?? prevClose;
          list = [...list, { t, o: open, h: Math.max(open, price), l: Math.min(open, price), c: price, v: 0 }];
        }
      }
    }
    this.liveMinutes.delete(sym);
    this.liveMinutes.set(sym, list);
    while (this.liveMinutes.size > 200) this.liveMinutes.delete(this.liveMinutes.keys().next().value as string);
    return list;
  }

  /** An index's candles (FD-INDICES, FD-INDEXINTRA): daily / weekly from its daily history, intraday from CNBC. */
  private indexCandles(id: string, tf: Timeframe, count: number): Promise<CandlesResult> {
    sourceOf(id);
    if (!INDEX_TIMEFRAMES.includes(tf)) return Promise.reject(new MarketError('UNSUPPORTED_TIMEFRAME', `Indicii nu au ${tf}`));
    const key = `ix|${id}|${tf}`;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = this.load(id, tf, count, key, 'ix', null).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** A symbol the source does not know (renamed, delisted, mistyped): the error names the closest listed ones (FD §5). */
  private async withSuggestions(sym: string, err: unknown, userId: number): Promise<never> {
    if (!(err instanceof MarketError) || err.code !== 'UNKNOWN_SYMBOL') throw err;
    const hits = await this.search(sym.replace(/[.-].*$/, ''), userId).catch(() => []);
    // The closest spellings first ("APPL" → AAPL before AADX).
    const suggestions = hits
      .map((h) => h.symbol)
      .filter((s) => s !== sym)
      .map((s, i) => ({ s, d: editDistance(s, sym), i }))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .slice(0, 3)
      .map((x) => x.s);
    if (!suggestions.length) throw err;
    throw new MarketError('UNKNOWN_SYMBOL', `${err.message}; încearcă ${suggestions.join(', ')}`, suggestions);
  }

  private async load(sym: string, tf: Timeframe, count: number, key: string, mode: 'td' | 'nq' | 'ix', userId: number | null, live = false, who: TdWho = 'app', maxAge?: number): Promise<CandlesResult> {
    const now = this.now();
    const cached = this.cache.get(key);
    // A state Nasdaq could not confirm for a while is not trusted (a Friday "closed" must not freeze Monday's chart).
    const status = await this.confirmedStatus();
    let entry: CacheEntry;
    let notice: string | undefined;
    // FIX-CHARTFAST (the user: „vreau ca charturile să se actualizeze cât mai repede posibil”): a chart's Twelve Data
    // candles read again at most `CHART_BAR_MS` after a new one should have come (a closed bar it does not have yet).
    const lastT = cached?.candles.at(-1)?.t;
    const due = lastT !== undefined && now >= lastT + 2 * tfSeconds(tf) * 1000;
    const age = maxAge ?? (live && due && mode === 'td' ? CHART_BAR_MS : undefined);
    if (cached && cached.count >= count && this.fresh(tf, cached, status, now, age)) {
      entry = cached;
    } else {
      try {
        if (mode === 'td' && userId !== null) {
          const r = await this.td(userId).timeSeries(sym, TD_INTERVALS[tf] as string, count, undefined, who);
          entry = { candles: r.candles, fetchedAt: now, count, exchange: 'twelvedata', closedAt: outsideSession(status) };
        } else if (mode === 'ix') {
          // Daily and weekly from the index's daily history; intraday from CNBC (FD-INDEXINTRA).
          if (tf === '1d' || tf === '1w') {
            const daily = await this.indices.history(sym);
            entry = { candles: (tf === '1w' ? weeklyFromDaily(daily.candles) : daily.candles).slice(-count), fetchedAt: now, count, exchange: daily.from, closedAt: outsideSession(status) };
          } else {
            entry = { candles: await this.indices.intraday(sym, tf, count), fetchedAt: now, count, exchange: 'cnbc', closedAt: outsideSession(status) };
          }
        } else {
          const days = tf === '1w' ? count * 7 + 7 : Math.ceil(count * 1.5) + 10;
          let daily = await this.nasdaq.daily(sym, dayKey(now - days * 86_400_000), dayKey(now), Math.min(10_000, days));
          // Today's bar from the minute prices, while the history does not have it yet.
          try {
            const today = await this.nasdaq.today(sym);
            if (today && (daily.length === 0 || today.t > (daily.at(-1) as Candle).t)) daily = [...daily, today];
          } catch {
            // the history alone is enough
          }
          entry = { candles: (tf === '1w' ? weeklyFromDaily(daily) : daily).slice(-count), fetchedAt: now, count, exchange: 'nasdaq', closedAt: outsideSession(status) };
        }
        if (entry.candles.length === 0) throw new MarketError('UNKNOWN_SYMBOL', `${sym.replace(/^\^/, '')}: nicio lumânare de la ${SOURCE_NAME[entry.exchange] ?? entry.exchange}`);
        // FIX-TDBOTS: room for a user's bots, scanner, charts and lines together (with 100 they pushed each other out
        // and were bought again).
        this.cache.delete(key);
        this.cache.set(key, entry);
        while (this.cache.size > CANDLE_CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
      } catch (err) {
        // The source refused (budget, network): the last candles, with their age and the reason.
        if (cached && cached.candles.length > 0) {
          entry = cached;
          notice = (err as Error).message;
        } else throw err;
      }
    }
    // FIX-STOCKLIVE: intraday, while the session trades: the candles Twelve Data has not given yet, from the live price.
    const built = live && mode === 'td' && userId !== null && tfSeconds(tf) < 86_400 && !outsideSession(status) ? await this.liveCandles(key, sym, tf, entry.candles, userId, now) : null;
    // A forming candle Twelve Data gives (5m and up: it updates it with each minute closed) follows the live price too.
    const own = built?.forming ? [...entry.candles.slice(0, -1), built.forming] : entry.candles;
    let all = [...own, ...(built?.bars ?? [])];
    const tfMs = tfSeconds(tf) * 1000;
    // FD-EXTHOURS: a share's intraday candles with the pre-market and after-hours ones (CNBC), always.
    if (mode === 'td' && tfSeconds(tf) < 86_400 && all.length > 0) {
      const ext = await this.extendedCandles(sym, tfMs, all, status, now, live);
      all = ext.candles;
      if (ext.notice && !notice) notice = ext.notice;
    }
    const candles = all.slice(-count);
    // A candle is closed once its time has passed or a later one has begun (FD-EXTHOURS: a session's last candle ends
    // at the session's edge: 09:00–09:30, 15:30–16:00 on 1h).
    let lastClosedIndex = candles.length - 1;
    if (lastClosedIndex >= 0 && (candles[lastClosedIndex] as Candle).t + tfMs > now) lastClosedIndex--;
    const lastPrice = candles.at(-1)?.c ?? 1;
    const pricePrecision = lastPrice < 1 ? 4 : 2;
    return { exchange: entry.exchange, symbol: sym, tf, candles, pricePrecision, lastClosedIndex, fetchedAt: entry.fetchedAt, ...(notice ? { notice } : {}) };
  }

  /**
   * FIX-STOCKLIVE: the candles after Twelve Data's last one (it publishes a minute once it has closed, about a minute
   * late): the one forming now, and those already passed it has not published yet, from the live prices read (one
   * credit each 25 s): its high, low and close follow them, its open is the close before it. Twelve Data's own candle
   * replaces each one as it comes. Without a live price: those built so far.
   */
  private async liveCandles(key: string, sym: string, tf: Timeframe, td: Candle[], userId: number, now: number): Promise<{ forming: Candle | null; bars: Candle[] }> {
    const last = td.at(-1);
    if (!last) return { forming: null, bars: [] };
    const step = tfSeconds(tf) * 1000;
    let bars = (this.liveBars.get(key) ?? []).filter((b) => b.t > last.t && b.t <= now);
    const price = await this.livePrice(userId, sym, now).catch(() => null);
    // Twelve Data's last candle still forming (5m and up): the live price moves it.
    if (price !== null && now < last.t + step) {
      this.liveBars.set(key, []);
      return { forming: { ...last, h: Math.max(last.h, price), l: Math.min(last.l, price), c: price }, bars: [] };
    }
    if (price !== null && now >= last.t + step) {
      const start = last.t + step * Math.floor((now - last.t) / step);
      const at = bars.findIndex((b) => b.t === start);
      if (at >= 0) {
        const b = bars[at] as Candle;
        bars[at] = { ...b, h: Math.max(b.h, price), l: Math.min(b.l, price), c: price };
      } else {
        const open = bars.at(-1)?.c ?? last.c;
        bars = [...bars, { t: start, o: open, h: Math.max(open, price), l: Math.min(open, price), c: price, v: 0 }];
      }
    }
    bars.sort((a, b) => a.t - b.t);
    this.liveBars.delete(key);
    this.liveBars.set(key, bars);
    while (this.liveBars.size > 100) this.liveBars.delete(this.liveBars.keys().next().value as string);
    return { forming: null, bars };
  }

  /**
   * FD-EXTHOURS: a share's candles (Twelve Data's, the regular session) with those outside the session between them,
   * made from CNBC's bars from the first candle's day on (CNBC keeps about 100 days). `live` (the chart): outside the
   * session, the candle forming follows the live price (CNBC's quote). CNBC down: the bars read before; none read: the
   * session's candles and a note. FIX-TDVOLUME: the session's candles with CNBC's volume (`withCnbcVolume`); CNBC down
   * while the session trades: a note (the newest candles have no volume until it answers).
   */
  private async extendedCandles(sym: string, tfMs: number, regular: Candle[], status: MarketStatus | null, now: number, live: boolean): Promise<{ candles: Candle[]; notice?: string }> {
    const first = regular[0] as Candle;
    const today = nyClock(now).day;
    const sameDay = (t: number | null) => t !== null && nyClock(t).day === today;
    // Today's session from the market's state (an early close says so), else 09:30–16:00.
    const session = { open: status && sameDay(status.opensAt) ? nyClock(status.opensAt as number).min : REG_OPEN, close: status && sameDay(status.closesAt) ? nyClock(status.closesAt as number).min : REG_CLOSE };
    const sessionOf = sessionsOf(regular, { day: today, session });
    const interval = extBaseInterval(tfMs);
    const bars = await this.extBarsFor(sym, interval, nyClock(first.t).day, status, now);
    if (!bars) return { candles: regular, notice: 'CNBC nu răspunde: lipsesc orele extinse.' };
    let candles = withExtended(withCnbcVolume(regular, bars, tfMs, sessionOf), extCandles(bars, tfMs, sessionOf, first.t));
    // FIX-TDVOLUME: its last read failed (those before kept): the session's newest candles have no volume yet.
    const notice = status?.state === 'open' && this.extFailed.has(`${sym}|${interval}`) ? 'CNBC nu răspunde: volumul lumânărilor noi lipsește.' : undefined;
    // In the pre-market or the after-hours only (never a weekend's or a holiday's), with a price of that very session
    // (at 04:01 the last one may still be Friday's after-hours: no candle from it).
    const want = status?.state === 'pre' ? 'pre' : status?.state === 'after' ? 'post' : null;
    // …and while that session lasts by the clock (the state is read every 5 minutes: at 20:03 it may still say "after").
    const m = nyClock(now).min;
    const inside = want === 'pre' ? m >= PRE_START && m < session.open : want === 'post' ? m >= session.close && m < POST_END : false;
    if (live && want && inside) {
      const q = await this.quote(sym, 25_000).catch(() => null);
      if (q && q.session === want && q.last !== null) candles = withLivePrice(candles, q.last, now, tfMs, sessionOf);
    }
    return { candles, ...(notice ? { notice } : {}) };
  }

  /**
   * FD-EXTHOURS: CNBC's bars of a share (every hour), by interval, from a day on: the days before kept, today's read
   * again every 30 s while the market trades (FIX-TDVOLUME: in the session too, its volume is the candles'), each 15
   * minutes while it is closed. CNBC down: those kept (a new try after a minute); null without any.
   */
  /**
   * FIX-EXTSCORE: a share's (an ETF's) 30-minute bars with the pre-market and the after-hours (CNBC), from a day on; none
   * when CNBC is down and nothing was read before.
   */
  async extendedBars(sym: string, fromDay: string, now = Date.now()): Promise<Candle[]> {
    return (await this.extBarsFor(sym, '30M', fromDay, null, now)) ?? [];
  }

  private async extBarsFor(sym: string, interval: '1M' | '5M' | '30M', fromDay: string, status: MarketStatus | null, now: number, ttlMs?: number): Promise<Candle[] | null> {
    const key = `${sym}|${interval}`;
    const kept = this.extBars.get(key);
    const covers = kept !== undefined && kept.fromDay <= fromDay;
    // FD-CNBCBARS: `ttlMs`, the caller's (today's minutes, a chart's or a bot's; the days before, 15 minutes).
    const ttl = ttlMs ?? (quiet(status, now) ? 15 * 60_000 : 30_000);
    if (covers && now - kept.fetchedAt < ttl) return kept.bars;
    const failed = this.extFailed.get(key);
    if (failed !== undefined && now - failed < 60_000) return kept?.bars ?? null;
    const pending = this.extInflight.get(key);
    if (pending) return pending;
    const today = nyClock(now).day;
    const p = (async () => {
      try {
        // Kept from the day asked: only the days since the last bar kept are read again (today's, usually).
        const lastDay = covers && kept.bars.length ? nyClock((kept.bars.at(-1) as Candle).t).day : null;
        const from = lastDay ?? (kept && kept.fromDay < fromDay ? kept.fromDay : fromDay);
        // FD-CNBCBARS: past CNBC's cache while the market trades (by the same address its bars came up to 2.5 minutes late).
        const read = await this.cnbc.bars(cnbcSymbol(sym), interval, from < today ? from : today, today, true, !quiet(status, now));
        const byT = new Map((lastDay ? kept!.bars : []).map((b) => [b.t, b]));
        for (const b of read) byT.set(b.t, b);
        // About 100 days at CNBC; what is older than that is not kept.
        const oldest = now - 120 * 86_400_000;
        const bars = [...byT.values()].filter((b) => b.t >= oldest).sort((a, b) => a.t - b.t);
        this.extBars.delete(key);
        this.extBars.set(key, { fromDay: covers ? kept.fromDay : from, bars, fetchedAt: now });
        while (this.extBars.size > 200) this.extBars.delete(this.extBars.keys().next().value as string);
        this.extFailed.delete(key);
        return bars;
      } catch {
        this.extFailed.set(key, now);
        while (this.extFailed.size > 500) this.extFailed.delete(this.extFailed.keys().next().value as string);
        return kept?.bars ?? null;
      }
    })().finally(() => this.extInflight.delete(key));
    this.extInflight.set(key, p);
    return p;
  }

  /**
   * FD-VWAPSIG: a share's candles of its last two days at `tf`, with their volume: CNBC's 1-minute bars (no key, no Twelve
   * Data credits), read again after `SESSION_BARS_MS` (everyone's). FD-VWAP235 (the user: „ignorăm conceptul de pre
   * market și post market”): the exchanges' 23/5 days (from 20:00 New York the evening before; before 6 Dec, from the
   * pre-market's 04:00), all their bars, put together as the chart's and the bots' (`cnbcCandles`: each part from its
   * start, an after-hours bar without volume, FIX-CNBCVOLUME; today's session from the market's state, an early close
   * said so). [DE] VWAP ends a day at its early close. `end(t)`: when a candle starting at `t` ends (UTC ms), as the chart's.
   */
  async sessionBars(symbol: string, tf: Timeframe, now = this.now()): Promise<{ candles: Candle[]; end: (t: number) => number }> {
    const sym = symbol.toUpperCase();
    if (!STOCK_SYMBOL_RE.test(sym)) throw new MarketError('UNKNOWN_SYMBOL', `Simbol invalid: ${symbol}`);
    const status = await this.confirmedStatus().catch(() => null);
    const today = nyClock(now).day;
    const sameDay = (t: number | null) => t !== null && nyClock(t).day === today;
    const session = { open: status && sameDay(status.opensAt) ? nyClock(status.opensAt as number).min : REG_OPEN, close: status && sameDay(status.closesAt) ? nyClock(status.closesAt as number).min : earlyCloseDay(today) ? EARLY_CLOSE : REG_CLOSE };
    const sessionOf = sessionsByRules({ day: today, session });
    const kept = this.sessionCache.get(sym);
    let bars: Candle[];
    if (kept && now - kept.at < SESSION_BARS_MS) bars = kept.bars;
    else {
      let pending = this.sessionInflight.get(sym);
      if (!pending) {
        pending = (async () => {
          const from = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
          // FIX-VWAPFRESH (2 Dec 2026, the user: „repară citirea pentru boții vwap”): past CNBC's cache while the market
          // trades (by the same address its bars came 34–159 s late, FD-CNBCBARS); a read from one of its servers a
          // minute behind never takes away the minutes kept.
          const read = await this.cnbc.bars(cnbcSymbol(sym), '1M', from, today, true, !quiet(status, now));
          const byT = new Map((kept?.bars ?? []).map((b) => [b.t, b]));
          for (const b of read) byT.set(b.t, b);
          const merged = [...byT.values()].sort((x, y) => x.t - y.t);
          // FD-VWAP235: the last two 23/5 days, whole.
          const dayOf = (t: number) => sessionDayOf(t, SHARE_VWAP_ZONE);
          const days = [...new Set(merged.map((b) => dayOf(b.t)))].slice(-2);
          const out = merged.filter((b) => days.includes(dayOf(b.t)));
          this.sessionCache.delete(sym);
          this.sessionCache.set(sym, { bars: out, at: now });
          while (this.sessionCache.size > 300) this.sessionCache.delete(this.sessionCache.keys().next().value as string);
          return out;
        })().finally(() => this.sessionInflight.delete(sym));
        this.sessionInflight.set(sym, pending);
      }
      try {
        bars = await pending;
      } catch (err) {
        // CNBC down a moment: the bars read before.
        if (!kept) throw err;
        bars = kept.bars;
      }
    }
    if (!bars.length) throw new MarketError('UNKNOWN_SYMBOL', `${sym}: nicio lumânare de la CNBC`);
    const tfMs = tfSeconds(tf) * 1000;
    return { candles: cnbcCandles(bars, tfMs, sessionOf), end: (t: number) => candleEnd(t, tfMs, sessionOf) };
  }

  /** FD-TRADESALL: one unit of a currency in USD from the user's Twelve Data key (a credit, kept 10 minutes); null without one. */
  async usdRate(userId: number, currency: string): Promise<number | null> {
    const cur = currency.toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur) || !(await this.hasKey(userId))) return null;
    const k = `${userId}|fx|${cur}`;
    const now = this.now();
    const kept = this.livePrices.get(k);
    if (kept && now - kept.at < 10 * 60_000) return kept.price;
    const p = await this.td(userId).price(`${cur}/USD`).catch(() => null);
    if (p !== null && p > 0) this.livePrices.set(k, { price: p, at: now });
    return p !== null && p > 0 ? p : null;
  }

  /**
   * FIX-STOCKLIVE: the user's live price of a share for the candle forming. FIX-CHARTFAST: CNBC's (free, real-time, the
   * list's), read again each `CHART_LIVE_MS`; Twelve Data's (a credit, each 25 s) only without it.
   */
  private async livePrice(userId: number, sym: string, now: number): Promise<number | null> {
    const q = await this.quote(sym, CHART_LIVE_MS).catch(() => null);
    if (q?.session === 'regular' && q.last !== null && q.last > 0) return q.last;
    const k = `${userId}|${sym}`;
    const kept = this.livePrices.get(k);
    if (kept && now - kept.at < 25_000) return kept.price;
    const p = await this.td(userId).price(sym);
    if (p !== null) {
      this.livePrices.set(k, { price: p, at: now });
      while (this.livePrices.size > 200) this.livePrices.delete(this.livePrices.keys().next().value as string);
    }
    return p;
  }

  /**
   * Last price and change: a share's live one from CNBC (FD-EXTHOURS: outside the session, the pre-market's or the
   * after-hours'), Nasdaq's when CNBC does not have it or does not answer (the last CNBC one kept first); an index's
   * from its source. Kept a minute per symbol, 15 minutes while the market is closed.
   * `maxAge`: how old a kept quote may be while the market trades (FIX-BOTPRICE: a bot's look, 25 s).
   */
  async quote(sym: string, maxAge = 60_000): Promise<StockQuote> {
    const [q] = await this.readQuotes([sym], maxAge);
    if (q instanceof Error) throw q;
    return q as StockQuote;
  }

  /** FD-EXTHOURS: several symbols' quotes, the shares from CNBC in one request; each one's error in its place. */
  async quoteMany(symbols: string[], maxAge = 60_000): Promise<(StockQuote | Error)[]> {
    return this.readQuotes(symbols, maxAge);
  }

  private async readQuotes(symbols: string[], maxAge: number): Promise<(StockQuote | Error)[]> {
    const now = this.now();
    const ttl = quiet(this.status, now) && this.status !== null && now - this.status.fetchedAt < 10 * 60_000 ? 15 * 60_000 : maxAge;
    const fresh = (sym: string) => {
      const c = this.quotes.get(sym);
      return c && now - c.fetchedAt < ttl ? c : null;
    };
    const shares = symbols.filter((s) => !isIndexId(s) && !fresh(s));
    let fromCnbc = new Map<string, StockQuote>();
    if (shares.length) {
      try {
        const market = await this.confirmedStatus();
        const list = await this.cnbc.quotes([...new Set(shares.map(cnbcSymbol))]);
        const byCnbc = new Map(list.map((q) => [q.symbol.toUpperCase(), q]));
        fromCnbc = new Map(
          shares
            .map((s) => {
              const raw = byCnbc.get(cnbcSymbol(s));
              return [s, raw ? cnbcStockQuote(s, raw, now, market) : null] as const;
            })
            .filter((x): x is readonly [string, StockQuote] => x[1] !== null),
        );
      } catch {
        // Nasdaq below
      }
    }
    const one = async (sym: string): Promise<StockQuote | Error> => {
      const c = this.quotes.get(sym);
      const kept = fresh(sym);
      if (kept) return kept;
      const got = fromCnbc.get(sym);
      if (got) {
        this.quotes.set(sym, got);
        return got;
      }
      // CNBC did not answer: its last quote of the symbol while recent, before Nasdaq's (FD-EXTHOURS: Nasdaq's can be a
      // day late); an older one never holds a bot on a stale price when Nasdaq answers.
      if (c?.session && !isIndexId(sym) && now - c.fetchedAt < 15 * 60_000) return c;
      try {
        const q = isIndexId(sym) ? await this.indices.quote(sym) : await this.nasdaq.quote(sym, now);
        this.quotes.set(sym, q);
        return q;
      } catch (err) {
        if (c) return c;
        return err instanceof Error ? err : new Error(String(err));
      }
    };
    // Five at a time: gentle with Nasdaq when CNBC lacks several; the order is kept.
    const out: (StockQuote | Error)[] = [];
    for (let i = 0; i < symbols.length; i += 5) out.push(...(await Promise.all(symbols.slice(i, i + 5).map(one))));
    return out;
  }

  /** Search: Twelve Data with the user's key (free of credits), else Nasdaq. */
  async search(q: string, userId: number): Promise<StockSearchHit[]> {
    if (await this.hasKey(userId)) {
      try {
        const hits = await this.td(userId).search(q);
        if (hits.length) return dedupe(hits);
      } catch {
        // Nasdaq below
      }
    }
    return dedupe(await this.nasdaq.search(q));
  }

  /** 60 daily closes for the small chart in the strip and the Today cards: Nasdaq (an index: its history), never Twelve Data. */
  async spark(sym: string): Promise<{ symbol: string; closes: number[]; fetchedAt: number }> {
    const now = this.now();
    const c = this.sparks.get(sym);
    if (c && now - c.fetchedAt < 3_600_000) return c;
    try {
      const daily = isIndexId(sym) ? (await this.indices.history(sym)).candles : await this.nasdaq.daily(sym, dayKey(now - 100 * 86_400_000), dayKey(now), 100);
      const out = { symbol: sym, closes: daily.slice(-60).map((d) => d.c), fetchedAt: now };
      this.sparks.set(sym, out);
      return out;
    } catch (err) {
      if (c) return c;
      throw err;
    }
  }
}

/** Levenshtein distance (short tickers only). */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length] as number;
}

function dedupe(hits: StockSearchHit[]): StockSearchHit[] {
  const seen = new Set<string>();
  return hits.filter((h) => (seen.has(h.symbol) ? false : (seen.add(h.symbol), true)));
}
