// Wires the services together (used by main.ts and by the API tests).
import type { AppConfig } from './config.ts';
import { AiService, type AiServiceDeps } from './ai/service.ts';
import { AccountsService, defaultClientFactory, type BrokerFactory, type ClientFactory } from './exchange/accounts.ts';
import { TradingService, type TraderFactory } from './exchange/trading/service.ts';
import { CalendarService } from './calendar/service.ts';
import { WatchlistService } from './watchlists/service.ts';
import { DrawingService } from './watchlists/drawings.ts';
import { ProfileService } from './layouts/profiles.ts';
import { RetagQueue } from './news/retag-queue.ts';
import { retagRecent } from './news/ingest.ts';
import { SymbolProfiles } from './market/profile.ts';
import { StockLogos } from './market/stock-logos.ts';
import { NewsMedia } from './news/news-media.ts';
import { EconomyService } from './economy/service.ts';
import { buildDayContext } from './summary/context.ts';
import { SummaryService } from './summary/service.ts';
import { Db } from './db/database.ts';
import type { Logger } from './log.ts';
import { MarketData } from './market/market.ts';
import { MarketSource } from './market/source.ts';
import { cryptoWatch, watchedCoins } from './watchlists/crypto.ts';
import { StockData } from './market/stocks.ts';
import { YahooStream } from './market/yahoo-stream.ts';
import { CoinRegistry } from './news/coin-registry.ts';
import { IndexMembersService } from './news/index-members.ts';
import { stockScopeFor } from './news/stock-scope.ts';
import { seedSources, syncStockSources } from './news/sources.ts';
import { Scheduler } from './jobs/scheduler.ts';
import { BOTS_JOB } from './jobs/register.ts';
import { Scanner } from './scanner/scanner.ts';
import { BotEngine } from './bots/engine.ts';
import { BotService } from './bots/service.ts';
import { SecretBox } from './secrets/crypto.ts';
import { DailySentimentService } from './sentiment/daily.ts';
import { MarketMoves, type MarketTape } from './sentiment/market-move.ts';
import { TransformersNli, type NliScorer } from './sentiment/local.ts';
import { SentimentService } from './sentiment/service.ts';
import { publishPublicInstance, SettingsService } from './settings.ts';
import { Mailer } from './auth/email.ts';
import { PasskeyService } from './auth/passkeys.ts';
import { Presence } from './auth/presence.ts';
import { Sessions } from './auth/sessions.ts';
import { Throttle } from './auth/throttle.ts';
import { UserService } from './auth/users.ts';
import { PaperService } from './paper/service.ts';
import { buildAdviceContext } from './advice/context.ts';
import { AdviceService } from './advice/service.ts';
import { Apns, apnsConfig } from './push/apns.ts';
import { PushService } from './push/service.ts';

export interface AppContext {
  config: AppConfig;
  log: Logger;
  db: Db;
  box: SecretBox;
  settings: SettingsService;
  coins: CoinRegistry;
  /** FD-INDEXNEWS: the companies of the filter indices. */
  indexMembers: IndexMembersService;
  nli: NliScorer;
  /** FD-AIKEYS: each user's own AI (provider, model, key, what it spent). */
  ai: AiService;
  sentiment: SentimentService;
  daily: DailySentimentService;
  calendar: CalendarService;
  market: MarketData;
  /** FD-MARKETSRC: which exchange each user's crypto prices come from. */
  marketSource: MarketSource;
  stocks: StockData;
  scanner: Scanner;
  accounts: AccountsService;
  /** FD-TRADING: orders on the accounts where trading was switched on. */
  trading: TradingService;
  /** FD-PAPER: the Paper Trading profiles and their engine (the `paper.match` job). */
  paper: PaperService;
  /** FD-BOT: the trading bots (the engine runs them in the `bots` job). */
  botEngine: BotEngine;
  bots: BotService;
  /** FD-PUSH: notifications on the user's devices (bots' trades, positions closed by their stop loss / take profit). */
  push: PushService;
  scheduler: Scheduler;
  /** FD-ECON. */
  economy: EconomyService;
  /** FD-SUMMARY. */
  summary: SummaryService;
  /** FD-AIADVICE: the AI's view of a trade on the chart's symbol. */
  advice: AdviceService;
  /** FD-USERS. */
  users: UserService;
  sessions: Sessions;
  /** FD-KEYIDLE: who is using Sentiq now (only their keys work). */
  presence: Presence;
  passkeys: PasskeyService;
  mailer: Mailer;
  throttle: Throttle;
  /** FD-WATCHLISTS: each user's lists of symbols. */
  watchlists: WatchlistService;
  /** FD-TVLAYOUT: the drawings of each chart's symbol. */
  drawings: DrawingService;
  /** FD-LAYOUTPROFILES: the named profiles of the Charts screen. */
  chartProfiles: ProfileService;
  /** FD-WATCHLISTS §3: a symbol's description and quarterly results. */
  profiles: SymbolProfiles;
  /** FD-STOCKLOGOS: the companies' logos, downloaded once from TradingView and kept for everyone. */
  stockLogos: StockLogos;
  /** FD-NEWSMAG: the stories' pictures (read from their pages, served through Sentiq) and their articles' text. */
  newsMedia: NewsMedia;
  /** The last 7 days of news tagged again after the symbols followed change, in the background. */
  retag: RetagQueue;
}

export interface ContextOverrides {
  nli?: NliScorer;
  market?: MarketData;
  stocks?: StockData;
  clientFactory?: ClientFactory;
  brokerFactory?: BrokerFactory;
  /** FD-TRADING: the traders (tests: simulated platforms). */
  traderFactory?: TraderFactory;
  box?: SecretBox;
  /** Waits before retrying a refused exchange read (TD-RATELIMIT); tests use zeros. */
  retryDelaysMs?: readonly number[];
  /** An open database (tests: their own schema); otherwise `config.db` is opened (TD-AZURE §8). */
  db?: Db;
  /** The users' AI clients and the network of their model lists (tests). */
  ai?: Pick<AiServiceDeps, 'clientFactory' | 'http' | 'anthropicSdk'>;
  /** FD-MARKETMOVE: the indices' data of the market's reaction (tests: theirs; null: none, the news' index alone). */
  marketTape?: (() => Promise<MarketTape | null>) | null;
}

const DEFAULT_WATCHLIST = ['BTC', 'ETH', 'SOL'];

/** Rows holding something encrypted with the master key: exchange / broker accounts, the app's keys, TOTP secrets. */
export async function encryptedSecrets(db: Db): Promise<number> {
  return (
    (
      await db.get<{ n: number }>(
        `SELECT (SELECT count(*) FROM exchange_accounts)
              + (SELECT count(*) FROM settings WHERE [key] IN (N'claude_key', N'resend_key', N'twelvedata_key'))
              + (SELECT count(*) FROM user_keys)
              + (SELECT count(*) FROM users WHERE totp_secret IS NOT NULL) AS n`,
      )
    )?.n ?? 0
  );
}

export async function createContext(config: AppConfig, log: Logger, overrides: ContextOverrides = {}): Promise<AppContext> {
  let db = overrides.db;
  if (!db) {
    if (!config.db) throw new Error(config.dbError ?? 'Baza de date nu e configurată.');
    db = await Db.open(config.db);
  }
  // FD-AZURE §2: a new master key next to secrets saved with another one would make them unreadable for good (Azure
  // without SENTIQ_MASTER_KEY, a second computer without data/master.key): refuse instead.
  if (!overrides.box && !SecretBox.available(config.dataDir) && (await encryptedSecrets(db)) > 0) {
    throw new Error('Cheia master lipsește (SENTIQ_MASTER_KEY sau data/master.key), dar baza are deja chei criptate cu ea: pune aceeași cheie, altfel nu mai pot fi citite.');
  }
  const box = overrides.box ?? SecretBox.load(config.dataDir);
  // FD-DBHEAL: a stuck session ended by this instance goes to the log.
  db.onWarn = (message) => log.warn(message);
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || undefined;
  await seedSources(db);
  for (const sym of await syncStockSources(db)) log.info(`news: removed the automatic feed of ${sym} (in nobody's favourites)`);
  // FD-ONLINE §2: the public address (Azure) for the instances without one (the Mac).
  await publishPublicInstance(db, config);
  const firstRun = (await db.get<{ n: number }>("SELECT count(*) AS n FROM settings WHERE [key] = N'app'"))?.n === 0;
  const settings = new SettingsService(db, box);
  const users = new UserService(db, box);
  const admin = await users.admin();
  if (firstRun) {
    await settings.update({});
    const d = db;
    await db.tx(async () => {
      const count = (await d.get<{ n: number }>('SELECT count(*) AS n FROM watchlist WHERE user_id = ?', [admin.id]))?.n ?? 0;
      if (count > 0) return;
      for (const [i, coin] of DEFAULT_WATCHLIST.entries()) {
        await d.run("INSERT INTO watchlist(user_id, coin, quote, position, aliases, added_at, kind) VALUES (?, ?, N'USDT', ?, N'[]', ?, N'crypto')", [admin.id, coin, i, Date.now()]);
      }
    });
  }
  // FD-USERS §2: the personal settings so far kept globally become the admin's own.
  await settings.migrateLegacyToAdmin(admin.id);
  // FD-AIKEYS: the AI key and engine, so far everyone's (the admin's), become the admin's own. Before any other write
  // of the global settings: a write keeps only what the schema knows, and the old engine is no longer in it.
  const ai = new AiService({ db, settings, log, ...overrides.ai });
  if (await ai.migrateLegacy(admin.id)) log.info('ai: the Claude key and engine are now the admin\'s own (Settings → Mine → AI)');
  // FD-TDKEYS: the Twelve Data key, so far everyone's, becomes the admin's own.
  if (await settings.migrateTwelveData(admin.id)) log.info("twelvedata: the key is now the admin's own (Settings → Mine)");
  // FD-MARKETSRC: the exchange and the chart history become everyone's, from the admin's.
  await settings.migrateMarketData(admin.id);
  // The admin's address can come from the environment before the first sign-in (FD-USERS §3).
  const adminEmail = process.env.SENTIQ_ADMIN_EMAIL;
  if (!admin.email && adminEmail) {
    try {
      await users.setAdminEmail(adminEmail);
    } catch (err) {
      log.warn(`SENTIQ_ADMIN_EMAIL ignored: ${(err as Error).message}`);
    }
  }
  const indexMembers = new IndexMembersService(db);
  const coins = new CoinRegistry(db, Date.now, indexMembers);
  const nli = overrides.nli ?? new TransformersNli(config.modelsDir, log);
  // FD-KEYIDLE: the users' own keys work only while they use Sentiq.
  const presence = new Presence(db);
  const present = () => presence.activeUsers();
  const sentiment = new SentimentService(db, ai, nli, log, present);
  const calendar = new CalendarService(db, log);
  const economy = new EconomyService(db, log);
  const market = overrides.market ?? new MarketData({ proxy, retryDelaysMs: overrides.retryDelaysMs });
  // FD-TDKEYS: each user's Twelve Data key.
  // FD-YAHOOLIVE: the charts' prices every second (Yahoo's stream; never opened by the tests).
  const stocks = overrides.stocks ?? new StockData({ db, key: (userId) => settings.getTwelveDataKey(userId), yahoo: process.env.VITEST ? null : new YahooStream() });
  // FD-MARKETMOVE: the S&P 500 and the Nasdaq 100 (CNBC, then Cboe / Nasdaq), and the coins (FIX-CRYPTOMOVE: BTC, ETH and
  // the users' watch-list coins), for the markets' reactions in the index.
  const moves = new MarketMoves({
    history: (id) => stocks.indices.history(id),
    intraday: (id, tf, count) => stocks.indices.intraday(id, tf, count),
    quote: (id) => stocks.indices.quote(id),
    // From the admin's default exchange (FD-MARKETMOVE, crypto).
    crypto: async (symbol, tf, count) => (await market.candles((await settings.get()).marketData.exchange, symbol, tf, count)).candles,
    cryptoCoins: () => watchedCoins(db),
    listed: async (symbol) => market.lists((await settings.get()).marketData.exchange, symbol),
    // FIX-EXTSCORE: SPY and QQQ outside the session (CNBC: their pre-market and after-hours bars, their live price).
    extended: async (etf, fromDay) => ({ bars: await stocks.extendedBars(etf, fromDay), quote: await stocks.quote(etf, 20_000).catch(() => null) }),
    now: Date.now,
  });
  // FD-INDEXNEWS: a user's own index also when only their stock news are limited to indices; FIX-CRYPTOMOVE: or their
  // watch lists have other coins than BTC and ETH.
  const daily = new DailySentimentService(
    db,
    settings,
    ai,
    (userId) => stockScopeFor(db, settings, userId),
    overrides.marketTape === undefined ? () => moves.tape() : overrides.marketTape,
    (userId) => cryptoWatch(db, userId),
  );
  const marketSource = new MarketSource(db, settings, market);
  const scanner = new Scanner(db, settings, market, log, stocks, marketSource, present);
  const accounts = new AccountsService(db, box, log, overrides.clientFactory ?? defaultClientFactory(proxy), { retryDelaysMs: overrides.retryDelaysMs, brokerFactory: overrides.brokerFactory });
  const paper = new PaperService({ db, quotes: { market, stocks, source: marketSource }, log });
  accounts.attachPaper(paper);
  const trading = new TradingService({ db, accounts, log, traderFactory: overrides.traderFactory, paper, quotes: { market, stocks, source: marketSource } });
  const scheduler = new Scheduler(db, log);
  // FD-PUSH: notifications through Apple (the key from the App Service settings; without it, nothing is sent).
  let apns: Apns | null = null;
  try {
    const cfg = apnsConfig(process.env, { teamId: '25H945694A', topic: 'com.dustyenterprise.sentiq' });
    if (cfg) apns = new Apns(cfg);
  } catch (err) {
    log.error(`push: APNS_KEY could not be read: ${(err as Error).message}`);
  }
  const push = new PushService({ db, log, apns, accounts });
  const botEngine = new BotEngine({ db, log, settings, market, stocks, source: marketSource, daily, calendar, ai, trading, accounts, ran: (row, events, trades) => push.botRan(row, events, trades) });
  const bots = new BotService(db, botEngine);
  // FD-CLOSEALL: what „Închide tot” closed goes to the account's bots at once, and they look now.
  trading.onClosed = async (userId, accountId, closed) => {
    if (await bots.closedOutside(userId, accountId, closed)) scheduler.nudge(BOTS_JOB, 0);
  };
  // FIX-ETOROOPENORDERS: a bot's opening cancelled from Sentiq leaves the bot at its next look, in a few seconds (eToro
  // confirms a cancel a moment after it accepts it).
  trading.onCancelled = () => scheduler.nudge(BOTS_JOB, 5_000);
  const summary = new SummaryService({ db, ai, log, build: (userId, now) => buildDayContext({ db, settings, daily, calendar, economy, scanner }, userId, now) });
  const advice = new AdviceService({ db, ai, log, build: (userId, req, now) => buildAdviceContext({ settings, stocks, market, marketSource, daily, calendar, trading, paper, freeMoney: accounts.freeMoney, portfolio: (id) => accounts.portfolio(id), log }, userId, req, now) });
  const sessions = new Sessions(db);
  const passkeys = new PasskeyService(db, users);
  const mailer = new Mailer(() => settings.getResend(), log);
  const throttle = new Throttle();
  const watchlists = new WatchlistService(db);
  const drawings = new DrawingService(db);
  const chartProfiles = new ProfileService(db);
  const profiles = new SymbolProfiles(db, log, stocks.nasdaq);
  // FIX-LOGOBACKUP: a share TradingView has no logo for, from Twelve Data (the asking user's key).
  const stockLogos = new StockLogos(db, log, Date.now, (symbol, userId) => stocks.logoUrl(symbol, userId));
  const newsMedia = new NewsMedia(db, log);
  const retag = new RetagQueue(async () => retagRecent(db, await coins.get(), Date.now() - 7 * 86_400_000, await coins.classifier()), log);
  return {
    config,
    log,
    db,
    box,
    settings,
    coins,
    indexMembers,
    nli,
    ai,
    sentiment,
    daily,
    calendar,
    economy,
    summary,
    advice,
    market,
    marketSource,
    stocks,
    scanner,
    accounts,
    trading,
    paper,
    botEngine,
    bots,
    push,
    scheduler,
    users,
    sessions,
    presence,
    passkeys,
    mailer,
    throttle,
    watchlists,
    drawings,
    chartProfiles,
    profiles,
    stockLogos,
    newsMedia,
    retag,
  };
}
