// JSON API routes (TD §11). Every input is validated with zod. Every route runs for a signed-in user (FD-USERS):
// favourites, settings, accounts and custom events are that user's own; news, sentiment and market data are common.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { indexById, indexId, LISTED_SYMBOL_RE } from '../../shared/indices.ts';
import { DAY_MS, dayKey, isDayKey, isTimeframe, tfSeconds, type Timeframe } from '../../shared/time.ts';
import type { AppContext } from '../context.ts';
import { readContext } from '../market/context.ts';
import { coinLogo } from '../market/logos.ts';
import { logoPicture } from '../market/stock-logos.ts';
import { periodStart, STATS_PERIODS, type StatsPeriod } from '../exchange/trade-stats.ts';
import { dollarRate, isVirtual, mergeAllHistory, orderAccounts, sumPortfolios, sumStats, type AllAccount } from '../exchange/all-accounts.ts';
import { readPrice } from '../market/quote.ts';
import { rateInto, sumsCurrency as sumsCurrencyOf, tradeDays } from '../exchange/trade-days.ts';
import { mergeHistory, OPEN_BEFORE_MS, withJournal, type TradeHistory } from '../exchange/trade-history.ts';
import { CreditBudget, defaultStockAliases, STOCK_SYMBOL_RE, TD_PLAN_JOB, TwelveDataClient } from '../market/stocks.ts';
import { reclassifySource } from '../news/ingest.ts';
import { encodeCategories, sourceCategories } from '../news/categorize.ts';
import { READ_AS_LABEL, resolveSource, type ReadAs } from '../news/page-feed.ts';
import type { FeedTest } from '../../shared/api-types.ts';
import { queryNews, newsQuerySchema } from '../news/query.ts';
import { stockScopeFor } from '../news/stock-scope.ts';
import { memberIndex } from '../news/coin-registry.ts';
import type { MemberIndex } from '../news/coins.ts';
import { stocksOf, type SymbolKinds } from '../news/symbol-kinds.ts';
import type { Driver } from '../sentiment/daily-index.ts';
import { FILTER_INDICES } from '../../shared/stock-indices.ts';
import { safeHttpUrl } from '../news/normalize.ts';
import { SOURCE_COLUMNS, syncStockSources, type SourceRow } from '../news/sources.ts';
import { BIN } from '../db/schema.ts';
import { formatIssues, TWELVEDATA_KEY_INVALID, TWELVEDATA_KEY_RE, ValidationError } from '../settings.ts';
import { AI_PROVIDERS } from '../../shared/ai.ts';
import { closeAllSchema, modifyTicketSchema, orderTicketSchema, reverseTicketSchema } from '../../shared/trading.ts';
import { COOLDOWN_MS, minutes } from '../auth/throttle.ts';
import { hashToken } from '../auth/sessions.ts';
import { PRESENCE_TAB_RE } from '../../shared/presence.ts';
import { CHALLENGE_TTL_MS, WEBAUTHN_COOKIE } from '../auth/passkeys.ts';
import { TradingError } from '../exchange/trading/types.ts';
import { me, sessionToken } from './auth.ts';
import { relyingParty } from './auth-routes.ts';
import { readCookie, setCookie } from './cookies.ts';
import { ConflictError, NotFoundError } from './errors.ts';
import { MAX_LISTS, MAX_SECTIONS, MAX_WATCHED, SECTION_KEY, type UnionChange, type WatchAdd } from '../watchlists/service.ts';
import { drawingsSchema } from '../../shared/drawings.ts';
import { profileLayoutSchema, profileNameSchema } from '../../shared/layout-profiles.ts';
import { CHART_SYMBOL_RE } from '../../shared/settings.ts';
import { describeAiError } from '../ai/types.ts';
import { mapExchangeError, MAX_ACCOUNTS_PER_USER, type AccountView } from '../exchange/accounts.ts';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const coinRe = /^[A-Z0-9]{1,15}$/;
/** A crypto pair as the charts ask for it (BASE/QUOTE, or a contract BASE/QUOTE:SETTLE). */
const PAIR_RE = /^[A-Z0-9]{1,15}\/[A-Z0-9]{1,15}(:[A-Z0-9]{1,15})?$/;
const DAY = 86_400_000;

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new ValidationError(`Cerere invalidă: ${formatIssues(r.error.issues)}`, r.error.issues);
  return r.data;
}

export async function registerRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { db } = ctx;
  /** The signed-in user's settings (their own time zone, market, indicators…). */
  const mine = (req: FastifyRequest) => ctx.settings.forUser(me(req).id);
  const sourceById = (id: string) => db.get<SourceRow>(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE id = ?`, [id]);

  /**
   * `added`: a stock the user has just put in the watchlist (its Nasdaq feed is fetched now). Only the admin's
   * adding turns a feed back on that the admin had turned off (the sources are the admin's, FD-USERS §2).
   */
  const afterWatchlistChange = async (added?: string, reenable = false) => {
    ctx.coins.invalidate();
    for (const sym of await syncStockSources(db, reenable ? added : undefined)) ctx.log.info(`news: removed the automatic feed of ${sym} (in nobody's favourites)`);
    // FD-WATCHLISTS: in the background (seconds on 7 days of news); the answer does not wait.
    ctx.retag.request();
    ctx.scheduler.nudge('scanner', 1000);
    if (added) {
      ctx.scheduler.nudge('news.fetch', 1000);
      ctx.scheduler.nudge('calendar.earnings', 2000);
    }
  };

  // ---------------- health ----------------
  app.get('/api/ping', async () => ({ ok: true }));

  // FD-KEYIDLE: a tab in use beats (`here`), a hidden, closed or unused one leaves; the keys work only with a beat.
  app.post('/api/presence', async (req) => {
    const p = parse(z.object({ tab: z.string().regex(PRESENCE_TAB_RE), here: z.boolean() }), req.body);
    const session = hashToken(sessionToken(req) ?? '');
    if (!p.here) {
      await ctx.presence.leave(session, p.tab);
      return { ok: true };
    }
    // Back after a while: their AI's news, their shares' signals and their plan at once, not at the jobs' next turn.
    if (await ctx.presence.beat(session, p.tab)) {
      ctx.scheduler.nudge('sentiment.ai', 1000);
      ctx.scheduler.nudge('scanner', 2000);
      ctx.scheduler.nudge(TD_PLAN_JOB, 3000);
    }
    return { ok: true };
  });

  app.get('/api/health', async () => {
    // Independent reads at once: each one is a trip to the database (TD-AZURE §12).
    const [jobs, jobsLeader, sources, pending, aiUsers, calendar, ff, info, news, tdUsers, here] = await Promise.all([
      ctx.scheduler.status(),
      ctx.scheduler.currentLeader(),
      db.all<SourceRow>(`SELECT ${SOURCE_COLUMNS} FROM sources ORDER BY category, name, id`),
      ctx.sentiment.pendingCount(),
      ctx.ai.scoringUsers(),
      ctx.calendar.lastUpdate(),
      ctx.calendar.ffState(),
      db.info(),
      db.get<{ n: number }>('SELECT count(*) AS n FROM news'),
      ctx.settings.usersWithKey('twelvedata'),
      ctx.presence.activeUsers(),
    ]);
    return {
      now: Date.now(),
      jobs,
      jobsLeader,
      sources: sources.map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        categories: sourceCategories(s),
        enabled: s.enabled === 1,
        lastAttemptAt: s.last_attempt_at,
        lastSuccessAt: s.last_success_at,
        lastNewItemAt: s.last_new_item_at,
        lastError: s.last_error,
        failures: s.failures,
        nextFetchAt: s.next_fetch_at,
        itemCount: s.item_count,
      })),
      // FD-AIKEYS: the common score is the local model's; some users have their own AI score the news too.
      // FD-KEYIDLE: of them, those using Sentiq now (only their keys work).
      sentiment: { engine: ctx.sentiment.engine().id, model: ctx.nli.status(), pending, aiUsers: aiUsers.length, aiActive: aiUsers.filter((id) => here.has(id)).length },
      calendar: { ...calendar, ffBlockedUntil: ff.blockedUntil || null },
      db: { ...info, news: news?.n ?? 0 },
      // FD-TDKEYS: each user's own key; how many have one (their credits are theirs to see).
      twelveData: { users: tdUsers.length, active: tdUsers.filter((id) => here.has(id)).length },
    };
  });

  // ---------------- sentiment ----------------
  // The same news for everybody, cut into days of each user's own time zone; scored by the local model, or by the
  // user's own AI where they chose it (FD-AIKEYS).
  const scope = (req: FastifyRequest) => ctx.daily.scopeFor(me(req).id);
  /** The user's own AI scores the news (FD-AIKEYS): its score is shown where it gave one. */
  const ownAiScores = async (req: FastifyRequest) => ctx.ai.isScoring(me(req).id);
  // FD-NEWSKIND: which symbols of the news are companies' (the member index made once per version of the lists).
  let memberCache: { asOf: number; index: MemberIndex } | null = null;
  const symbolKinds = async () => {
    const m = await ctx.indexMembers.get();
    if (!memberCache || memberCache.asOf !== m.asOf) memberCache = { asOf: m.asOf, index: memberIndex(m) };
    const detector = await ctx.coins.get();
    return { members: memberCache.index, isCoin: (s: string) => detector.isCrypto(s) };
  };

  /**
   * FD-NEWSKIND: "Ce mișcă piața" with the companies among each story's symbols, for this user (their favourites first);
   * on copies: the day may be the one kept for everybody.
   */
  const withDriverStocks = async <T extends { drivers: { positive: Driver[]; negative: Driver[] } }>(req: FastifyRequest, day: T): Promise<T> => {
    const watched = await db.all<{ coin: string; kind: string }>('SELECT coin, kind FROM watchlist WHERE user_id = ?', [me(req).id]);
    const kinds: SymbolKinds = { ...(await symbolKinds()), watch: new Map(watched.map((r) => [r.coin, r.kind])) };
    const mark = (list: Driver[]) => list.map((d) => ({ ...d, stocks: stocksOf(d.coins ?? [], kinds) }));
    return { ...day, drivers: { positive: mark(day.drivers.positive), negative: mark(day.drivers.negative) } };
  };

  // FD-SCOREWHY / FD-WHYPLAIN: with "Ce mișcă piața" explained (after the snapshot is saved: never stored with it).
  app.get('/api/sentiment/today', async (req) => withDriverStocks(req, await ctx.daily.todayExplained((await mine(req)).timezone, Date.now(), await scope(req))));

  // FD-INDEXWHY: "Cum s-a calculat?": today's index step by step, for the same user and items as the card.
  app.get('/api/sentiment/today/explain', async (req) => ctx.daily.explainToday((await mine(req)).timezone, Date.now(), await scope(req)));

  app.get('/api/sentiment/history', async (req) => {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
    const tz = (await mine(req)).timezone;
    return { tz, points: await ctx.daily.history(days, tz, Date.now(), await scope(req)) };
  });

  app.get('/api/sentiment/day/:day', async (req) => {
    const { day } = parse(z.object({ day: z.string().refine(isDayKey, 'YYYY-MM-DD') }), req.params);
    return withDriverStocks(req, await ctx.daily.computeDay(day, (await mine(req)).timezone, Date.now(), true, await scope(req)));
  });

  app.post('/api/sentiment/rescore', async (req) => {
    const { hours } = parse(z.object({ hours: z.number().int().min(1).max(168).default(48) }), req.body ?? {});
    const reset = await ctx.sentiment.reset(Date.now() - hours * 3_600_000);
    ctx.scheduler.nudge('sentiment.score', 0);
    return { reset };
  });

  app.post('/api/sentiment/recompute-history', async () => ({ finalized: await ctx.daily.recomputeHistory() }));

  // ---------------- news ----------------
  // FD-INDEXNEWS: the indices the stock news can be limited to, with how many companies and the lists' date.
  app.get('/api/stock-indices', async () => {
    const m = await ctx.indexMembers.get();
    return { asOf: m.asOf, indices: FILTER_INDICES.map((f) => ({ ...f, count: m.members[f.id].length })) };
  });

  app.get('/api/news', async (req) =>
    queryNews(
      db,
      parse(newsQuerySchema, req.query),
      (await mine(req)).timezone,
      me(req).id,
      Date.now(),
      await ownAiScores(req),
      await stockScopeFor(db, ctx.settings, me(req).id),
      await symbolKinds(),
    ),
  );

  // FD-NEWSMAG §5: one story (an article page opened from a link), its picture through Sentiq, its article's text.
  const newsId = (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new NotFoundError('Știrea nu mai există');
    return id;
  };
  app.get('/api/news/:id', async (req) => {
    const id = newsId(req);
    const page = await queryNews(db, parse(newsQuerySchema, { id }), (await mine(req)).timezone, me(req).id, Date.now(), await ownAiScores(req), null, await symbolKinds());
    const item = page.items[0];
    if (!item) throw new NotFoundError('Știrea nu mai există');
    return item;
  });
  app.get('/api/news/:id/image', async (req, reply) => {
    const picture = await ctx.newsMedia.image(newsId(req));
    if (!picture) return reply.code(404).header('Cache-Control', 'private, max-age=300').type('text/plain; charset=utf-8').send('');
    return reply
      .header('Cache-Control', 'private, max-age=604800, immutable')
      .header('Content-Security-Policy', "default-src 'none'")
      .header('X-Content-Type-Options', 'nosniff')
      .type(picture.type)
      .send(Buffer.from(picture.bytes));
  });
  app.get('/api/news/:id/article', async (req) => {
    const { fresh } = parse(z.object({ fresh: z.enum(['0', '1']).optional() }), req.query ?? {});
    const article = await ctx.newsMedia.article(newsId(req), fresh === '1');
    if (!article) throw new NotFoundError('Știrea nu mai există');
    return article;
  });

  // ---------------- sources ----------------
  const CATEGORY = z.enum(['crypto', 'macro', 'geopolitics', 'stocks']);
  // FD-MULTICAT: one category, or several (`categories`; "General" is all four).
  const CATEGORIES = z.array(CATEGORY, { error: 'Alege cel puțin o categorie' }).min(1, 'Alege cel puțin o categorie').max(4);
  const sourceInput = z.object({
    name: z.string().trim().min(1).max(80),
    url: z.string().trim().url().max(500),
    category: CATEGORY.optional(),
    categories: CATEGORIES.optional(),
    weight: z.number().min(0.5).max(1.5).default(1),
  });

  /** FD-HTMLFEED: a feed, or a site's page read through its feed, sitemap, JSON-LD or headlines; what was found and how. */
  async function testFeed(url: string): Promise<FeedTest & { readAs: ReadAs | null; readUrl: string | null }> {
    const safe = safeHttpUrl(url);
    if (!safe) return { ok: false, count: 0, sample: [], error: 'Sunt acceptate doar adrese http(s)', readAs: null, readUrl: null };
    try {
      const r = await resolveSource(safe);
      return {
        ok: true,
        count: r.items.length,
        sample: r.items.slice(0, 5).map((i) => i.title),
        method: READ_AS_LABEL[r.readAs ?? 'feed'],
        dated: r.items.filter((i) => i.publishedAt !== null).length,
        ...(r.note ? { note: r.note } : {}),
        readAs: r.readAs,
        readUrl: r.readUrl,
      };
    } catch (err) {
      return { ok: false, count: 0, sample: [], error: (err as Error).message, readAs: null, readUrl: null };
    }
  }

  app.get('/api/sources', async () => db.all<SourceRow>(`SELECT ${SOURCE_COLUMNS} FROM sources ORDER BY category, name, id`));

  app.post('/api/sources/test', async (req) => {
    const { url } = parse(z.object({ url: z.string().trim().url().max(500) }), req.body);
    const { readAs: _r, readUrl: _u, ...t } = await testFeed(url);
    return t;
  });

  app.post('/api/sources', async (req) => {
    const s = parse(
      sourceInput
        .extend({ skipTest: z.boolean().default(false) })
        .refine((x) => x.category !== undefined || x.categories !== undefined, { message: 'Alege cel puțin o categorie', path: ['categories'] }),
      req.body,
    );
    const url = safeHttpUrl(s.url);
    if (!url) throw new ValidationError('Sunt acceptate doar adrese http(s)');
    const taken = () => db.get('SELECT id FROM sources WHERE url = ?', [url]);
    if (await taken()) throw new ConflictError('Feed-ul este deja adăugat');
    // FD-HTMLFEED: how it reads (a feed, or a site's page), kept for every reading after.
    let how: { readAs: ReadAs | null; readUrl: string | null } = { readAs: null, readUrl: null };
    if (!s.skipTest) {
      const t = await testFeed(url);
      if (!t.ok) throw new ValidationError(`Sursa nu poate fi citită: ${t.error ?? 'nu conține articole'}`);
      how = t;
    }
    const id = `custom-${createHash('sha1').update(url).digest('hex').slice(0, 10)}`;
    // Checked again with the insert: the same feed added twice at once is added once.
    await db.tx(async () => {
      if ((await taken()) || (await sourceById(id))) throw new ConflictError('Feed-ul este deja adăugat');
      const cats = encodeCategories(s.categories ?? [s.category as NonNullable<typeof s.category>]);
      await db.run('INSERT INTO sources(id, name, url, category, categories, read_as, read_url, enabled, weight, builtin) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 0)', [
        id,
        s.name,
        url,
        cats.category,
        cats.categories,
        how.readAs,
        how.readUrl,
        s.weight,
      ]);
    });
    ctx.scheduler.nudge('news.fetch', 500);
    return sourceById(id);
  });

  app.put('/api/sources/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string().max(80) }), req.params);
    const patch = parse(
      z.object({
        enabled: z.boolean().optional(),
        weight: z.number().min(0.5).max(1.5).optional(),
        name: z.string().trim().min(1).max(80).optional(),
        category: CATEGORY.optional(),
        categories: CATEGORIES.optional(),
      }),
      req.body,
    );
    const wanted = patch.categories ?? (patch.category !== undefined ? [patch.category] : undefined);
    let changed = false;
    await db.tx(async () => {
      const src = await sourceById(id);
      if (!src) throw new NotFoundError(`Sursa ${id} nu există`);
      if (src.builtin && (patch.name !== undefined || wanted !== undefined)) throw new ValidationError('La sursele implicite poți schimba doar activarea și ponderea');
      const cats = wanted ? encodeCategories(wanted) : null;
      changed = cats !== null && sourceCategories(cats).join(',') !== sourceCategories(src).join(',');
      await db.run(
        `UPDATE sources SET enabled = COALESCE(?, enabled), weight = COALESCE(?, weight), name = COALESCE(?, name), category = COALESCE(?, category),
           categories = CASE WHEN ? = 1 THEN ? ELSE categories END,
           next_fetch_at = CASE WHEN ? = 1 THEN 0 ELSE next_fetch_at END, failures = CASE WHEN ? = 1 THEN 0 ELSE failures END
         WHERE id = ?`,
        [
          patch.enabled === undefined ? null : patch.enabled ? 1 : 0,
          patch.weight ?? null,
          patch.name ?? null,
          cats?.category ?? null,
          cats ? 1 : 0,
          cats?.categories ?? null,
          patch.enabled ? 1 : 0,
          patch.enabled ? 1 : 0,
          id,
        ],
      );
      // One category for all: the stored news take it now (their weighing follows below, as for several).
      if (changed && cats && !cats.categories) await db.run('UPDATE news SET category = ? WHERE source_id = ?', [cats.category, id]);
    });
    // FD-MULTICAT: other categories, so the stored news are classified again (category, relevance, importance, flags).
    if (changed) await reclassifySource(db, id, await ctx.coins.get(), await ctx.coins.classifier());
    if (patch.enabled) ctx.scheduler.nudge('news.fetch', 500);
    return sourceById(id);
  });

  app.delete('/api/sources/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string().max(80) }), req.params);
    await db.tx(async () => {
      const src = await db.get<Pick<SourceRow, 'url' | 'builtin' | 'auto'>>('SELECT url, builtin, auto FROM sources WHERE id = ?', [id]);
      if (!src) throw new NotFoundError(`Sursa ${id} nu există`);
      // FIX-SOURCEDELETE (the user, 20 Nov 2026: a source that no longer works, deleted for good): a built-in or a stock's
      // automatic feed is remembered as deleted, so the start and the watch lists never bring it back. Its news go
      // with it (ON DELETE CASCADE).
      if (src.builtin || src.auto) {
        await db.run('IF NOT EXISTS (SELECT 1 FROM deleted_sources WHERE source_id = ?) INSERT INTO deleted_sources(source_id, url, deleted_at) VALUES (?, ?, ?)', [id, id, src.url, Date.now()]);
      }
      await db.run('DELETE FROM sources WHERE id = ?', [id]);
    });
    return { ok: true };
  });

  // ---------------- watchlist (coins and, since FD-SENTIQ §4.1, stocks; since FD-INDICES, indices) ----------------
  // FD-WATCHLISTS: the symbols live in named lists; `/api/watchlist` is all of them together (what the rest of the app
  // follows) and its older changing routes work on the lists, for a tab opened before the update.
  const aliasesSchema = z.array(z.string().trim().min(3).max(40)).max(10);
  // A ticker of any kind (BTC, AAPL, BRK.B, ^SPX), for the routes that address an existing row.
  const symbolRe = /^\^?[A-Z0-9][A-Z0-9.-]{0,14}$/;
  const watchAddSchema = z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('crypto'),
      coin: z.string().trim().toUpperCase().regex(coinRe),
      quote: z.string().trim().toUpperCase().regex(coinRe).default('USDT'),
      aliases: aliasesSchema.default([]),
    }),
    z.object({
      kind: z.literal('stock'),
      coin: z.string().trim().toUpperCase().regex(STOCK_SYMBOL_RE),
      name: z.string().trim().max(120).optional(),
      exchange: z.string().trim().toUpperCase().max(20).optional(),
      aliases: aliasesSchema.optional(),
    }),
    // FD-INDICES: one of the catalog's, by its symbol ("SPX") or id ("^SPX"); kept under the id.
    z.object({
      kind: z.literal('index'),
      coin: z
        .string()
        .max(10)
        .transform((v, c) => indexId(v) ?? (c.addIssue({ code: 'custom', message: 'Indice necunoscut' }), z.NEVER)),
      aliases: aliasesSchema.optional(),
    }),
  ]);
  // Older clients send no kind. FD-NOFX: forex and commodities are out of the app (the schema refuses them).
  const watchAdd = async (_userId: number, body: unknown): Promise<WatchAdd> => parse(watchAddSchema, { kind: 'crypto', ...((body ?? {}) as object) });
  const listWatchlist = async (userId: number) => (await ctx.watchlists.view(userId)).items;
  /** The rest of the app hears of a symbol new to the user or no longer followed (FD-AUTOFEED, FD-WATCHLISTS §6). */
  const afterUnion = async (user: { role: string }, change: UnionChange) => {
    const stock = change.added.find((a) => a.kind === 'stock');
    if (stock) await afterWatchlistChange(stock.coin, user.role === 'admin');
    else if (change.added.length > 0 || change.gone.length > 0) await afterWatchlistChange();
  };
  const listParam = (req: FastifyRequest) => parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id;
  const coinsBody = z.object({ coins: z.array(z.string().regex(symbolRe)).min(1).max(MAX_WATCHED) });

  app.get('/api/watchlist', async (req) => listWatchlist(me(req).id));

  app.post('/api/watchlist', async (req) => {
    const user = me(req);
    const w = await watchAdd(user.id, req.body);
    const r = await ctx.watchlists.add(user.id, await ctx.watchlists.firstListId(user.id), w);
    await afterUnion(user, r);
    return r.items;
  });

  app.put('/api/watchlist/order', async (req) => {
    const user = me(req);
    const { coins } = parse(z.object({ coins: z.array(z.string().regex(symbolRe)).max(MAX_WATCHED) }), req.body);
    return (await ctx.watchlists.orderItems(user.id, await ctx.watchlists.firstListId(user.id), coins)).items;
  });

  app.put('/api/watchlist/:coin', async (req) => {
    const user = me(req);
    const { coin } = parse(z.object({ coin: z.string().toUpperCase().regex(symbolRe) }), req.params);
    const patch = parse(z.object({ quote: z.string().trim().toUpperCase().regex(coinRe).optional(), aliases: aliasesSchema.optional() }), req.body);
    await db.tx(async () => {
      const row = await db.get<{ kind: string }>('SELECT kind FROM watchlist WHERE user_id = ? AND coin = ?', [user.id, coin]);
      if (!row) throw new NotFoundError(`${coin} nu este urmărit`);
      if (row.kind !== 'crypto' && patch.quote !== undefined && patch.quote !== 'USD') throw new ValidationError(row.kind === 'index' ? 'Indicii sunt cotați în USD' : 'Acțiunile sunt cotate în USD');
      await db.run('UPDATE watchlist SET quote = COALESCE(?, quote), aliases = COALESCE(?, aliases) WHERE user_id = ? AND coin = ?', [
        patch.quote ?? null,
        patch.aliases ? JSON.stringify(patch.aliases) : null,
        user.id,
        coin,
      ]);
    });
    await afterWatchlistChange();
    return listWatchlist(user.id);
  });

  app.delete('/api/watchlist/:coin', async (req) => {
    const user = me(req);
    const { coin } = parse(z.object({ coin: z.string().toUpperCase().regex(symbolRe) }), req.params);
    const r = await ctx.watchlists.removeEverywhere(user.id, coin);
    if (r.done === 0) throw new NotFoundError(`${coin} nu este urmărit`);
    await afterUnion(user, r);
    return r.items;
  });

  // ---------------- watch lists (FD-WATCHLISTS) ----------------
  const listNameBody = z.object({ name: z.string().max(200) });

  app.get('/api/watchlists', async (req) => ctx.watchlists.view(me(req).id));

  app.post('/api/watchlists', async (req) => ctx.watchlists.create(me(req).id, parse(listNameBody, req.body).name));

  app.put('/api/watchlists/order', async (req) => {
    const { ids } = parse(z.object({ ids: z.array(z.number().int().positive()).max(MAX_LISTS) }), req.body);
    return ctx.watchlists.orderLists(me(req).id, ids);
  });

  app.put('/api/watchlists/:id', async (req) => ctx.watchlists.rename(me(req).id, listParam(req), parse(listNameBody, req.body).name));

  app.delete('/api/watchlists/:id', async (req) => {
    const user = me(req);
    const r = await ctx.watchlists.remove(user.id, listParam(req));
    await afterUnion(user, r);
    return r;
  });

  app.post('/api/watchlists/:id/items', async (req) => {
    const user = me(req);
    const r = await ctx.watchlists.add(user.id, listParam(req), await watchAdd(user.id, req.body));
    await afterUnion(user, r);
    return r;
  });

  // FD-TVLAYOUT: the whole order with the sections (`entries`), or the symbols alone (`coins`, a client before it).
  const entryRe = new RegExp(`^(?:${SECTION_KEY}[1-9][0-9]{0,9}|${symbolRe.source.slice(1, -1)})$`);
  app.put('/api/watchlists/:id/items/order', async (req) => {
    const body = parse(
      z.union([z.object({ entries: z.array(z.string().regex(entryRe)).max(MAX_WATCHED + MAX_SECTIONS) }), z.object({ coins: z.array(z.string().regex(symbolRe)).max(MAX_WATCHED) })]),
      req.body,
    );
    return 'entries' in body ? ctx.watchlists.orderEntries(me(req).id, listParam(req), body.entries) : ctx.watchlists.orderItems(me(req).id, listParam(req), body.coins);
  });

  // FD-TVLAYOUT §4: the section titles of a list.
  const sectionParam = (req: FastifyRequest) => parse(z.object({ id: z.coerce.number().int().positive(), sid: z.coerce.number().int().positive() }), req.params);
  const sectionTitleBody = z.string().max(200);
  app.post('/api/watchlists/:id/sections', async (req) => {
    const b = parse(
      z.object({
        title: sectionTitleBody,
        coin: z.string().regex(symbolRe).optional(),
        section: z.number().int().positive().optional(),
        where: z.enum(['above', 'below']),
      }),
      req.body,
    );
    if ((b.coin === undefined) === (b.section === undefined)) throw new ValidationError('Alege un simbol sau o secțiune lângă care să stea');
    return ctx.watchlists.addSection(me(req).id, listParam(req), b.title, b.coin !== undefined ? { coin: b.coin } : { section: b.section as number }, b.where);
  });
  app.put('/api/watchlists/:id/sections/:sid', async (req) => {
    const { id, sid } = sectionParam(req);
    const b = parse(z.object({ title: sectionTitleBody.optional(), collapsed: z.boolean().optional() }), req.body);
    return ctx.watchlists.updateSection(me(req).id, id, sid, b);
  });
  app.delete('/api/watchlists/:id/sections/:sid', async (req) => {
    const { id, sid } = sectionParam(req);
    return ctx.watchlists.removeSection(me(req).id, id, sid);
  });

  // ---------------- FD-TVLAYOUT §3: the drawings of a chart's symbol ----------------
  const drawingSymbol = z.string().regex(CHART_SYMBOL_RE);
  app.get('/api/drawings', async (req) => ctx.drawings.get(me(req).id, parse(z.object({ symbol: drawingSymbol }), req.query).symbol));
  app.put('/api/drawings', async (req) => {
    const b = parse(z.object({ symbol: drawingSymbol, drawings: drawingsSchema }), req.body);
    return ctx.drawings.put(me(req).id, b.symbol, b.drawings);
  });

  // ---------------- FD-LAYOUTPROFILES: the named profiles of the Charts screen ----------------
  app.get('/api/chart-profiles', async (req) => ctx.chartProfiles.list(me(req).id));
  app.post('/api/chart-profiles', async (req) => {
    const b = parse(z.object({ name: profileNameSchema, layout: profileLayoutSchema, replace: z.boolean().default(false) }).strict(), req.body);
    return ctx.chartProfiles.create(me(req).id, b.name, b.layout, b.replace);
  });
  // Exactly one: the charts („Salvează”) or the name („Redenumește”).
  app.put('/api/chart-profiles/:id', async (req) => {
    const id = parse(idParam, req.params).id;
    const b = parse(z.union([z.object({ layout: profileLayoutSchema }).strict(), z.object({ name: profileNameSchema }).strict()]), req.body);
    return 'layout' in b ? ctx.chartProfiles.save(me(req).id, id, b.layout) : ctx.chartProfiles.rename(me(req).id, id, b.name);
  });
  app.delete('/api/chart-profiles/:id', async (req) => ctx.chartProfiles.remove(me(req).id, parse(idParam, req.params).id));

  app.post('/api/watchlists/:id/items/copy', async (req) => {
    const { coins, to } = parse(coinsBody.extend({ to: z.number().int().positive() }), req.body);
    return ctx.watchlists.copy(me(req).id, listParam(req), to, coins);
  });

  app.post('/api/watchlists/:id/items/move', async (req) => {
    const { coins, to } = parse(coinsBody.extend({ to: z.number().int().positive() }), req.body);
    return ctx.watchlists.move(me(req).id, listParam(req), to, coins);
  });

  app.post('/api/watchlists/:id/items/delete', async (req) => {
    const user = me(req);
    const { coins } = parse(coinsBody, req.body);
    const r = await ctx.watchlists.removeItems(user.id, listParam(req), coins);
    await afterUnion(user, r);
    return r;
  });

  // FD-WATCHLISTS §3: the "Date financiare" popup of a symbol (its description as the source wrote it: no translation).
  const profileQuery = z.object({ kind: z.enum(['crypto', 'stock', 'index']), symbol: z.string().trim().toUpperCase().regex(symbolRe) });
  const nameOf = async (userId: number, coin: string) => (await db.get<{ name: string | null }>('SELECT name FROM watchlist WHERE user_id = ? AND coin = ?', [userId, coin]))?.name ?? null;

  app.get('/api/symbols/profile', async (req) => {
    const q = parse(profileQuery, req.query);
    return ctx.profiles.profile(q.kind, q.symbol, await nameOf(me(req).id, q.symbol));
  });

  // ---------------- calendar ----------------
  app.get('/api/calendar', async (req) => {
    const q = parse(
      z.object({
        from: z.coerce.number().int().nonnegative(),
        to: z.coerce.number().int().positive(),
        impact: z.string().max(100).optional(),
        currencies: z.string().max(200).optional(),
        earnings: z.enum(['0', '1']).optional(),
      }),
      req.query,
    );
    if (q.to <= q.from || q.to - q.from > 62 * DAY) throw new ValidationError('Interval invalid (maximum 62 de zile)');
    const list = (s?: string) =>
      s
        ? s
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : undefined;
    const st = await ctx.calendar.ffState();
    return {
      events: await ctx.calendar.query({
        userId: me(req).id,
        from: q.from,
        to: q.to,
        impacts: list(q.impact),
        currencies: list(q.currencies)?.map((c) => c.toUpperCase()),
        earnings: q.earnings !== '0',
      }),
      updated: await ctx.calendar.lastUpdate(),
      ffBlockedUntil: st.blockedUntil > Date.now() ? st.blockedUntil : null,
      ffWeeks: st.weeks,
    };
  });

  app.post('/api/calendar/custom', async (req) => ({ id: await ctx.calendar.addCustom(me(req).id, req.body) }));

  app.delete('/api/calendar/custom/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    if (!(await ctx.calendar.deleteCustom(me(req).id, id))) throw new NotFoundError('Evenimentul nu există');
    return { ok: true };
  });

  // ---------------- market ----------------
  // FD-YAHOOLIVE: a share chart's last candles, asked every second (the one forming moves with Yahoo's price stream): the
  // same candles as /api/market/candles (its kept bars, nothing read again for it), only the last three.
  app.get('/api/market/live', async (req) => {
    const q = parse(
      z.object({
        symbol: z.string().trim().toUpperCase().regex(STOCK_SYMBOL_RE),
        tf: z
          .string()
          .refine(isTimeframe, 'Unsupported timeframe')
          .refine((tf) => tfSeconds(tf as Timeframe) < 86_400, 'Doar intraday'),
      }),
      req.query,
    );
    return ctx.stocks.liveTail(q.symbol, q.tf as Timeframe, me(req).id);
  });

  app.get('/api/market/candles', async (req) => {
    const s = await ctx.marketSource.forUser(me(req).id);
    const { asset } = parse(z.object({ asset: z.enum(['crypto', 'stock', 'index']).default('crypto') }).passthrough(), req.query);
    if (asset === 'index') {
      // FD-INDICES: daily and weekly candles of one of the catalog's indices ("SPX" or "^SPX").
      const q = parse(
        z.object({
          symbol: z
            .string()
            .max(10)
            .transform((v, c) => indexId(v) ?? (c.addIssue({ code: 'custom', message: 'Indice necunoscut' }), z.NEVER)),
          tf: z.string().refine(isTimeframe, 'Unsupported timeframe'),
          limit: z.coerce.number().int().min(50).max(5000).default(s.candles),
        }),
        req.query,
      );
      return ctx.stocks.candles(q.symbol, q.tf as Timeframe, q.limit, me(req).id, true);
    }
    if (asset === 'stock') {
      // FD-SENTIQ §4.3: a share by its ticker (Twelve Data with the user's own key, FD-TDKEYS; otherwise Nasdaq daily).
      const q = parse(
        z.object({
          symbol: z.string().trim().toUpperCase().regex(STOCK_SYMBOL_RE),
          tf: z.string().refine(isTimeframe, 'Unsupported timeframe'),
          limit: z.coerce.number().int().min(50).max(5000).default(s.candles),
        }),
        req.query,
      );
      return ctx.stocks.candles(q.symbol, q.tf as Timeframe, q.limit, me(req).id, true);
    }
    const q = parse(
      z.object({
        // FD-MARKETSRC: chosen here per user and pair; an explicit one (an open tab from before) is still served.
        exchange: z.string().max(20).optional(),
        symbol: z.string().regex(PAIR_RE),
        tf: z.string().refine(isTimeframe, 'Unsupported timeframe'),
        limit: z.coerce.number().int().min(50).max(5000).default(s.candles),
      }),
      req.query,
    );
    const exchange = q.exchange ?? (await ctx.marketSource.forSymbol(me(req).id, q.symbol));
    return ctx.market.candles(exchange, q.symbol, q.tf as Timeframe, q.limit);
  });

  /** FD-MARKETSRC: where the user's crypto prices come from (for one pair, when given) and that exchange's timeframes. */
  app.get('/api/market/source', async (req) => {
    const u = me(req);
    const { symbol } = parse(z.object({ symbol: z.string().regex(PAIR_RE).optional() }), req.query);
    const s = await ctx.marketSource.forUser(u.id);
    const exchange = symbol ? await ctx.marketSource.forSymbol(u.id, symbol) : s.exchange;
    return { exchange, userExchange: s.exchange, connected: s.connected, defaultExchange: s.defaultExchange, candles: s.candles, timeframes: ctx.market.timeframes(exchange) };
  });

  // ---------------- stocks (FD-SENTIQ §4) ----------------
  const tickers = z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => [
      ...new Set(
        v
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ])
    // Shares and, since FD-INDICES, index ids (an unknown index comes back with its error, like an unknown share).
    .pipe(z.array(z.string().regex(LISTED_SYMBOL_RE)).min(1).max(50));

  /** The user's stock data (FD-TDKEYS): the timeframes their key gives, and its plan and credits. */
  app.get('/api/stocks/info', async (req) => {
    const u = me(req).id;
    const budget = ctx.stocks.budget(u);
    // Made on the user's first request: its stored plan and day count are read first.
    await budget.ready;
    return { timeframes: await ctx.stocks.timeframes(u), hasKey: await ctx.stocks.hasKey(u), market: await ctx.stocks.confirmedStatus(), budget: budget.status() };
  });

  app.get('/api/stocks/quotes', async (req) => {
    const { symbols } = parse(z.object({ symbols: tickers }), req.query);
    // FD-EXTHOURS: the shares in one CNBC request; Nasdaq (five at a time) only for those CNBC lacks. The order is kept.
    const out = [];
    for (let i = 0; i < symbols.length; i += 25) {
      const part = symbols.slice(i, i + 25);
      const got = await ctx.stocks.quoteMany(part);
      out.push(
        ...got.map((q, j) =>
          q instanceof Error ? { symbol: part[j] as string, name: null, last: null, change: null, changePct: null, status: null, fetchedAt: Date.now(), error: q.message.slice(0, 200) } : q,
        ),
      );
    }
    return out;
  });

  app.get('/api/stocks/search', async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().min(1).max(40) }), req.query);
    return ctx.stocks.search(q, me(req).id);
  });

  app.get('/api/stocks/spark', async (req) => {
    const { symbol } = parse(z.object({ symbol: z.string().trim().toUpperCase().regex(LISTED_SYMBOL_RE) }), req.query);
    return ctx.stocks.spark(symbol);
  });

  app.get('/api/market/symbols', async (req) => {
    const s = await ctx.marketSource.forUser(me(req).id);
    const q = parse(z.object({ exchange: z.string().max(20).optional(), q: z.string().trim().max(20).default('') }), req.query);
    if (q.exchange) return ctx.market.searchSymbols(q.exchange, q.q);
    // The user's exchange and the default one (whose pairs the charts fall back to), each pair once, the user's first.
    const lists = await Promise.all([...new Set([s.exchange, s.defaultExchange])].map((id) => ctx.market.searchSymbols(id, q.q).catch((err: Error) => (id === s.exchange ? Promise.reject(err) : []))));
    const seen = new Set<string>();
    return lists
      .flat()
      .filter((m) => !seen.has(m.symbol) && seen.add(m.symbol))
      .slice(0, 50);
  });

  app.get('/api/market/context', async () => readContext(db));

  // FD-SUMMARY: the user's day summary (today in their time zone), by their own AI (FD-AIKEYS).
  const summaryState = async (req: FastifyRequest) => {
    const u = me(req);
    const day = dayKey(Date.now(), (await mine(req)).timezone);
    const ai = await ctx.ai.config(u.id);
    return {
      summary: await ctx.summary.latest(u.id, day),
      hasKey: ai.key !== null,
      ai: { provider: ai.provider, model: ai.model },
      retryAt: await ctx.summary.retryAt(u.id, day),
    };
  };
  app.get('/api/summary', async (req) => summaryState(req));
  app.post('/api/summary', async (req) => {
    const u = me(req);
    await ctx.summary.generate(u.id, dayKey(Date.now(), (await mine(req)).timezone));
    return summaryState(req);
  });

  // FD-AIADVICE: the AI's view of a trade on the chart's symbol and timeframe, by the user's own AI.
  const adviceQuery = z
    .object({
      asset: z.enum(['crypto', 'stock']),
      symbol: z.string().trim().max(40),
      tf: z.string().refine(isTimeframe, 'Unsupported timeframe'),
    })
    .superRefine((v, c) => {
      const ok = v.asset === 'crypto' ? PAIR_RE.test(v.symbol) : STOCK_SYMBOL_RE.test(v.symbol.toUpperCase());
      if (!ok) c.addIssue({ code: 'custom', path: ['symbol'], message: 'Simbol necunoscut' });
    })
    .transform((v) => ({ asset: v.asset, symbol: v.asset === 'crypto' ? v.symbol : v.symbol.toUpperCase(), tf: v.tf as Timeframe }));
  const adviceState = async (req: FastifyRequest, q: z.infer<typeof adviceQuery>) => {
    const u = me(req);
    const ai = await ctx.ai.config(u.id);
    return {
      advice: await ctx.advice.latest(u.id, q),
      hasKey: ai.key !== null,
      ai: { provider: ai.provider, model: ai.model },
      retryAt: await ctx.advice.retryAt(u.id, q),
    };
  };
  app.get('/api/advice', async (req) => adviceState(req, parse(adviceQuery, req.query)));
  app.post('/api/advice', async (req) => {
    const q = parse(adviceQuery, req.body);
    await ctx.advice.generate(me(req).id, q);
    return adviceState(req, q);
  });

  // FD-ECON: the economic indicators by country (common to every user).
  app.get('/api/economy', async () => ctx.economy.view());
  app.get('/api/economy/description', async (req) => {
    const { key } = parse(z.object({ key: z.string().min(1).max(200) }), req.query);
    const description = await ctx.economy.description(key);
    if (description === null) throw new NotFoundError('Indicatorul nu are o descriere');
    return { description };
  });

  // FD-STOCKLOGOS: a company's logo (TradingView's, downloaded once and kept). With a session a new symbol makes this
  // server ask TradingView; without one (FD-PUSH: the notifications' extension) only a logo kept already is given, so an
  // anonymous caller can never make it ask anybody.
  // FIX-LOGOBACKUP: a logo none has yet is asked again soon (10 minutes in the browser's and the app's cache, an hour on
  // this server), not a day later; Twelve Data's picture (a JPEG / PNG) is served as itself.
  app.get('/api/logo/s/:symbol', async (req, reply) => {
    const { symbol } = req.params as { symbol: string };
    const logo = req.user ? await ctx.stockLogos.logo(symbol, me(req).id) : await ctx.stockLogos.kept(symbol);
    if (!logo) return reply.code(404).header('Cache-Control', 'private, max-age=600').type('text/plain; charset=utf-8').send('');
    reply.header('Cache-Control', 'private, max-age=86400');
    const picture = logoPicture(logo);
    if (picture) return reply.header('Content-Security-Policy', "default-src 'none'").type(picture.type).send(picture.bytes);
    return reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'").type('image/svg+xml; charset=utf-8').send(logo);
  });

  // Coin logo as an image (TD-ICONS). A missing logo is cached by the browser too, so it is asked once a day. Public
  // (FD-PUSH): the iOS app's notification extension shows it without a session; the icons are public ones (web3icons).
  app.get('/api/logo/:symbol', async (req, reply) => {
    const { symbol } = req.params as { symbol: string };
    const svg = await coinLogo(symbol);
    reply.header('Cache-Control', 'public, max-age=86400');
    if (!svg) return reply.code(404).type('text/plain; charset=utf-8').send('');
    return reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'").type('image/svg+xml; charset=utf-8').send(svg);
  });

  // ---------------- scanner ----------------
  const scanOf = async (req: FastifyRequest) => ctx.scanner.result(me(req).id) ?? { computedAt: null, exchange: (await ctx.marketSource.forUser(me(req).id)).exchange, rows: [] };

  // A manual scan covers every user's favourites: at most one a minute, whoever asks (FD-USERS §2).
  let lastManualScan = 0;

  app.get('/api/scanner', async (req) => {
    // FIX-TDBOTS: the Today page asks every minute while it is open: only then are the user's shares read with their
    // Twelve Data key. Opened again: a run now, not at the next one (on the instance running the jobs).
    const back = ctx.scanner.viewed(me(req).id);
    // An instance that does not run the jobs (TD-AZURE §6) scans when a page asks, in the background, at most once a
    // minute: its results live in its own memory.
    if (!ctx.scheduler.leaderInfo().self && Date.now() - lastManualScan >= 60_000) {
      lastManualScan = Date.now();
      void ctx.scheduler.trigger('scanner').catch(() => undefined);
    } else if (back && ctx.scheduler.leaderInfo().self) ctx.scheduler.nudge('scanner', 0);
    return scanOf(req);
  });
  app.post('/api/scanner/run', async (req) => {
    if (Date.now() - lastManualScan >= 60_000) {
      lastManualScan = Date.now();
      // Through the scheduler so a manual run never overlaps the periodic one.
      await ctx.scheduler.trigger('scanner').catch(() => undefined);
    }
    return scanOf(req);
  });

  // ---------------- settings ----------------
  /** What the settings routes return: the user's own view (secrets' hints only for the admin). */
  const view = (req: FastifyRequest) => {
    const u = me(req);
    return ctx.settings.viewFor(u.id, u.role === 'admin');
  };

  app.get('/api/settings', async (req) => view(req));

  app.put('/api/settings', async (req) => {
    const u = me(req);
    const prev = await ctx.settings.forUser(u.id);
    // Global keys (retention, market data) only for the admin: 403 for anybody else.
    const next = await ctx.settings.updateFor(u.id, u.role === 'admin', req.body);
    if (JSON.stringify(prev.ai) !== JSON.stringify(next.ai)) {
      // FD-AIKEYS: another provider, model or scoring choice: the scorer and the index follow at once (FD-AIQUOTA §2:
      // without the pause of the choice before).
      ctx.ai.forgetChoice(u.id);
      await ctx.sentiment.retryNow(u.id);
      ctx.scheduler.nudge('sentiment.ai', 500);
      ctx.scheduler.nudge('sentiment.daily', 2000);
    }
    if (prev.timezone !== next.timezone) ctx.scheduler.nudge('sentiment.daily', 0);
    if (JSON.stringify(prev.stockNews) !== JSON.stringify(next.stockNews)) {
      // FD-INDEXNEWS §3: the user's own index is computed again with the new filter (the days with stored news).
      await ctx.daily.resetUser(u.id);
      ctx.scheduler.nudge('sentiment.daily', 500);
    }
    if (
      prev.scanner.tf !== next.scanner.tf ||
      prev.scanner.strategy !== next.scanner.strategy ||
      prev.market.exchange !== next.market.exchange ||
      JSON.stringify(prev.marketData) !== JSON.stringify(next.marketData) ||
      JSON.stringify(prev.indicator) !== JSON.stringify(next.indicator)
    ) {
      ctx.scheduler.nudge('scanner', 500);
    }
    return view(req);
  });

  /** FD-TDKEYS: the user's own Twelve Data key, checked (one credit, theirs) before it is saved. */
  app.put('/api/settings/twelvedata-key', async (req) => {
    const u = me(req).id;
    const { key } = parse(z.object({ key: z.string().max(200).nullable() }), req.body);
    const k = key?.trim() ?? '';
    const before = await ctx.settings.getTwelveDataKey(u);
    const changed = (k || null) !== before;
    if (k) {
      // A malformed key costs no request; a wrong one is refused here, not discovered later on a chart. A new key is
      // checked on its own credits (one), not on those of the key it replaces.
      if (!TWELVEDATA_KEY_RE.test(k)) throw new ValidationError(TWELVEDATA_KEY_INVALID);
      const checker = changed ? new TwelveDataClient(async () => k, new CreditBudget()) : ctx.stocks.td(u);
      await checker.verify(k).catch((err: Error) => {
        throw new ValidationError(err.message);
      });
    }
    await ctx.settings.setTwelveDataKey(u, k || null);
    // Another key (or none): its use of the day starts from nothing but its check (FD-TDKEYS §2).
    if (changed) await ctx.stocks.budget(u).reset(k ? 1 : 0);
    // FD-TDPLAN: the new key's limits (a plan that cannot be read now is read by the job later); none without a key.
    await ctx.stocks.refreshPlan(u, k || null).catch((err: Error) => ctx.log.warn(`twelvedata: the plan of user ${u} could not be read (${err.message})`));
    ctx.scheduler.nudge('scanner', 1000);
    return view(req);
  });

  /** FD-TDPLAN: read the user's plan again now (after an upgrade on Twelve Data's site). */
  app.post('/api/settings/twelvedata-plan', async (req) => {
    const u = me(req).id;
    if (!(await ctx.stocks.hasKey(u))) throw new ValidationError('Cheia ta Twelve Data lipsește');
    await ctx.stocks.refreshPlan(u).catch((err: Error) => {
      throw new ValidationError(err.message);
    });
    return { budget: ctx.stocks.budget(u).status() };
  });

  // ---------------- each user's own AI (FD-AIKEYS) ----------------
  const providerParam = z.object({ provider: z.enum(AI_PROVIDERS) });

  /** Saves (checked with the provider first) or removes the user's key of one provider. */
  app.put('/api/ai/key', async (req) => {
    const u = me(req);
    const { provider, key } = parse(providerParam.extend({ key: z.string().max(400).nullable() }), req.body);
    const { warning } = await ctx.ai.setKey(u.id, provider, key);
    // FD-AIQUOTA §2: the key of the AI in use saved (the same one too) is tried again at once, without the pause.
    if ((await ctx.ai.config(u.id)).provider === provider) await ctx.sentiment.retryNow(u.id);
    ctx.scheduler.nudge('sentiment.ai', 500);
    ctx.scheduler.nudge('sentiment.daily', 2000);
    return { ...(await view(req)), aiKeyWarning: warning };
  });

  /** The models the user's key of a provider can use (Sentiq's list without a key). */
  app.get('/api/ai/models', async (req) => {
    const { provider } = parse(providerParam, req.query);
    return ctx.ai.models(me(req).id, provider);
  });

  /** The user's AI: what it is, whether it scores the news (and how that goes), what it spent today. */
  app.get('/api/ai/status', async (req) => {
    const u = me(req);
    const [c, scoring, usage] = await Promise.all([ctx.ai.config(u.id), ctx.sentiment.aiStatus(u.id), ctx.ai.usage.today(u.id)]);
    // FD-AISLOW §4: how far it got, while it scores.
    const progress = scoring ? await ctx.sentiment.aiProgress(u.id) : null;
    return { provider: c.provider, model: c.model, keySet: c.key !== null, scoring: c.scoring, scorer: scoring, usage, progress };
  });

  /**
   * FD-AIONE: the user's AI scores one news item now („Trimite la analiză”, on a story it has not scored). Answers the
   * item's score as the news list gives it to this user (their AI's, its impact).
   */
  app.post('/api/news/:id/analyze', async (req) => {
    const u = me(req);
    const { id } = parse(z.object({ id: z.string().min(1).max(64) }), req.params);
    const r = await ctx.sentiment.scoreOne(u.id, id);
    if (!r.ok) {
      if (r.reason === 'noAi') throw new ValidationError('Scorul știrilor nu folosește AI-ul tău: alege-l întâi în Setări › AI, cu cheia salvată.');
      if (r.reason === 'missing') throw new NotFoundError('Știrea nu mai există.');
      if (r.reason === 'noScore') throw new ConflictError('AI-ul nu a dat un scor pentru această știre. Încearcă din nou mai târziu.');
      const why = 'message' in r && r.message ? ` ${r.message}` : '';
      throw new ConflictError(r.reason === 'paused' ? `AI-ul tău e în pauză după o eroare.${why}` : `AI-ul nu a răspuns.${why}`);
    }
    const s = await db.get<{ score: number; label: string; engine: string; reason: string | null; impact: number | null; common_impact: number | null; rule_impact: number }>(
      `SELECT a.score, a.label, a.engine, a.reason, a.impact, n.sentiment_impact AS common_impact, n.impact AS rule_impact
       FROM news_ai_scores a JOIN news n ON n.id = a.news_id WHERE a.user_id = ? AND a.news_id = ? AND a.score IS NOT NULL`,
      [u.id, id],
    );
    if (!s) throw new ConflictError('Știrea și-a schimbat titlul între timp: se analizează din nou cu următoarele știri.');
    const impact = s.impact ?? s.common_impact;
    return {
      sentiment: { score: s.score, label: s.label, engine: s.engine, meta: null, reason: s.reason },
      impact: impact ?? s.rule_impact,
      impactSource: impact !== null ? 'ai' : 'rules',
      already: r.already,
    };
  });

  /** The user's AI scores the last hours' news again (after another model, say). */
  app.post('/api/ai/rescore', async (req) => {
    const u = me(req);
    const { hours } = parse(z.object({ hours: z.number().int().min(1).max(48).default(48) }), req.body ?? {});
    if (!(await ctx.ai.isScoring(u.id))) throw new ValidationError('Scorul știrilor nu folosește AI-ul tău: alege-l întâi, cu cheia salvată.');
    const reset = await ctx.sentiment.resetUser(u.id, Date.now() - hours * 3_600_000);
    ctx.scheduler.nudge('sentiment.ai', 0);
    return { reset };
  });

  // ---------------- accounts & portfolio ----------------
  // FD-USERS §2: each user sees and reads only their own accounts; anybody else's id is "not found".
  const ownAccount = async (req: FastifyRequest, id: number) => {
    if (!(await ctx.accounts.owns(me(req).id, id))) throw new NotFoundError('Contul nu există');
  };

  // FD-TRADESALL: in the user's order (Tranzacții' menu: those not named after, as they were added).
  app.get('/api/accounts', async (req) => orderAccounts(await ctx.accounts.list(me(req).id), (await mine(req)).trades.accountOrder));

  /** FD-MARKETSRC: an account added or removed can change where the user's prices come from. */
  const afterAccountsChange = (userId: number) => {
    ctx.marketSource.forget(userId);
    ctx.scheduler.nudge('scanner', 1000);
  };

  app.post('/api/accounts', async (req) => {
    const userId = me(req).id;
    const added = await ctx.accounts.connect(userId, req.body);
    afterAccountsChange(userId);
    return added;
  });

  // FD-PAPER §2: a Paper Trading profile: made (no key), its name and commission, a reset with a new budget.
  app.post('/api/accounts/paper', async (req) => {
    const userId = me(req).id;
    const id = await ctx.paper.create(userId, req.body, MAX_ACCOUNTS_PER_USER);
    return (await ctx.accounts.view(id)) as AccountView;
  });

  const ownPaper = async (req: FastifyRequest, id: number) => {
    await ownAccount(req, id);
    if (!(await ctx.accounts.isPaper(id))) throw new NotFoundError('Profilul Paper Trading nu există');
  };

  app.put('/api/accounts/:id/paper', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownPaper(req, id);
    await ctx.paper.settings(id, req.body);
    // FD-PAPERBUDGET: a new budget changes the money: the portfolio is read again.
    ctx.accounts.invalidate(id);
    return (await ctx.accounts.view(id)) as AccountView;
  });

  app.post('/api/accounts/:id/paper/reset', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownPaper(req, id);
    const endedBots = await ctx.paper.reset(id, req.body);
    ctx.accounts.invalidate(id);
    return { account: (await ctx.accounts.view(id)) as AccountView, endedBots };
  });

  app.delete('/api/accounts/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    if (!(await ctx.accounts.delete(id))) throw new NotFoundError('Contul nu există');
    ctx.trading.forget(id);
    afterAccountsChange(me(req).id);
    return { ok: true };
  });

  app.post('/api/accounts/:id/test', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    return ctx.accounts.test(id);
  });

  app.get('/api/portfolio/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const { force } = parse(z.object({ force: z.enum(['0', '1']).optional() }), req.query);
    await ownAccount(req, id);
    return ctx.accounts.portfolio(id, force === '1');
  });

  // FD-TRADESTATS: wins, losses, success rate and net result of the futures positions closed in a period.
  app.get('/api/portfolio/:id/stats', async (req) => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ period: z.enum(STATS_PERIODS).default('30d'), force: z.enum(['0', '1']).optional() }), req.query);
    await ownAccount(req, id);
    return ctx.accounts.tradeStats(id, q.period, (await mine(req)).timezone, q.force === '1');
  });

  /** One unit of a currency in USD: the dollars 1:1; else the user's Twelve Data rate, else its USDT pair's price. */
  const usdRate = async (userId: number, currency: string): Promise<number | null> => {
    const d = dollarRate(currency);
    if (d !== null) return d;
    const td = await ctx.stocks.usdRate(userId, currency).catch(() => null);
    if (td !== null) return td;
    const p = await readPrice({ market: ctx.market, stocks: ctx.stocks, source: ctx.marketSource }, userId, 'spot', `${currency.toUpperCase()}/USDT`, false).catch(() => null);
    return typeof p === 'number' && p > 0 ? p : null;
  };

  /** FD-TRADEDAYS: the dollar rates of the currencies that are not dollars (null: none), read once each. */
  const usdRates = async (userId: number, currencies: Iterable<string>): Promise<Map<string, number | null>> => {
    const want = [...new Set([...currencies].map((c) => c.toUpperCase()))].filter((c) => dollarRate(c) === null);
    return new Map(await Promise.all(want.map(async (c) => [c, await usdRate(userId, c)] as const)));
  };

  // FD-TRADES: the account's trades of the period (and the bots' open ones), each once: the bots' with their levels,
  // the platform's not made by a bot. The bots' reach a day before the period (their close hides the platform's).
  const historyOf = async (userId: number, id: number, period: StatsPeriod, tz: string, force: boolean): Promise<TradeHistory> => {
    const h = await ctx.accounts.tradeHistory(id, period, tz, force);
    const bots = await ctx.bots.accountTrades(userId, id, h.exchange, h.from - DAY_MS);
    // FIX-TRADESOLD: what the platform's history lacks (leverage, SL / TP), from the orders sent from Sentiq.
    const opened = h.rows.reduce((m, r) => Math.min(m, r.openedAt ?? Infinity), Infinity);
    const sent = Number.isFinite(opened)
      ? await ctx.trading.sentFor(userId, id, opened - OPEN_BEFORE_MS).catch((err: unknown) => {
          ctx.log.warn(`trade history ${id}: the journal could not be read: ${(err as Error).message}`);
          return [];
        })
      : [];
    const own = withJournal(h.rows, sent, h.exchange, h.broker);
    // Now, not when the platform's rows were read: a bot's trade closed since is in.
    const to = Date.now();
    const { rows, truncated, all } = mergeHistory(bots, own, h.from, to, to, h.broker);
    // FD-TRADEDAYS: the days from every trade kept (not only the rows sent); several currencies: in USD.
    const sumsCurrency = sumsCurrencyOf(all);
    const rates =
      sumsCurrency === 'USD' && new Set(all.map((r) => r.currency.toUpperCase())).size > 1
        ? await usdRates(
            userId,
            all.map((r) => r.currency),
          )
        : new Map<string, number | null>();
    const { days, open } = tradeDays(all, { tz, from: h.from, to, rate: rateInto(sumsCurrency, (c) => rates.get(c) ?? null) });
    const { exchange: _exchange, broker: _broker, ...rest } = h;
    return { ...rest, to, rows, truncated, days, open, sumsCurrency };
  };

  app.get('/api/portfolio/:id/history', async (req): Promise<TradeHistory> => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ period: z.enum(STATS_PERIODS).default('30d'), force: z.enum(['0', '1']).optional() }), req.query);
    await ownAccount(req, id);
    return historyOf(me(req).id, id, q.period, (await mine(req)).timezone, q.force === '1');
  });

  // ---------------- FD-TRADESALL: „Toate” (every account at once) ----------------

  /** The accounts „Toate” counts, in the user's order: the real-money ones, the virtual too when the user includes them. */
  const allAccounts = async (req: FastifyRequest): Promise<{ list: AccountView[]; virtual: boolean }> => {
    const prefs = (await mine(req)).trades;
    const list = orderAccounts(await ctx.accounts.list(me(req).id), prefs.accountOrder);
    return { list: list.filter((a) => prefs.allVirtual || !isVirtual(a)), virtual: prefs.allVirtual };
  };

  app.get('/api/portfolio/all', async (req) => {
    const { force } = parse(z.object({ force: z.enum(['0', '1']).optional() }), req.query);
    const userId = me(req).id;
    const { list, virtual } = await allAccounts(req);
    const read: AllAccount[] = await Promise.all(
      list.map(async (a): Promise<AllAccount> => {
        try {
          const portfolio = await ctx.accounts.portfolio(a.id, force === '1');
          return { accountId: a.id, label: a.label, portfolio, error: null, rate: await usdRate(userId, portfolio.currency) };
        } catch (err) {
          return { accountId: a.id, label: a.label, portfolio: null, error: mapExchangeError(err), rate: null };
        }
      }),
    );
    return sumPortfolios(read, virtual, Date.now());
  });

  app.get('/api/portfolio/all/stats', async (req) => {
    const q = parse(z.object({ period: z.enum(STATS_PERIODS).default('30d'), force: z.enum(['0', '1']).optional() }), req.query);
    const userId = me(req).id;
    const tz = (await mine(req)).timezone;
    const { list } = await allAccounts(req);
    const parts = await Promise.all(
      list.map(async (a) => {
        try {
          const stats = await ctx.accounts.tradeStats(a.id, q.period, tz, q.force === '1');
          return { label: a.label, stats, error: null, rate: stats.net !== null ? await usdRate(userId, stats.currency) : null };
        } catch (err) {
          return { label: a.label, stats: null, error: mapExchangeError(err), rate: null };
        }
      }),
    );
    const now = Date.now();
    return sumStats(parts, q.period, periodStart(q.period, now, tz), now);
  });

  app.get('/api/portfolio/all/history', async (req) => {
    const q = parse(z.object({ period: z.enum(STATS_PERIODS).default('30d'), force: z.enum(['0', '1']).optional() }), req.query);
    const userId = me(req).id;
    const tz = (await mine(req)).timezone;
    const { list } = await allAccounts(req);
    const parts = await Promise.all(
      list.map(async (a) => {
        try {
          return { accountId: a.id, label: a.label, history: await historyOf(userId, a.id, q.period, tz, q.force === '1'), error: null };
        } catch (err) {
          return { accountId: a.id, label: a.label, history: null, error: mapExchangeError(err) };
        }
      }),
    );
    // FD-TRADEDAYS: the accounts' days in their currency when they share one, else in USD.
    const read = parts.flatMap((p) => (p.history && (p.history.open !== null || p.history.days.some((d) => d.trades > 0)) ? [p.history.sumsCurrency] : []));
    const rates = new Set(read.map((c) => c.toUpperCase())).size > 1 ? await usdRates(userId, read) : new Map<string, number | null>();
    const now = Date.now();
    return mergeAllHistory(parts, q.period, periodStart(q.period, now, tz), now, { tz, usd: (c) => rates.get(c) ?? null });
  });

  app.put('/api/portfolio/:id/cost-basis/:asset', async (req) => {
    // Shares too: BRK.B, SAP.DE (the service checks the same pattern).
    const p = parse(
      z.object({
        id: z.coerce.number().int().positive(),
        asset: z
          .string()
          .toUpperCase()
          .regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),
      }),
      req.params,
    );
    const { avgPrice } = parse(z.object({ avgPrice: z.number().positive().nullable() }), req.body);
    await ownAccount(req, p.id);
    await ctx.accounts.setCostBasis(p.id, p.asset, avgPrice);
    return { ok: true };
  });

  // ---------------- trading (FD-TRADING) ----------------
  // Only the user's own accounts (others are "not found"), only where trading was switched on (the service checks).

  app.get('/api/trading', async (req) => ({ accounts: await ctx.trading.caps(me(req).id) }));

  app.get('/api/trading/log', async (req) => ctx.trading.journalOf(me(req).id));

  // FD-TRADEUNLOCK: a passkey answers for both factors, as at sign-in; the challenge is bound to this user.
  app.post('/api/trading/passkey/options', async (req, reply) => {
    const { options, challengeId } = await ctx.passkeys.stepUpOptions(me(req).id, relyingParty(req));
    setCookie(req, reply, WEBAUTHN_COOKIE, challengeId, { maxAgeMs: CHALLENGE_TTL_MS, path: '/api' });
    return options;
  });

  app.post('/api/accounts/:id/trading', async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const u = me(req);
    const b = parse(z.object({ enabled: z.boolean(), password: z.string().max(200).optional(), code: z.string().max(40).optional(), passkey: z.record(z.string(), z.unknown()).optional() }), req.body);
    await ownAccount(req, id);
    if (!b.enabled) return ctx.trading.disable(u.id, id);
    // Both factors again, on the account's own attempt budget (as changing the password or the authenticator).
    const key = `account:${u.id}`;
    const passkey = b.passkey;
    if (passkey) {
      // A passkey cannot be guessed: a refused one costs no attempt and a lockout does not stop it (as at sign-in).
      const challengeId = readCookie(req, WEBAUTHN_COOKIE);
      setCookie(req, reply, WEBAUTHN_COOKIE, null, { path: '/api' });
      const view = await ctx.trading.enable(u.id, id, async () => {
        try {
          await ctx.passkeys.completeStepUp(u.id, challengeId, passkey, relyingParty(req));
        } catch (err) {
          ctx.log.warn(`trading: user ${u.id} switching trading on for account ${id} refused: passkey (${(err as Error).message})`);
          throw err;
        }
        return 'ok';
      });
      ctx.throttle.reset(key);
      return view;
    }
    const lockedError = (ms: number) => Object.assign(new Error(`Prea multe încercări. Mai încearcă peste ${minutes(ms)} minute.`), { statusCode: 429, code: 'TOO_MANY_ATTEMPTS' });
    return ctx.throttle.serial(key, async () => {
      const locked = ctx.throttle.lockedFor(key);
      if (locked) throw lockedError(locked);
      try {
        const view = await ctx.trading.enable(u.id, id, () => ctx.users.stepUp(u.id, b.password, b.code));
        ctx.throttle.reset(key);
        return view;
      } catch (err) {
        if (err instanceof TradingError && err.code === 'BAD_FACTORS') {
          const now = ctx.throttle.registerFailure(key);
          if (now) throw lockedError(now);
          const left = ctx.throttle.remaining(key);
          const pause = `apoi o pauză de ${minutes(COOLDOWN_MS)} minute`;
          err.message += left === 1 ? ` Mai ai o încercare, ${pause}.` : ` Mai ai ${left} încercări, ${pause}.`;
        }
        throw err;
      }
    });
  });

  const tradeMarket = z.enum(['spot', 'futures', 'stock']);

  app.get('/api/trading/:id/symbols', async (req) => {
    const { id } = parse(idParam, req.params);
    const { market } = parse(z.object({ market: tradeMarket }), req.query);
    await ownAccount(req, id);
    return ctx.trading.symbols(me(req).id, id, market);
  });

  app.get('/api/trading/:id/instrument', async (req) => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ market: tradeMarket, symbol: z.string().trim().min(1).max(40) }), req.query);
    await ownAccount(req, id);
    return ctx.trading.instrument(me(req).id, id, q.market, q.symbol);
  });

  /** The form names the account it was filled for; it must be the one in the address. */
  const ticketFor = (id: number, body: unknown) => {
    const t = parse(orderTicketSchema, body);
    if (t.accountId !== id) throw new ValidationError('Formularul e pentru alt cont.');
    return t;
  };

  app.post('/api/trading/:id/preview', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    return ctx.trading.preview(me(req).id, ticketFor(id, req.body));
  });

  app.post('/api/trading/:id/orders', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    const ticket = ticketFor(id, req.body);
    const result = await ctx.trading.place(me(req).id, ticket);
    // FD-PUSH: the form's bell: the position is watched until its stop loss / take profit closes it (never fails the order).
    if (ticket.notify) await ctx.push.watch(me(req).id, ticket, result).catch((err: Error) => ctx.log.warn(`push: watch of an order: ${err.message}`));
    return result;
  });

  // FD-ORDEREDIT: changing open orders and a position's stop loss / take profit (checked, then sent once).
  const modifyFor = (id: number, body: unknown) => {
    const t = parse(modifyTicketSchema, body);
    if (t.accountId !== id) throw new ValidationError('Formularul e pentru alt cont.');
    return t;
  };

  app.post('/api/trading/:id/modify/preview', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    return ctx.trading.previewModify(me(req).id, modifyFor(id, req.body));
  });

  app.post('/api/trading/:id/modify', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    const t = modifyFor(id, req.body);
    const result = await ctx.trading.modify(me(req).id, t);
    // FD-PUSH: a watched position's new stop loss / take profit (its close is told by the levels it had then).
    const level = (what: 'sl' | 'tp') => {
      const c = t.changes.filter((x) => x.what === what).at(-1);
      return c && c.what !== 'order' ? c.level : undefined;
    };
    if (t.position) await ctx.push.levelsChanged(me(req).id, id, t.symbol, { sl: level('sl'), tp: level('tp') }).catch((err: Error) => ctx.log.warn(`push: levels: ${err.message}`));
    return result;
  });

  // FD-REVERSE: a futures position turned the other way (checked, then sent once).
  const reverseFor = (id: number, body: unknown) => {
    const t = parse(reverseTicketSchema, body);
    if (t.accountId !== id) throw new ValidationError('Formularul e pentru alt cont.');
    return t;
  };

  app.post('/api/trading/:id/reverse/preview', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    return ctx.trading.previewReverse(me(req).id, reverseFor(id, req.body));
  });

  app.post('/api/trading/:id/reverse', async (req) => {
    const { id } = parse(idParam, req.params);
    await ownAccount(req, id);
    return ctx.trading.reverse(me(req).id, reverseFor(id, req.body));
  });

  // FD-CLOSEALL: „Închide tot”: the account's open positions the confirmation named, closed at market.
  app.post('/api/trading/:id/close-all', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(closeAllSchema, req.body);
    await ownAccount(req, id);
    return ctx.trading.closeAll(me(req).id, id, b);
  });

  app.post('/api/trading/:id/cancel', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ orderId: z.string().trim().min(1).max(120), symbol: z.string().trim().min(1).max(60), market: tradeMarket, trigger: z.boolean().default(false) }), req.body);
    await ownAccount(req, id);
    return ctx.trading.cancel(me(req).id, id, b);
  });
}
