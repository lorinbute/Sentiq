// Runs the Slingshot port on every watchlist coin (FD §5.4).
import { htfCandleCount, runSlingshot, type SignalSide, type SlingshotResult } from '../../shared/indicator/slingshot.ts';
import { tfSeconds, type Timeframe } from '../../shared/time.ts';
import { SHARE_VWAP_ZONE, UTC_ZONE } from '../../shared/indicator/vwap.ts';
import { runVwapIndicator, type VwapIndOutcome, type VwapIndSide } from '../../shared/indicator/vwap-indicator.ts';
import { DEFAULT_VWAP_IND_PARAMS, type VwapIndParams } from '../../shared/indicator/vwap-params.ts';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import type { Db } from '../db/database.ts';
import type { Logger } from '../log.ts';
import type { MarketData } from '../market/market.ts';
import { MarketSource } from '../market/source.ts';
import type { StockData } from '../market/stocks.ts';
import { VWAP_SIGNAL_TFS, type Settings, type SignalStrategy } from '../../shared/settings.ts';
import type { SettingsService } from '../settings.ts';

/** Stocks are re-scanned at most this often, to stay inside the free Twelve Data plan of each key (FD-SENTIQ §4.6). */
const STOCK_SCAN_EVERY_MS = 30 * 60_000;
/**
 * FIX-TDBOTS (the user: „dacă nu mă uit la view-ul de azi nu vreau să mai consume credite”): a user's shares are read
 * with their Twelve Data key only while their Today page is open, i.e. it asked for the scan in this long (it asks each
 * minute).
 */
export const TODAY_VIEW_MS = 3 * 60_000;
/** FIX-TDBOTS: shares read with a user's key in one run (each 1–2 credits), the rest in the next ones: no burst. */
export const SCAN_KEY_READS = 8;

/**
 * FD-VWAPSIG: a card's VWAP: where the last closed candle is, its levels, the last signal of this session or the one
 * before. FD-VWAPCARD: the signal's take profit and stop loss too (the card's rows).
 */
export interface VwapRow {
  above: boolean;
  /** (C − VWAP) / σ; null while σ is 0. */
  sigma: number | null;
  vwap: number;
  upper: number;
  lower: number;
  last: { side: VwapIndSide; time: number; entry: number; tp: number; sl: number; outcome: VwapIndOutcome } | null;
}
/** FD-VWAPSIG: a VWAP row's errors the cards write in their own words. */
export const VWAP_NO_VOLUME = 'VWAP_NO_VOLUME';
export const VWAP_DAILY = 'VWAP_DAILY';

export interface ScanRow {
  coin: string;
  /** A coin (crypto), a share (stock) or a US index (FD-INDICES). */
  kind?: 'crypto' | 'stock' | 'index';
  symbol: string;
  tf: Timeframe;
  ok: boolean;
  error?: string;
  price?: number;
  change24h?: number | null;
  pricePrecision?: number;
  uptrend?: boolean;
  /** A LONG setup forming (V2 searched). */
  liveSignal?: boolean;
  waitingLongTP?: boolean;
  /** A SHORT setup forming, and a SHORT waiting for its TP/SL (FD-SLINGSHOT34; only with Short Signals on). */
  liveShortSignal?: boolean;
  waitingShortTP?: boolean;
  /** `entry`: the V2 low of a LONG, the V2 high of a SHORT. */
  lastSignal?: { side: SignalSide; time: number; entry: number; sl: number; tp: number; outcome: string; provisional: boolean } | null;
  /** The levels of the LONG's tracked (or forming) trade, and of the SHORT's: the two sides are independent. */
  atr?: { side: SignalSide; tp: number; sl: number } | null;
  atrShort?: { side: SignalSide; tp: number; sl: number } | null;
  ms?: { upper: number | null; lower: number | null; lastBreak: { type: 'msBullish' | 'msBearish'; time: number } | null } | null;
  warnings?: string[];
  /** FD-DEFSTRAT: the strategy the row is of (absent: Slingshot, the rows from before it). */
  strategy?: SignalStrategy;
  /** FD-VWAPSIG: the VWAP strategy's card. */
  vwap?: VwapRow | null;
}

/**
 * FD-VWAPSIG: a VWAP row from candles: the strategy on the closed ones (`closed`), the last signal of the last two
 * sessions. FD-VWAPIND: as the user's [DE] VWAP has it on the chart (its sides, multiplier, levels and exits, `params`);
 * a signal still open when its session is over (by `now`) ends there.
 */
export function vwapRow(
  base: Pick<ScanRow, 'coin' | 'kind' | 'symbol' | 'tf'>,
  candles: readonly Candle[],
  closed: number,
  precision: number,
  zone: 'share' | 'utc',
  now: number,
  params: VwapIndParams = DEFAULT_VWAP_IND_PARAMS,
): ScanRow {
  // The closed candles only (the forming one is not looked at): none is forming for the indicator (one cut by the session's
  // close is closed before its time). FD-VWAPEMA: the candle's length, for „Exit Without Progress”.
  const lastC = candles[closed];
  const tfMs = tfSeconds(base.tf) * 1000;
  const r = runVwapIndicator({ candles: candles.slice(0, closed + 1), zone: zone === 'share' ? SHARE_VWAP_ZONE : UTC_ZONE, params, tfMs, nowMs: Math.max(now, (lastC?.t ?? 0) + tfMs) });
  const dayAgoT = (lastC?.t ?? 0) - 86_400_000;
  const ref = tfSeconds(base.tf) <= 86_400 ? [...candles.slice(0, closed + 1)].reverse().find((c) => c.t <= dayAgoT) : undefined;
  const row: ScanRow = { ...base, strategy: 'vwap', ok: true, price: lastC?.c, change24h: lastC && ref ? ((lastC.c - ref.c) / ref.c) * 100 : null, pricePrecision: precision };
  if (r.noVolume || !r.last) return { ...row, ok: false, error: VWAP_NO_VOLUME, vwap: null };
  // The last signal of this session or the one before (two period starts back at most).
  let starts = 0;
  let from = 0;
  for (let i = closed; i >= 0; i--) {
    if (r.periodStart[i] && ++starts === 2) {
      from = i;
      break;
    }
  }
  const sig = [...r.signals].reverse().find((x) => x.bar >= from) ?? null;
  const L = r.last;
  return {
    ...row,
    uptrend: L.above,
    vwap: { above: L.above, sigma: L.sigma, vwap: L.vwap, upper: L.upper, lower: L.lower, last: sig ? { side: sig.side, time: sig.time, entry: sig.entry, tp: sig.tp, sl: sig.sl, outcome: sig.outcome } : null },
  };
}

/** FD-VWAPSIG: a coin's session (the UTC day) ends at the next 00:00. */
export const utcDayEnd = (t: number): number => Math.floor(t / 86_400_000) * 86_400_000 + 86_400_000;

export interface ScanResult {
  computedAt: number;
  exchange: string;
  rows: ScanRow[];
}

export function summarize(coin: string, symbol: string, tf: Timeframe, r: SlingshotResult, candles: { t: number; c: number }[], precision: number): ScanRow {
  const last = candles.at(-1);
  const dayAgoT = (last?.t ?? 0) - 86_400_000;
  // A 24h change needs candles no longer than a day (on 1w it would be a weekly change).
  const ref = tfSeconds(tf) <= 86_400 ? [...candles].reverse().find((c) => c.t <= dayAgoT) : undefined;
  const lastSignal = r.signals.at(-1) ?? null;
  const lastBreak = [...r.alerts].reverse().find((a) => a.type === 'msBullish' || a.type === 'msBearish') ?? null;
  return {
    coin,
    symbol,
    tf,
    ok: true,
    price: last?.c,
    change24h: last && ref ? ((last.c - ref.c) / ref.c) * 100 : null,
    pricePrecision: precision,
    uptrend: r.last?.uptrend ?? false,
    liveSignal: r.last?.liveSignal ?? false,
    waitingLongTP: r.last?.waitingLongTP ?? false,
    liveShortSignal: r.last?.liveShortSignal ?? false,
    waitingShortTP: r.last?.waitingShortTP ?? false,
    lastSignal: lastSignal
      ? { side: lastSignal.side, time: lastSignal.time, entry: lastSignal.entry, sl: lastSignal.sl, tp: lastSignal.tp, outcome: lastSignal.outcome, provisional: lastSignal.provisional }
      : null,
    atr: r.atr ? { side: r.atr.side, tp: r.atr.tp, sl: r.atr.sl } : null,
    atrShort: r.atrShort ? { side: r.atrShort.side, tp: r.atrShort.tp, sl: r.atrShort.sl } : null,
    ms: r.ms
      ? {
          upper: r.ms.upper?.price ?? null,
          lower: r.ms.lower?.price ?? null,
          lastBreak: lastBreak ? { type: lastBreak.type as 'msBullish' | 'msBearish', time: lastBreak.time } : null,
        }
      : null,
    warnings: r.warnings,
  };
}

/** The users a scan is kept for: active accounts that can sign in (the admin always). */
const SCANNED_USERS = "SELECT id FROM users WHERE disabled_at IS NULL AND (role = N'admin' OR email_verified_at IS NOT NULL) ORDER BY id";

export class Scanner {
  /** Each user's last complete scan (FD-USERS §2: everyone has their own favourites and indicator settings). */
  private readonly latest = new Map<number, ScanResult>();
  private readonly db: Db;
  private readonly settings: SettingsService;
  private readonly market: MarketData;
  private readonly log: Logger;
  private readonly stocks: StockData | null;
  private readonly source: MarketSource;
  /** The last row of each stock per settings signature, when it was computed and whether the market was closed then. */
  private readonly stockRows = new Map<string, { row: ScanRow; at: number; closed: boolean; tf: Timeframe }>();
  /** FD-KEYIDLE: the users using Sentiq now (only for them a share is read with their key); absent, everyone (tests). */
  private readonly present: (() => Promise<Set<number>>) | null;
  /** FIX-TDBOTS: when each user's Today page last asked for the scan. */
  private readonly views = new Map<number, number>();


  constructor(
    db: Db,
    settings: SettingsService,
    market: MarketData,
    log: Logger,
    stocks: StockData | null = null,
    source: MarketSource | null = null,
    present: (() => Promise<Set<number>>) | null = null,
  ) {
    this.db = db;
    this.settings = settings;
    this.market = market;
    this.log = log;
    this.stocks = stocks;
    this.source = source ?? new MarketSource(db, settings, market);
    this.present = present;
  }

  /**
   * A stock's or an index's row for the user: recomputed every 30 min while the market trades, once after it closes,
   * otherwise reused. A share's timeframes and candles depend on the user's own Twelve Data key (FD-TDKEYS); read with
   * it only while the user uses Sentiq (`here`, FD-KEYIDLE): else the last row, however old, or none (null).
   */
  private async stockRow(
    userId: number,
    coin: string,
    kind: 'stock' | 'index',
    tfWanted: Timeframe,
    s: Settings,
    count: number,
    here: boolean,
    keyReads: { left: number },
    signal?: AbortSignal,
  ): Promise<ScanRow | null> {
    const stocks = this.stocks;
    const symbol = `${coin}/USD`;
    if (!stocks) return { coin, kind, symbol, tf: tfWanted, ok: false, error: 'datele pentru acțiuni nu sunt disponibile' };
    const allowed = await stocks.timeframesFor(coin, userId);
    const tf = allowed.includes(tfWanted) ? tfWanted : '1d';
    const closed = (await stocks.confirmedStatus())?.state === 'closed';
    const p = s.indicator;
    // Keyed by the settings too: two users with different indicator settings get their own rows, and new settings
    // or history length recompute at once, even with the market closed. A share read with a user's Twelve Data key
    // is that user's row; Nasdaq's and the indices' are shared.
    const own = kind === 'stock' && (await stocks.hasKey(userId)) ? userId : null;
    const key = JSON.stringify([coin, p, count, own]);
    const prev = this.stockRows.get(key);
    const now = Date.now();
    if (prev && prev.tf === tf && (closed ? prev.closed : now - prev.at < STOCK_SCAN_EVERY_MS)) return prev.row;
    // Not read with the key of somebody who is not using Sentiq (FIX-TDBOTS: not looking at Today); nothing kept, so it
    // is read when they come back. FIX-TDBOTS: a few a run; the others keep their last row until the next run.
    if (own !== null && !here) return prev?.row ?? null;
    if (own !== null) {
      if (keyReads.left <= 0) return prev?.row ?? null;
      keyReads.left--;
    }
    if (signal?.aborted) return prev?.row ?? { coin, kind, symbol, tf, ok: false, error: 'scanare întreruptă' };
    const chartSec = tfSeconds(tf);
    const msSec = p.msTf ? tfSeconds(p.msTf) : chartSec;
    let row: ScanRow;
    try {
      const read = (t: Timeframe, n: number) => stocks.candles(coin, t, n, userId);
      const c = await read(tf, count);
      let htf = null;
      if (msSec > chartSec && p.msTf && allowed.includes(p.msTf as Timeframe)) {
        try {
          htf = (await read(p.msTf as Timeframe, htfCandleCount(count, chartSec, msSec, p.msSwing))).candles;
        } catch (err) {
          this.log.warn(`scanner HTF ${coin}: ${(err as Error).message}`);
        }
      }
      const r = runSlingshot({ candles: c.candles, htfCandles: htf, chartTfSec: chartSec, msTfSec: msSec, params: p, nowMs: now });
      row = { ...summarize(coin, symbol, tf, r, c.candles, c.pricePrecision), kind };
      if (tf !== tfWanted) row.warnings = [...(row.warnings ?? []), 'STOCK_TF_FALLBACK'];
    } catch (err) {
      // Keep the previous good row when the source refuses for a while (budget, network).
      if (prev?.row.ok) return prev.row;
      row = { coin, kind, symbol, tf, ok: false, error: (err as Error).message.slice(0, 200) };
    }
    this.stockRows.set(key, { row, at: now, closed, tf });
    return row;
  }

  /**
   * FIX-TDBOTS: the user's Today page asked for the scan (it is open). True when it was not open before: the caller
   * starts a run at once, so the shares are read now and not at the next one.
   */
  viewed(userId: number): boolean {
    const now = Date.now();
    const back = now - (this.views.get(userId) ?? 0) >= TODAY_VIEW_MS;
    this.views.set(userId, now);
    return back;
  }

  /** FIX-TDBOTS: the user's Today page is open (it asked for the scan lately). */
  private viewing(userId: number): boolean {
    return Date.now() - (this.views.get(userId) ?? 0) < TODAY_VIEW_MS;
  }

  /** A user's last scan, or null before the first one finished. */
  result(userId: number): ScanResult | null {
    return this.latest.get(userId) ?? null;
  }

  /** Scans every active user's favourites; a coin shared by users with the same settings is computed once. */
  async run(signal?: AbortSignal): Promise<void> {
    const users = (await this.db.all<{ id: number }>(SCANNED_USERS)).map((u) => u.id);
    const present = this.present ? await this.present() : null;
    // One run: the same pair with the same settings for two users is one computation.
    const memo = new Map<string, ScanRow>();
    for (const userId of users) {
      if (signal?.aborted) break;
      // FIX-TDBOTS: their key only while they look at Today (without presence, tests: always).
      const result = await this.runFor(userId, memo, present === null || (present.has(userId) && this.viewing(userId)), signal);
      // An interrupted run (shutdown / timeout) keeps the previous complete result.
      if (result) this.latest.set(userId, result);
    }
    for (const id of this.latest.keys()) if (!users.includes(id)) this.latest.delete(id);
    // Rows of stocks nobody scans any more, or of old settings, go after a day.
    const now = Date.now();
    for (const [k, v] of this.stockRows) if (now - v.at > 86_400_000) this.stockRows.delete(k);
  }

  /**
   * FD-VWAPSIG: the scan of the users whose Today page is open with the VWAP strategy, every minute (the `scanner.vwap`
   * job; everyone's runs every 5 minutes): its signals are of 1-minute candles.
   */
  async runLive(signal?: AbortSignal): Promise<void> {
    const present = this.present ? await this.present() : null;
    const memo = new Map<string, ScanRow>();
    for (const userId of [...this.views.keys()]) {
      if (signal?.aborted) break;
      if (!this.viewing(userId) || (present !== null && !present.has(userId))) continue;
      if ((await this.settings.forUser(userId)).scanner.strategy !== 'vwap') continue;
      const result = await this.runFor(userId, memo, true, signal);
      if (result) this.latest.set(userId, result);
    }
  }

  private async runFor(userId: number, memo: Map<string, ScanRow>, here: boolean, signal?: AbortSignal): Promise<ScanResult | null> {
    const s = await this.settings.forUser(userId);
    const tf = s.scanner.tf;
    // FD-MARKETSRC: the user's exchange (connected, chosen or the default); a pair it lacks comes from the default.
    const src = await this.source.forUser(userId);
    const p = s.indicator;
    const chartSec = tfSeconds(tf);
    const msSec = p.msTf ? tfSeconds(p.msTf) : chartSec;
    // Same history length as the charts: the long state machine is path dependent, so a shorter history
    // could report a different "last signal" than the chart of the same coin.
    const count = src.candles;
    const coins = await this.db.all<{ coin: string; quote: string; kind: string }>('SELECT coin, quote, kind FROM watchlist WHERE user_id = ? ORDER BY position, coin', [userId]);
    const rows: ScanRow[] = [];
    // FIX-TDBOTS: at most this many shares read with the user's key in this run.
    const keyReads = { left: SCAN_KEY_READS };
    // FD-DEFSTRAT: the user's strategy (VWAP: its own rows).
    if (s.scanner.strategy === 'vwap') return this.runVwap(userId, coins, tf, count, src.exchange, memo, signal);
    for (const w of coins) {
      if (signal?.aborted) return null;
      if (w.kind === 'stock' || w.kind === 'index') {
        const row = await this.stockRow(userId, w.coin, w.kind, tf, s, count, here, keyReads, signal);
        if (row) rows.push(row);
        continue;
      }
      const symbol = `${w.coin}/${w.quote}`;
      const exchange = await this.source.forSymbol(userId, symbol, tf);
      const key = JSON.stringify([exchange, symbol, tf, count, p]);
      const known = memo.get(key);
      if (known) {
        rows.push(known);
        continue;
      }
      let row: ScanRow;
      try {
        const c = await this.market.candles(exchange, symbol, tf, count);
        let htf = null;
        if (msSec > chartSec && p.msTf) {
          try {
            htf = (await this.market.candles(exchange, symbol, p.msTf, htfCandleCount(count, chartSec, msSec, p.msSwing))).candles;
          } catch (err) {
            this.log.warn(`scanner HTF ${symbol}: ${(err as Error).message}`);
          }
        }
        const r = runSlingshot({ candles: c.candles, htfCandles: htf, chartTfSec: chartSec, msTfSec: msSec, params: p, nowMs: Date.now() });
        row = { ...summarize(w.coin, symbol, tf, r, c.candles, c.pricePrecision), kind: 'crypto' };
      } catch (err) {
        row = { coin: w.coin, kind: 'crypto', symbol, tf, ok: false, error: (err as Error).message.slice(0, 200) };
      }
      memo.set(key, row);
      rows.push(row);
    }
    if (signal?.aborted) return null;
    return { computedAt: Date.now(), exchange: src.exchange, rows };
  }

  /**
   * FD-VWAPSIG: the VWAP rows of a user's favourites: coins from their exchange (the same candles as Slingshot's), shares
   * from CNBC's 1-minute bars (no key, no credits), indices without volume (no VWAP); 1d has no session VWAP.
   */
  private async runVwap(userId: number, coins: { coin: string; quote: string; kind: string }[], tf: Timeframe, count: number, exchange: string, memo: Map<string, ScanRow>, signal?: AbortSignal): Promise<ScanResult | null> {
    const rows: ScanRow[] = [];
    const now = Date.now();
    // FD-VWAPIND: the user's [DE] VWAP (two users with other inputs get their own rows).
    const params = (await this.settings.forUser(userId)).vwapInd;
    const daily = !(VWAP_SIGNAL_TFS as readonly string[]).includes(tf);
    for (const w of coins) {
      if (signal?.aborted) return null;
      const stockLike = w.kind === 'stock' || w.kind === 'index';
      const kind = (stockLike ? w.kind : 'crypto') as ScanRow['kind'];
      const symbol = stockLike ? `${w.coin}/USD` : `${w.coin}/${w.quote}`;
      const base = { coin: w.coin, kind, symbol, tf, strategy: 'vwap' as const };
      if (daily) {
        rows.push({ ...base, ok: false, error: VWAP_DAILY });
        continue;
      }
      if (w.kind === 'index') {
        rows.push({ ...base, ok: false, error: VWAP_NO_VOLUME });
        continue;
      }
      if (w.kind === 'stock') {
        const key = JSON.stringify(['vwap', 'stock', w.coin, tf, params]);
        const known = memo.get(key);
        if (known) {
          rows.push(known);
          continue;
        }
        let row: ScanRow;
        try {
          if (!this.stocks) throw new Error('datele pentru acțiuni nu sunt disponibile');
          const r = await this.stocks.sessionBars(w.coin, tf, now);
          // The forming candle is not looked at; one cut by its part's end is closed then (as the chart's: a pre-market
          // one by the open, the session's by its close). Only the last candle can be forming.
          let closed = r.candles.length - 1;
          const lastT = closed >= 0 ? (r.candles[closed] as Candle).t : 0;
          if (closed >= 0 && now < r.end(lastT)) closed--;
          row = vwapRow(base, r.candles, closed, precisionOf(r.candles), 'share', now, params);
        } catch (err) {
          row = { ...base, ok: false, error: (err as Error).message.slice(0, 200) };
        }
        memo.set(key, row);
        rows.push(row);
        continue;
      }
      const sym = `${w.coin}/${w.quote}`;
      const ex = await this.source.forSymbol(userId, sym, tf);
      const key = JSON.stringify(['vwap', ex, sym, tf, count, params]);
      const known = memo.get(key);
      if (known) {
        rows.push(known);
        continue;
      }
      let row: ScanRow;
      try {
        const c = await this.market.candles(ex, sym, tf, count);
        row = vwapRow(base, c.candles, c.lastClosedIndex, c.pricePrecision, 'utc', now, params);
      } catch (err) {
        row = { ...base, ok: false, error: (err as Error).message.slice(0, 200) };
      }
      memo.set(key, row);
      rows.push(row);
    }
    if (signal?.aborted) return null;
    return { computedAt: Date.now(), exchange, rows };
  }
}

/** A share's price decimals from its candles (2, or 4 under a dollar). */
function precisionOf(candles: readonly Candle[]): number {
  const p = candles.at(-1)?.c ?? 0;
  return p > 0 && p < 1 ? 4 : 2;
}
