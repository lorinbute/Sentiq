// Loads news for a day, computes the index and keeps per-(day, tz) snapshots (final once the day is over). The common
// index comes from the common (local) scores; since FD-AIKEYS a user whose own AI scores the news has their own index,
// from their AI's scores where it gave one and the common ones elsewhere, kept per (user, day, tz).
import { addDays, dayBounds, dayKey } from '../../shared/time.ts';
import type { Db } from '../db/database.ts';
import { readJobData, writeJobData } from '../jobs/scheduler.ts';
import type { SettingsService } from '../settings.ts';
import type { AiService } from '../ai/service.ts';
import { MAX_ITEM_AGE_MS } from '../news/normalize.ts';
import { computeIndex, DEFAULT_INDEX_PARAMS, effects, explainIndex, INDEX_RULES, intradaySeries, type Driver, type ExplainItem, type IndexExplain, type IndexItem, type IndexParams, type IndexPrior, type IndexResult, type ScoreWhy } from './daily-index.ts';
import { stockScopeSql, usersWithStockScope, type StockScope } from '../news/stock-scope.ts';
import { CRYPTO_COINS, MARKET_INDICES, type MarketTape } from './market-move.ts';

/** BTC and ETH: the common index's coins, and a user's without coins of their own (FIX-CRYPTOMOVE). */
const DEFAULT_COINS: string[] = CRYPTO_COINS.map((c) => c.id);

/** FIX-CRYPTOMOVE: a user's coins make their own index when they are not just BTC and ETH. */
export const ownCoins = (coins: string[]): boolean => coins.length > 0 && !(new Set(coins).size === DEFAULT_COINS.length && DEFAULT_COINS.every((c) => coins.includes(c)));

export const MAX_FINALIZE_DAYS = 120;
/**
 * Version of the way the index weighs news. A higher one than the history was built with recomputes it once
 * (`upgradeHistory`). 2 = FD-IMPACT: Claude's importance, geopolitics at 0.8. 3 = FD-MACRORULES: macro by the user's
 * rules, the other news moved to their subject. 4 = FIX-SENTWEIGHT: energy and AI stories × 1.5. 5 = FD-MARKETMOVE: the
 * stock market's reaction in the stocks part. 6 = the same for crypto (BTC and ETH over 24 hours). 7 = FIX-CRYPTOMOVE:
 * the user's watch-list coins, a normal day of ±3% that does not count, in the shadow of the day before's peak. 8 =
 * FIX-STOCKSHADOW: the indices in the shadow of the day before too. 9 = FIX-STOCKCLOSE: a session's reaction whole until
 * the next one opens. 10 = FIX-NEWSSHRINK: only the news pulled towards neutral by how few they are, not the markets;
 * FIX-SHADOW7: the shadow of a fall for 7 days, until it is won back. 11 = FIX-CARRY: the news pulled towards the day
 * before's instead of neutral (a part without news today is the day before's); the days rebuilt in order. 12 =
 * FIX-HALFSHADOW (an index half its day, half from the 7 days' peak) and FIX-EXTSCORE (SPY / QQQ outside the session).
 */
export const INDEX_VERSION = 12;
export const DAILY_JOB = 'sentiment.daily';
/** Job data of the maintenance job: the latest retention threshold applied (news older than it are gone). */
export const MAINTENANCE_JOB = 'maintenance';
/** A day is frozen only after this grace period (late feeds) and once none of its news is still being scored. */
export const FINALIZE_GRACE_MS = 2 * 3_600_000;

export interface DaySentiment extends IndexResult {
  day: string;
  tz: string;
  asOf: number;
  final: boolean;
  intraday: { t: number; index: number; count: number }[];
}

/** FD-INDEXWHY: items shown in full in "Cum s-a calculat?"; the rest are summed up. */
export const EXPLAIN_ITEMS = 100;

export interface TodayExplain extends Omit<IndexExplain, 'items'> {
  day: string;
  tz: string;
  asOf: number;
  params: IndexParams;
  rules: typeof INDEX_RULES;
  /** `without`: the index without the item (unrounded); `effect`: how much it moved it (FD-WHYPLAIN). */
  items: (ExplainItem & { why: ScoreWhy | null; without: number; effect: number })[];
  /** The items past `EXPLAIN_ITEMS`: how many, their part of the weight and of the mean. */
  rest: { count: number; share: number; contribution: number };
}

export interface HistoryPoint {
  day: string;
  index: number;
  confidence: string;
  count: number;
  final: boolean;
}

interface NewsRow {
  id: string;
  title: string;
  url: string | null;
  source_id: string;
  source_name: string;
  source_weight: number;
  category: IndexItem['category'];
  published_at: number;
  relevance: number;
  impact: number;
  flags: string;
  cluster_id: string;
  sentiment: number | null;
}

const toItem = (r: NewsRow): IndexItem => ({
  id: r.id,
  title: r.title,
  url: r.url,
  sourceId: r.source_id,
  sourceName: r.source_name,
  sourceWeight: r.source_weight,
  category: r.category,
  publishedAt: r.published_at,
  relevance: r.relevance,
  impact: r.impact,
  flags: parseFlags(r.flags),
  clusterId: r.cluster_id,
  sentiment: r.sentiment,
});

function parseFlags(s: string): string[] {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parseMeta(s: string | null): unknown {
  if (!s) return null;
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

/**
 * Whose index: null = the common one; a user id = that user's: from their own AI's scores (FD-AIKEYS) and / or with their
 * stock news limited to indices (FD-INDEXNEWS), kept per user in `ai_daily_sentiment`.
 */
export type IndexScope = number | null;

export class DailySentimentService {
  private readonly db: Db;
  private readonly settings: SettingsService;
  private readonly ai: AiService | null;
  /** `${scope}|${tz}|${day}` of elapsed days without news, old enough that none can still arrive (feed items > 3 days are rejected). */
  private readonly emptyDays = new Set<string>();

  /** FD-INDEXNEWS: a user's stock news filter (null: all). */
  private readonly stockScopeOf: (userId: number) => Promise<StockScope | null>;
  /**
   * FD-MARKETMOVE: the indices' data for the market's reaction (it gives null when none could be read). Without a source
   * (null: tests, tools) the index is the news' alone and the days are frozen as before.
   */
  private readonly market: (() => Promise<MarketTape | null>) | null;
  /** FIX-CRYPTOMOVE: the crypto coins in the users' watch lists (each enabled user's, or one user's). */
  private readonly coinsOf: (userId?: number) => Promise<Map<number, string[]>>;

  constructor(
    db: Db,
    settings: SettingsService,
    ai: AiService | null = null,
    stockScopeOf: (userId: number) => Promise<StockScope | null> = async () => null,
    market: (() => Promise<MarketTape | null>) | null = null,
    coinsOf: (userId?: number) => Promise<Map<number, string[]>> = async () => new Map(),
  ) {
    this.db = db;
    this.settings = settings;
    this.ai = ai;
    this.stockScopeOf = stockScopeOf;
    this.market = market;
    this.coinsOf = coinsOf;
  }

  /** FIX-CRYPTOMOVE: a user's watch-list coins (none: BTC and ETH, as the common index). */
  private async coinsFor(scope: IndexScope): Promise<string[]> {
    if (scope === null) return DEFAULT_COINS;
    const own = (await this.coinsOf(scope).catch(() => new Map<number, string[]>())).get(scope) ?? [];
    return own.length ? own : DEFAULT_COINS;
  }

  /**
   * The markets' data for an index (a failure is the same as none: the index without the market's reaction, never
   * frozen). FIX-CRYPTOMOVE: its crypto part has the scope's coins that the exchange lists; none of them: BTC and ETH.
   * `settled`: the days can be frozen, without a source of market data, or with every index's and every such coin's.
   */
  private async tapeOf(scope: IndexScope): Promise<{ tape: MarketTape | null; settled: boolean }> {
    if (!this.market) return { tape: null, settled: true };
    let full: MarketTape | null;
    try {
      full = await this.market();
    } catch {
      full = null;
    }
    if (!full) return { tape: null, settled: false };
    const unlisted = new Set(full.unlisted ?? []);
    const mine = (await this.coinsFor(scope)).filter((c) => !unlisted.has(c));
    const from: 'lists' | 'default' = mine.length && scope !== null && ownCoins(mine) ? 'lists' : 'default';
    const wanted = mine.length ? mine : DEFAULT_COINS;
    // In the order of the lists.
    const crypto = wanted.map((id) => (full.crypto ?? []).find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => c !== undefined);
    const settled = MARKET_INDICES.every((ix) => full.series.some((x) => x.id === ix.id)) && wanted.every((c) => crypto.some((x) => x.id === c));
    return { tape: { ...full, crypto, cryptoFrom: from }, settled };
  }

  private async tape(scope: IndexScope): Promise<MarketTape | null> {
    return (await this.tapeOf(scope)).tape;
  }

  /**
   * The index a user sees: their own when their AI scores the news, their stock news are limited or their watch lists
   * have other coins than BTC and ETH (FIX-CRYPTOMOVE), the common one otherwise.
   */
  async scopeFor(userId: number): Promise<IndexScope> {
    if (this.ai && (await this.ai.isScoring(userId))) return userId;
    if (await this.stockScopeOf(userId)) return userId;
    return ownCoins((await this.coinsOf(userId).catch(() => new Map<number, string[]>())).get(userId) ?? []) ? userId : null;
  }

  /**
   * After a change of the user's stock news filter (FD-INDEXNEWS §3): their days still backed by stored news are dropped,
   * to be computed again (by `refreshZone`); older ones keep their value.
   */
  async resetUser(userId: number): Promise<void> {
    const { retentionCutoff } = await readJobData(this.db, MAINTENANCE_JOB, { retentionCutoff: 0 });
    const tz = (await this.settings.forUser(userId)).timezone;
    const from = retentionCutoff > 0 ? addDays(dayKey(retentionCutoff, tz), 1) : '';
    await this.db.run('DELETE FROM ai_daily_sentiment WHERE user_id = ? AND day >= ?', [userId, from]);
    for (const k of [...this.emptyDays]) if (k.startsWith(`${userId}|`)) this.emptyDays.delete(k);
  }

  async loadItems(start: number, end: number, scope: IndexScope = null): Promise<IndexItem[]> {
    // A user's AI score (and importance) where it gave one, the common one elsewhere; their stock news filter if any.
    const stock = scope === null ? null : await this.stockScopeOf(scope);
    const filter = stock ? stockScopeSql(stock) : null;
    const rows = await this.db.all<NewsRow>(
      scope === null
        ? `SELECT n.id, n.title, n.url, n.source_id, s.name AS source_name, s.weight AS source_weight, n.category, n.published_at,
                  n.relevance, COALESCE(n.sentiment_impact, n.impact) AS impact, n.flags, n.cluster_id, n.sentiment
           FROM news n JOIN sources s ON s.id = n.source_id
           WHERE s.enabled = 1 AND n.published_at >= ? AND n.published_at < ?
           ORDER BY n.published_at, n.id`
        : `SELECT n.id, n.title, n.url, n.source_id, s.name AS source_name, s.weight AS source_weight, n.category, n.published_at,
                  n.relevance, COALESCE(a.impact, n.sentiment_impact, n.impact) AS impact, n.flags, n.cluster_id, COALESCE(a.score, n.sentiment) AS sentiment
           FROM news n JOIN sources s ON s.id = n.source_id
           LEFT JOIN news_ai_scores a ON a.news_id = n.id AND a.user_id = ?
           WHERE s.enabled = 1 AND n.published_at >= ? AND n.published_at < ?${filter ? ` AND ${filter.sql}` : ''}
           ORDER BY n.published_at, n.id`,
      scope === null ? [start, end] : [scope, start, end, ...(filter ? [filter.param] : [])],
    );
    return rows.map(toItem);
  }

  /**
   * The news about one coin or share (FD-BOT §6: the symbol's own index), with the user's AI scores where they gave
   * one. Not limited by the stock news filter: the symbol's news are the point.
   */
  async coinItems(coin: string, start: number, end: number, scope: IndexScope = null): Promise<IndexItem[]> {
    const rows = await this.db.all<NewsRow>(
      `SELECT n.id, n.title, n.url, n.source_id, s.name AS source_name, s.weight AS source_weight, n.category, n.published_at, n.relevance,
              ${scope === null ? 'COALESCE(n.sentiment_impact, n.impact)' : 'COALESCE(a.impact, n.sentiment_impact, n.impact)'} AS impact, n.flags, n.cluster_id,
              ${scope === null ? 'n.sentiment' : 'COALESCE(a.score, n.sentiment)'} AS sentiment
       FROM news n JOIN sources s ON s.id = n.source_id JOIN news_coins c ON c.news_id = n.id AND c.coin = ?
       ${scope === null ? '' : 'LEFT JOIN news_ai_scores a ON a.news_id = n.id AND a.user_id = ?'}
       WHERE s.enabled = 1 AND n.published_at >= ? AND n.published_at < ?
       ORDER BY n.published_at, n.id`,
      scope === null ? [coin, start, end] : [coin, scope, start, end],
    );
    return rows.map(toItem);
  }

  /**
   * FIX-CARRY: where `day`'s news start: the last day before it that has a snapshot (the user's own, or the common one
   * where theirs has none, as `history`), its `carry` for the day and its parts'. Snapshots from before FIX-CARRY have
   * none: neutral.
   */
  async priorOf(day: string, tz: string, scope: IndexScope = null): Promise<IndexPrior | null> {
    type Row = { day: string; carry: number | null; breakdown: string };
    const common = await this.db.get<Row>('SELECT TOP (1) day, carry, breakdown FROM daily_sentiment WHERE tz = ? AND day < ? ORDER BY day DESC', [tz, day]);
    const own =
      scope === null ? null : await this.db.get<Row>('SELECT TOP (1) day, carry, breakdown FROM ai_daily_sentiment WHERE user_id = ? AND tz = ? AND day < ? ORDER BY day DESC', [scope, tz, day]);
    const row = own && (!common || own.day >= common.day) ? own : common;
    if (!row) return null;
    const parts: IndexPrior['parts'] = {};
    try {
      const b = JSON.parse(row.breakdown) as Record<string, { carry?: unknown }>;
      for (const cat of ['crypto', 'macro', 'geopolitics', 'stocks'] as const) {
        const c = b[cat]?.carry;
        if (typeof c === 'number' && Number.isFinite(c)) parts[cat] = c;
      }
    } catch {
      // A snapshot that cannot be read: its parts start neutral.
    }
    const dayCarry = row.carry !== null && Number.isFinite(row.carry) ? row.carry : undefined;
    if (dayCarry === undefined && Object.keys(parts).length === 0) return null;
    return { ...(dayCarry !== undefined ? { day: dayCarry } : {}), parts };
  }

  /** `tape`: the indices' data when the caller already read it (`undefined`: read here). */
  async computeDay(day: string, tz: string, now: number, withIntraday = true, scope: IndexScope = null, tape?: MarketTape | null): Promise<DaySentiment> {
    const window = dayBounds(day, tz);
    return this.dayFrom(await this.loadItems(window.start, window.end, scope), day, tz, now, withIntraday, tape === undefined ? await this.tape(scope) : tape, await this.priorOf(day, tz, scope));
  }

  /** The day from its items (loaded once by the caller), with the market's reaction from `tape`, from the day before's `prior`. */
  private async dayFrom(items: IndexItem[], day: string, tz: string, now: number, withIntraday: boolean, tape: MarketTape | null, prior: IndexPrior | null): Promise<DaySentiment> {
    const window = dayBounds(day, tz);
    const asOf = Math.min(now, window.end);
    const res = computeIndex(items, window, asOf, DEFAULT_INDEX_PARAMS, tape, prior);
    await this.attachCoins([...res.drivers.positive, ...res.drivers.negative]);
    return {
      ...res,
      day,
      tz,
      asOf,
      final: now >= window.end,
      intraday: withIntraday ? intradaySeries(items, window, asOf, DEFAULT_INDEX_PARAMS, tape, prior) : [],
    };
  }

  /** Coins of the (at most ten) drivers, for their icon: one query instead of loading coins for every item. */
  private async attachCoins(drivers: Driver[]): Promise<void> {
    if (drivers.length === 0) return;
    const rows = await this.db.all<{ news_id: string; coin: string }>(
      `SELECT news_id, coin FROM news_coins WHERE news_id IN (${drivers.map(() => '?').join(',')}) AND coin NOT LIKE N'#%' ORDER BY coin`,
      drivers.map((d) => d.id),
    );
    for (const d of drivers) d.coins = rows.filter((r) => r.news_id === d.id).map((r) => r.coin);
  }

  /**
   * FD-SCOREWHY: what gave each driver its score, as the News page tells it: the same score the index used (the user's
   * AI's where it gave one, else the common one). For the day as served; never stored with the snapshot.
   */
  async explainDrivers(day: DaySentiment, scope: IndexScope = null, loaded?: IndexItem[], tape?: MarketTape | null, prior?: IndexPrior | null): Promise<void> {
    const drivers = [...day.drivers.positive, ...day.drivers.negative];
    if (drivers.length === 0) return;
    const ids = drivers.map((d) => d.id);
    const why = await this.whyOf(ids, scope);
    // FD-WHYPLAIN: the same items, window, moment and market as the day: why each weighs, and how much it moved the index.
    const window = dayBounds(day.day, day.tz);
    const items = loaded ?? (await this.loadItems(window.start, window.end, scope));
    const market = tape === undefined ? await this.tape(scope) : tape;
    const from = prior === undefined ? await this.priorOf(day.day, day.tz, scope) : prior;
    const terms = new Map(explainIndex(items, window, day.asOf, DEFAULT_INDEX_PARAMS, market, from).items.map((it) => [it.id, it]));
    const moved = effects(items, window, day.asOf, ids, DEFAULT_INDEX_PARAMS, market, from);
    for (const d of drivers) {
      const w = why.get(d.id);
      if (w) d.why = w;
      const t = terms.get(d.id);
      if (t) d.weighs = { relevance: t.relevance, impact: t.impact, sourceWeight: t.sourceWeight, spec: t.spec, theme: t.theme, flags: t.flags, decay: t.decay, clusterN: t.clusterN, cap: t.cap, share: t.share };
      const m = moved.get(d.id);
      if (m) {
        d.without = m.without;
        d.effect = m.effect;
      }
    }
  }

  /** The engine, its details and the importance's origin of these items, for the score the index used. */
  private async whyOf(ids: string[], scope: IndexScope): Promise<Map<string, ScoreWhy>> {
    const out = new Map<string, ScoreWhy>();
    if (ids.length === 0) return out;
    // A list kept short by the callers (10 drivers, 100 explained items): one query, its ids as parameters.
    const marks = ids.map(() => '?').join(',');
    type Row = { id: string; relevance: number; impact: number; sentiment_impact: number | null; engine: string | null; meta: string | null; reason: string | null };
    const rows = await this.db.all<Row>(
      scope === null
        ? `SELECT n.id, n.relevance, n.impact, n.sentiment_impact, n.sentiment_engine AS engine, n.sentiment_meta AS meta, NULL AS reason
           FROM news n WHERE n.id IN (${marks})`
        : `SELECT n.id, n.relevance, n.impact, COALESCE(a.impact, n.sentiment_impact) AS sentiment_impact,
                  CASE WHEN a.score IS NOT NULL THEN a.engine ELSE n.sentiment_engine END AS engine,
                  CASE WHEN a.score IS NOT NULL THEN NULL ELSE n.sentiment_meta END AS meta,
                  CASE WHEN a.score IS NOT NULL THEN a.reason ELSE NULL END AS reason
           FROM news n LEFT JOIN news_ai_scores a ON a.news_id = n.id AND a.user_id = ?
           WHERE n.id IN (${marks})`,
      scope === null ? ids : [scope, ...ids],
    );
    for (const r of rows) {
      if (r.engine === null) continue;
      out.set(r.id, {
        engine: r.engine,
        meta: parseMeta(r.meta),
        relevance: r.relevance,
        impact: r.sentiment_impact ?? r.impact,
        impactSource: r.sentiment_impact !== null ? 'ai' : 'rules',
        ruleImpact: r.impact,
        reason: r.reason,
      });
    }
    return out;
  }

  /**
   * FD-INDEXWHY: how today's index was computed, from the same items and functions as the index: the heaviest
   * `EXPLAIN_ITEMS` items in full (with their score's details), the rest summed up.
   */
  async explainToday(tz: string, now = Date.now(), scope: IndexScope = null): Promise<TodayExplain> {
    const day = dayKey(now, tz);
    const window = dayBounds(day, tz);
    const asOf = Math.min(now, window.end);
    const items = await this.loadItems(window.start, window.end, scope);
    const tape = await this.tape(scope);
    const prior = await this.priorOf(day, tz, scope);
    const e = explainIndex(items, window, asOf, DEFAULT_INDEX_PARAMS, tape, prior);
    const shown = e.items.slice(0, EXPLAIN_ITEMS);
    const rest = e.items.slice(EXPLAIN_ITEMS);
    const why = await this.whyOf(shown.map((it) => it.id), scope);
    const moved = effects(items, window, asOf, shown.map((it) => it.id), DEFAULT_INDEX_PARAMS, tape, prior);
    return {
      ...e,
      day,
      tz,
      asOf,
      params: DEFAULT_INDEX_PARAMS,
      rules: INDEX_RULES,
      items: shown.map((it) => ({ ...it, why: why.get(it.id) ?? null, ...(moved.get(it.id) ?? { without: e.total.value, effect: 0 }) })),
      rest: { count: rest.length, share: rest.reduce((a, it) => a + it.share, 0), contribution: rest.reduce((a, it) => a + it.contribution, 0) },
    };
  }

  /** Today in `tz` (every user sees the day of their own time zone, FD-USERS §2), in the common index or a user's. */
  async today(tz: string, now = Date.now(), scope: IndexScope = null, tape?: MarketTape | null): Promise<DaySentiment> {
    const day = dayKey(now, tz);
    const res = await this.computeDay(day, tz, now, true, scope, tape);
    await this.save(res, false, scope);
    return res;
  }

  /**
   * `today` as the Today page gets it (every minute): saved, then its drivers explained (FD-SCOREWHY, FD-WHYPLAIN) from
   * the same items, loaded once. The explanation is never stored with the snapshot.
   */
  async todayExplained(tz: string, now = Date.now(), scope: IndexScope = null): Promise<DaySentiment> {
    const day = dayKey(now, tz);
    const window = dayBounds(day, tz);
    const items = await this.loadItems(window.start, window.end, scope);
    const tape = await this.tape(scope);
    const prior = await this.priorOf(day, tz, scope);
    const res = await this.dayFrom(items, day, tz, now, true, tape, prior);
    await this.save(res, false, scope);
    await this.explainDrivers(res, scope, items, tape, prior);
    return res;
  }

  /** A frozen (final) day is never overwritten by a provisional one. */
  private async save(r: DaySentiment, final: boolean, scope: IndexScope = null): Promise<void> {
    const count = r.counts.positive + r.counts.neutral + r.counts.negative;
    // The common index and a user's: the same columns, the user's rows also keyed by the user.
    const [table, who, whoCol, whoVal] = scope === null ? ['daily_sentiment', '', '', ''] : ['ai_daily_sentiment', 'user_id = @u AND ', 'user_id, ', '@u, '];
    await this.db.run(
      `UPDATE ${table} SET value = @value, raw = @raw, confidence = @confidence, counts = @counts, breakdown = @breakdown, drivers = @drivers,
         computed_at = @computed_at, final = @final, carry = @carry
       WHERE ${who}day = @day AND tz = @tz AND (final = 0 OR @final = 1);
       IF @@ROWCOUNT = 0 AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${who}day = @day AND tz = @tz)
         INSERT INTO ${table}(${whoCol}day, tz, value, raw, confidence, counts, breakdown, drivers, computed_at, final, carry)
         VALUES (${whoVal}@day, @tz, @value, @raw, @confidence, @counts, @breakdown, @drivers, @computed_at, @final, @carry)`,
      {
        ...(scope === null ? {} : { u: scope }),
        day: r.day,
        tz: r.tz,
        value: r.index,
        raw: r.raw,
        confidence: r.confidence,
        counts: JSON.stringify({ ...r.counts, total: count }),
        breakdown: JSON.stringify(r.breakdown),
        drivers: JSON.stringify(r.drivers),
        computed_at: Date.now(),
        final: final ? 1 : 0,
        carry: r.carry,
      },
    );
  }

  /**
   * `refreshZone` for every time zone in use (the common index), then for each user with an index of their own (their AI
   * scores the news, their stock news are limited, their watch lists have other coins: FIX-CRYPTOMOVE), in their time
   * zone; the common days frozen, without repeats.
   */
  async refresh(now = Date.now()): Promise<{ finalized: string[] }> {
    const finalized = new Set<string>();
    for (const tz of await this.settings.timezones()) for (const d of (await this.refreshZone(tz, now)).finalized) finalized.add(d);
    const coins = await this.coinsOf().catch(() => new Map<number, string[]>());
    const withCoins = [...coins.entries()].filter(([, c]) => ownCoins(c)).map(([id]) => id);
    const own = new Set([...(this.ai ? await this.ai.scoringUsers() : []), ...(await usersWithStockScope(this.db)), ...withCoins]);
    for (const userId of own) {
      await this.refreshZone((await this.settings.forUser(userId)).timezone, now, userId);
    }
    return { finalized: [...finalized].sort() };
  }

  /**
   * Recomputes today and freezes every elapsed day that has news but no final snapshot yet — after the
   * grace period and once its news are all scored (days older than 3 days are frozen regardless). FD-MARKETMOVE: only
   * with every index's data, so that no day is frozen without the market's reaction.
   */
  async refreshZone(tz: string, now = Date.now(), scope: IndexScope = null): Promise<{ today: DaySentiment; finalized: string[] }> {
    const todayKey = dayKey(now, tz);
    const finalized: string[] = [];
    const { tape, settled: complete } = await this.tapeOf(scope);
    // Days before Sentiq started collecting only hold the few items the feeds still carried (backlog):
    // they would enter the history as if complete, so history starts on the first collection day. A user's own index
    // starts on the first day their AI scored: before it, theirs would be the common one again.
    // A user whose index differs only by the stock news filter (no AI of their own) starts with the common one.
    const aiOwn = scope !== null && this.ai !== null && (await this.ai.isScoring(scope));
    const span =
      !aiOwn
        ? await this.db.get<{ t: number | null; f: number | null }>('SELECT min(published_at) AS t, min(fetched_at) AS f FROM news')
        : await this.db.get<{ t: number | null; f: number | null }>(
            'SELECT min(n.published_at) AS t, min(n.fetched_at) AS f FROM news_ai_scores a JOIN news n ON n.id = a.news_id WHERE a.user_id = ?',
            [scope],
          );
    const oldest = span?.t ?? null;
    if (oldest !== null && span?.f !== null && span?.f !== undefined) {
      let day = dayKey(Math.max(oldest, span.f), tz);
      const floor = addDays(todayKey, -MAX_FINALIZE_DAYS);
      if (day < floor) day = floor;
      if (scope !== null) {
        // A user's own index is new: the day the retention already thinned out is not computed (FD-IMPACT §3).
        const { retentionCutoff } = await readJobData(this.db, MAINTENANCE_JOB, { retentionCutoff: 0 });
        const complete = retentionCutoff > 0 ? addDays(dayKey(retentionCutoff, tz), 1) : '';
        if (day < complete) day = complete;
      }
      const finals = new Set(
        (scope === null
          ? await this.db.all<{ day: string }>('SELECT day FROM daily_sentiment WHERE tz = ? AND final = 1', [tz])
          : await this.db.all<{ day: string }>('SELECT day FROM ai_daily_sentiment WHERE user_id = ? AND tz = ? AND final = 1', [scope, tz])
        ).map((r) => r.day),
      );
      const settledBefore = addDays(dayKey(now - MAX_ITEM_AGE_MS, tz), -1);
      for (; day < todayKey; day = addDays(day, 1)) {
        const empty = `${scope ?? ''}|${tz}|${day}`;
        if (finals.has(day) || this.emptyDays.has(empty)) continue;
        const r = await this.computeDay(day, tz, now, false, scope, tape);
        if (r.counts.positive + r.counts.neutral + r.counts.negative === 0 && r.counts.pending === 0) {
          if (day < settledBefore) this.emptyDays.add(empty);
          continue;
        }
        const settled = day < settledBefore;
        const ready = now >= dayBounds(day, tz).end + FINALIZE_GRACE_MS && r.counts.pending === 0;
        if ((!ready && !settled) || !complete) {
          await this.save(r, false, scope); // provisional: still visible in the history, recomputed on the next refresh
          continue;
        }
        await this.save(r, true, scope);
        if (scope === null) finalized.push(day);
      }
    }
    return { today: await this.today(tz, now, scope, tape), finalized };
  }

  /** The days of the common index, or of a user's own where they have one (the common one fills the days before). */
  async history(days: number, tz: string, now = Date.now(), scope: IndexScope = null): Promise<HistoryPoint[]> {
    const todayKey = dayKey(now, tz);
    const from = addDays(todayKey, -(days - 1));
    type Row = { day: string; value: number; confidence: string; counts: string; final: number };
    const point = (r: Row): HistoryPoint => {
      let count = 0;
      try {
        count = (JSON.parse(r.counts) as { total?: number }).total ?? 0;
      } catch {
        count = 0;
      }
      return { day: r.day, index: r.value, confidence: r.confidence, count, final: r.final === 1 };
    };
    const common = await this.db.all<Row>('SELECT day, value, confidence, counts, final FROM daily_sentiment WHERE tz = ? AND day >= ? AND day <= ? ORDER BY day', [tz, from, todayKey]);
    if (scope === null) return common.map(point);
    const own = await this.db.all<Row>(
      'SELECT day, value, confidence, counts, final FROM ai_daily_sentiment WHERE user_id = ? AND tz = ? AND day >= ? AND day <= ? ORDER BY day',
      [scope, tz, from, todayKey],
    );
    const byDay = new Map(common.map((r) => [r.day, point(r)]));
    for (const r of own) byDay.set(r.day, point(r));
    return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  }

  /**
   * Rebuilds the snapshots from the stored news (the admin's tool, and `upgradeHistory`), in every time zone in use
   * or with snapshots.
   * Days the retention has already thinned out keep the value they had: their news are partly gone, so a new
   * computation would be wrong (FD-IMPACT §3).
   */
  async recomputeHistory(now = Date.now()): Promise<string[]> {
    const { retentionCutoff } = await readJobData(this.db, MAINTENANCE_JOB, { retentionCutoff: 0 });
    // Also the zones nobody uses now: whoever picks one again gets days computed the current way (refresh rebuilds
    // the missing ones), never an older weighing next to a newer one.
    const stored = (await this.db.all<{ tz: string }>('SELECT DISTINCT tz FROM daily_sentiment UNION SELECT DISTINCT tz FROM ai_daily_sentiment')).map((r) => r.tz);
    for (const tz of new Set([...(await this.settings.timezones()), ...stored])) {
      // The day holding the threshold lost its earlier news: the first complete day is the next one.
      const from = retentionCutoff > 0 ? addDays(dayKey(retentionCutoff, tz), 1) : '';
      await this.db.run('DELETE FROM daily_sentiment WHERE tz = ? AND day >= ?', [tz, from]);
      await this.db.run('DELETE FROM ai_daily_sentiment WHERE tz = ? AND day >= ?', [tz, from]);
    }
    this.emptyDays.clear();
    return (await this.refresh(now)).finalized;
  }

  /** Recomputes the history once after the weighing changed (INDEX_VERSION); true when it did. */
  async upgradeHistory(now = Date.now()): Promise<boolean> {
    const state = await readJobData(this.db, DAILY_JOB, { indexVersion: 1 });
    if (state.indexVersion >= INDEX_VERSION) return false;
    // FD-MARKETMOVE: the history is rebuilt with the market's reaction; without the indices' data, on a later run.
    if (!(await this.tapeOf(null)).settled) return false;
    await this.recomputeHistory(now);
    await writeJobData(this.db, DAILY_JOB, { ...state, indexVersion: INDEX_VERSION });
    return true;
  }
}
