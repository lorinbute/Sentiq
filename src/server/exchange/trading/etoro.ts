// eToro orders (FD-TRADING; api-portal.etoro.com, Trading - Real / Demo): opening a position (market, market-if-touched,
// immediate limit; by USD amount or units; buy or short; leverage, SL / TP), closing positions (all or some units),
// cancelling a pending order. A 200 means "accepted for processing": the outcome is read back from the order lookup.
import { etoroShareKey, forgetPnl, sharedPnl, sharedRate, type SharedRate } from '../etoro-shared.ts';
import { randomUUID } from 'node:crypto';
import { ETORO_LEVERAGE_TEXT, etoroProtectionOf, isEtoroLeverage, type ClosablePosition, type HeldPosition, type InstrumentInfo, type ModifyPreview, type ModifyResult, type ModifyStepPlan, type ModifyTicket, type OrderCosts, type OrderPreview, type OrderResult, type OrderTicket, type TradeMarket, type TradeSymbol } from '../../../shared/trading.ts';
import { chartCoin, coinOfEtoro, etoroCandidates } from '../../../shared/etoro-coins.ts';
import { brokerCall } from './http.ts';
import { etoroQuoteCosts, etoroRuleCosts, type CostInputs } from '../etoro-fees.ts';
import { httpRequest } from '../../net/http.ts';
import { commonChecks, fmtPlain, modifyStatus, protectionChecks, TradingError, type CancelInput, type ModifyPlan, type Trader } from './types.ts';

const BASE = 'https://public-api.etoro.com';
const FORBIDDEN = 'cheia nu are permisiunea „Write” pentru acest mediu (fă o cheie nouă cu ea) sau IP-ul nu e permis';
const LOOKUP_TRIES = 5;
/**
 * FD-ETOROFEES §2: eToro's costs of an order, kept 60 s (the form checks itself as it is filled in; eToro allows 20 a
 * minute on that endpoint), by the account and the order without its SL / TP; after a 429, none asked for 20 s.
 */
const COSTS_TTL_MS = 60_000;
const COSTS_PAUSE_MS = 20_000;
const costsKept = new Map<string, { at: number; body: unknown }>();
let costsPausedUntil = 0;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null);
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []);

/** The form's key with its last digits replaced by `i`: one valid request id per closed position. */
export function nthRequestId(idemKey: string, i: number): string {
  if (i === 0) return idemKey;
  const hex = i.toString(16).padStart(4, '0');
  return `${idemKey.slice(0, -4)}${hex}`;
}

/**
 * What closing `units` of several positions sends (FD-ETOROUNITS): whole positions in the order given, then part of the
 * next one. Without `units`, every position whole. A position no longer held is left out (its units are not there).
 */
export function closePlan(held: readonly { id: string; units: number }[], ids: readonly string[], units: number | undefined): { id: string; units: number | null }[] {
  if (units === undefined) return ids.map((id) => ({ id, units: null }));
  const byId = new Map(held.map((p) => [p.id, p.units]));
  const out: { id: string; units: number | null }[] = [];
  let left = units;
  for (const id of ids) {
    const has = byId.get(id);
    if (has === undefined || left <= 1e-9) continue;
    if (left >= has - 1e-9) {
      out.push({ id, units: null });
      left -= has;
    } else {
      out.push({ id, units: Number(left.toFixed(8)) });
      left = 0;
    }
  }
  return out;
}

/**
 * FD-ETOROCRYPTO: a coin's order against eToro's rules for the account: it may be opened, the side is allowed, the
 * leverage is one of the side's, a target price (MIT) is taken; a CFD said so (leverage or a short: no coin is owned).
 */
export function etoroCoinChecks(rules: Eligibility, coin: string, t: Pick<OrderTicket, 'side' | 'leverage' | 'kind'>, out: { errors: string[]; warnings: string[] }): void {
  if (!rules.allowOpen) {
    out.errors.push(`eToro nu permite acum deschiderea unei poziții pe ${coin}.`);
    return;
  }
  const direction = t.side === 'buy' ? 'long' : 'short';
  const levs = eligibleLeverages(rules, direction);
  const lev = t.leverage ?? 1;
  if (!levs.length) out.errors.push(direction === 'short' ? `eToro nu permite short pe ${coin} pe acest cont.` : `eToro nu permite cumpărarea ${coin} pe acest cont.`);
  else if (!levs.includes(lev)) out.errors.push(`La eToro, ${coin} ${direction === 'short' ? 'short' : 'long'} se deschide cu levierul ${levs.map((l) => `${l}×`).join(', ')}.`);
  if (t.kind === 'mit' && !rules.allowMit) out.errors.push(`eToro nu primește ordine la un preț țintă pe ${coin}: alege „La piață” sau „Limită imediată”.`);
  const cfg = rules.configs.find((c) => c.direction === direction && c.leverages.includes(lev));
  if (cfg?.settlement.toLowerCase() === 'cfd') out.warnings.push(`La eToro, ${coin} ${direction === 'short' ? 'short' : `cu levier ${lev}×`} e un CFD: nu deții moneda.`);
  if (cfg?.potential) out.warnings.push('eToro poate cere întâi un chestionar în aplicația lor pentru acest levier.');
}

/**
 * FD-ETOROCRYPTO: eToro's smallest position for a side and leverage: the configuration's margin (the sum from the
 * account), else the instrument's exposure (units × rate); null when eToro says neither.
 */
export function etoroMinimum(rules: Eligibility, direction: 'long' | 'short', lev: number): { amount: number; what: string; of: (value: number, lev: number) => number } | null {
  const cfg = rules.configs.find((c) => c.direction === direction && c.leverages.includes(lev));
  if (cfg?.minAmount != null && cfg.minAmount > 0) return { amount: cfg.minAmount, what: 'o sumă din buget', of: (v, l) => v / l };
  if (rules.minExposure !== null && rules.minExposure > 0) return { amount: rules.minExposure, what: 'o valoare a poziției', of: (v) => v };
  return null;
}

/**
 * FD-ETOROCRYPTO: how the order is sized at eToro when it takes only units or only an amount: the other way converted at
 * the price now (said), or refused without a price. `units` / `amount`: what is sent (coins / USD). eToro's amount is the
 * sum invested, the units the position's (the sum × the leverage ÷ the price; FIX-ETOROAMOUNT).
 */
export function etoroSize(rules: Eligibility, t: Pick<OrderTicket, 'amount' | 'amountIn' | 'leverage'>, last: number | null): { units?: number; amount?: number; note?: string; error?: string } {
  const lev = t.leverage ?? 1;
  if (rules.quantity === 'amountOnly' && t.amountIn !== 'quote') {
    if (last === null) return { error: 'eToro primește la această monedă doar o sumă în USD: scrie suma.' };
    const amount = Number(((t.amount * last) / lev).toFixed(2));
    return { amount, note: `eToro primește doar o sumă: se trimit ${fmtPlain(amount)} USD.` };
  }
  if (rules.quantity === 'unitsOnly' && t.amountIn === 'quote') {
    if (last === null) return { error: 'eToro primește la această monedă doar o cantitate: scrie cantitatea.' };
    const units = Number(((t.amount * lev) / last).toFixed(8));
    return { units, note: `eToro primește doar o cantitate: se trimit ${fmtPlain(units)} monede.` };
  }
  return t.amountIn === 'quote' ? { amount: t.amount } : { units: t.amount };
}

interface Held {
  instrumentId: number;
  units: number;
  positions: ClosablePosition[];
  rate: number | null;
}

/** eToro's symbol of Sentiq's: a share as it is (AAPL/USD → AAPL). FD-NOFX: forex and commodities are out of Sentiq. */
export function etoroSymbolOf(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/\/.*$/, '');
}

/**
 * FIX-ETOROSTALE: a bot takes eToro's rate only this fresh, by the rate's own time. eToro's public API was seen giving
 * rates 3 h 26 min old (19 Nov 2026: EUR/USD at 23:11 UTC was Twelve Data's of 19:46); an older one is not used.
 */
export const ETORO_RATE_MAX_AGE_MS = 60_000;
/** FIX-ETOROSLOW: how long an order or a change of TP / SL waits for eToro's answer (a read: 20 s, as before). */
export const ETORO_WRITE_TIMEOUT_MS = 45_000;
/** FIX-ETOROSLOW: a change eToro did not answer: the position read this many times, this far apart. */
const ETORO_VERIFY_READS = 3;
const ETORO_VERIFY_GAP_MS = 3_000;

/** An eToro instrument as an order needs it. */
interface Resolved {
  instrumentId: number;
  /** eToro's symbol (upper case). */
  symbol: string;
  name: string;
  /** FIX-ETOROSTALE: the market data prices the same thing (a Nasdaq / NYSE share). */
  marketData: boolean;
  /** FD-ETOROCRYPTO: a coin: Sentiq's units and prices are the coin's, eToro's `scale` coins a unit. */
  crypto?: { coin: string; scale: number; chart: string };
}

/** FIX-BOT24: eToro's instrument ids by symbol (they never change). */
const instrumentIds = new Map<string, number>();
/**
 * FIX-ETOROLIMIT (the user: „eToro limitează cererile acum” on EUR/USD): an instrument found once is kept (its id never
 * changes), so a bot's check, an order and a look no longer search eToro for it each time.
 */
const resolved = new Map<string, Resolved>();
/** FD-ETOROCRYPTO: a coin's coins per eToro unit by instrument id (kept with `resolved`, read for a position's change). */
const scaleById = new Map<number, number>();
/** FD-ETOROCRYPTO: eToro's rules for a coin on an account (eligibility), kept 6 hours (20 reads a minute at eToro). */
const ELIGIBILITY_TTL = 6 * 3_600_000;
const eligibilities = new Map<string, { at: number; value: Eligibility | null }>();
/**
 * FIX-ETOROLIMIT: eToro's rates were seen hours late (FIX-ETOROSTALE): once one is, they are not asked for again for 10
 * minutes (each would be dropped, and each costs a request of eToro's limit).
 */
const RATES_STALE_PAUSE_MS = 10 * 60_000;
let ratesStaleUntil = 0;
/** Tests: forget what was kept. */
export function resetEtoroCaches(): void {
  instrumentIds.clear();
  resolved.clear();
  scaleById.clear();
  eligibilities.clear();
  ratesStaleUntil = 0;
  listed = null;
  costsKept.clear();
  costsPausedUntil = 0;
}

/** FD-ETOROCRYPTO: eToro's rules for an instrument on an account (`POST …/eligibility`), as the form uses them. */
export interface Eligibility {
  allowOpen: boolean;
  allowMit: boolean;
  /** How an order may be sized: in units only, as an amount only, or either. */
  quantity: 'unitsOnly' | 'amountOnly' | 'all';
  /** The smallest exposure (units × rate, USD) of a position; null: not said. */
  minExposure: number | null;
  configs: { settlement: string; direction: 'long' | 'short'; leverages: number[]; minAmount: number | null; potential: boolean }[];
}

/** eToro's answer for one instrument as `Eligibility`; null when it is not in the answer. */
export function eligibilityOf(body: unknown, instrumentId: number): Eligibility | null {
  const row = arr(obj(body).eligibilities).find((e) => num(e.instrumentId ?? e.instrumentID) === instrumentId);
  if (!row) return null;
  const q = str(row.allowedOrderQuantityType);
  return {
    allowOpen: row.allowOpenPosition !== false,
    allowMit: row.allowMitOrders !== false,
    quantity: q === 'unitsOnly' || q === 'amountOnly' ? q : 'all',
    minExposure: num(row.minPositionExposure),
    configs: arr(row.leverageConfigs).flatMap((c) => {
      const direction = str(c.direction)?.toLowerCase();
      if (direction !== 'long' && direction !== 'short') return [];
      const leverages = (Array.isArray(c.leverageValues) ? c.leverageValues : []).map(num).filter((n): n is number => n !== null && Number.isInteger(n) && n >= 1);
      return [{ settlement: str(c.settlementType) ?? '', direction, leverages, minAmount: num(c.minPositionAmount), potential: c.isPotential === true }];
    }),
  };
}

/** The leverages eToro allows on one side (every configuration's, in order). */
export const eligibleLeverages = (e: Eligibility, direction: 'long' | 'short'): number[] =>
  [...new Set(e.configs.filter((c) => c.direction === direction).flatMap((c) => c.leverages))].sort((a, b) => a - b);

/**
 * FIX-ETOROSEARCH (the user: „nu pot adăuga ANT în bot … eroarea că ANT nu există … e fals”): eToro's search filters a
 * symbol partly too (43 of its symbols contain „ANT”: ANT.24-7, ANT.RTH, ANTO.L…), a page at a time: the exact one is
 * looked for on its first pages, 100 a page.
 */
export const ETORO_SEARCH_PAGE = 100;
export const ETORO_SEARCH_PAGES = 5;
/** eToro's own list of its instruments (its site's, public), read only when the search does not find a symbol. */
export const ETORO_LISTED_URL = 'https://api.etorostatic.com/sapi/instrumentsmetadata/V1.1/instruments';
const LISTED_TTL = 6 * 3_600_000;
let listed: {
  at: number;
  bySymbol: Map<string, { instrumentId: number; name: string; type: number; exchange: number }>;
  byId: Map<number, { symbol: string; name: string; type: number }>;
  /** FD-ETOROCRYPTO: the coins (type 10) by eToro symbol, upper case. */
  coins: Map<string, { instrumentId: number; name: string }>;
} | null = null;
/** eToro's instrument type of a coin in its own list. */
const CRYPTO_TYPE = 10;

/**
 * FIX-ETOROSEARCH: a symbol in eToro's own list (exact, upper case): its id, name, and whether the market data prices
 * the same thing (a forex pair, type 1; a share or an ETF, types 5 / 6, of Nasdaq or NYSE, exchanges 4 / 5); null when
 * not there. The list (16 MB) is read at most every 6 hours, only after a search that did not find a symbol.
 */
async function listedNow(now: number): Promise<NonNullable<typeof listed>> {
  if (!listed || now - listed.at > LISTED_TTL) {
    const r = await httpRequest(ETORO_LISTED_URL, { headers: { Accept: 'application/json' }, timeoutMs: 30_000, maxBytes: 64 * 1024 * 1024 });
    if (r.status !== 200) throw new TradingError('INVALID', `Lista instrumentelor eToro nu s-a putut citi (HTTP ${r.status}).`);
    const rows = arr(obj(JSON.parse(r.body)).InstrumentDisplayDatas);
    const bySymbol = new Map<string, { instrumentId: number; name: string; type: number; exchange: number }>();
    const byId = new Map<number, { symbol: string; name: string; type: number }>();
    const coins = new Map<string, { instrumentId: number; name: string }>();
    for (const row of rows) {
      const sym = str(row.SymbolFull)?.toUpperCase();
      const id = num(row.InstrumentID);
      if (!sym || id === null) continue;
      const name = (str(row.InstrumentDisplayName) ?? sym).trim();
      const type = num(row.InstrumentTypeID) ?? 0;
      if (!bySymbol.has(sym)) bySymbol.set(sym, { instrumentId: id, name, type, exchange: num(row.ExchangeID) ?? 0 });
      if (!byId.has(id)) byId.set(id, { symbol: sym, name, type });
      if (type === CRYPTO_TYPE && !coins.has(sym)) coins.set(sym, { instrumentId: id, name });
    }
    listed = { at: now, bySymbol, byId, coins };
  }
  return listed;
}

/**
 * FIX-ETOROMETA: an instrument by its id in eToro's own list (its symbol, name and type): for the portfolio's
 * instruments eToro's market data does not know yet (new listings: SPCX, ANT), else shown by number („#15618”).
 */
export async function etoroListedById(id: number, now = Date.now()): Promise<{ symbol: string; name: string; type: number } | null> {
  return (await listedNow(now)).byId.get(id) ?? null;
}

/**
 * FD-ETOROCRYPTO: a chart's coin at eToro (its eToro name, then „in millions”), only among eToro's coins: its id, eToro
 * symbol, name and coins per unit; null when eToro has no such coin.
 */
export async function etoroCoin(coin: string, now = Date.now()): Promise<{ instrumentId: number; symbol: string; name: string; scale: number } | null> {
  const coins = (await listedNow(now)).coins;
  for (const sym of etoroCandidates(coin)) {
    const hit = coins.get(sym);
    if (hit) return { instrumentId: hit.instrumentId, symbol: sym, name: hit.name, scale: coinOfEtoro(sym).scale };
  }
  return null;
}

export async function etoroListed(symbol: string, now = Date.now()): Promise<{ instrumentId: number; name: string; marketData: boolean; crypto: boolean } | null> {
  const hit = (await listedNow(now)).bySymbol.get(symbol.toUpperCase());
  if (!hit) return null;
  return {
    instrumentId: hit.instrumentId,
    name: hit.name,
    marketData: hit.type === 1 || ((hit.type === 5 || hit.type === 6) && (hit.exchange === 4 || hit.exchange === 5)),
    crypto: hit.type === CRYPTO_TYPE,
  };
}

export class EtoroTrader implements Trader {
  private readonly headers: Record<string, string>;
  private readonly demo: boolean;
  /** FIX-BOT5S: the key this account's portfolio and rates reads are shared by. */
  private readonly shareKey: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fallback: (symbol: string, market?: 'stock' | 'spot') => Promise<number | null>;

  /**
   * `fallback`: FIX-ETOROSTALE, the price of a symbol from the market data (Nasdaq for a share, Twelve Data for a pair),
   * when eToro's rate is not fresh.
   */
  constructor(
    creds: Record<string, string>,
    env: string,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    fallback: (symbol: string, market?: 'stock' | 'spot') => Promise<number | null> = async () => null,
  ) {
    this.headers = { 'x-api-key': creds.publicKey ?? '', 'x-user-key': creds.userKey ?? '' };
    this.shareKey = etoroShareKey(env === 'demo' ? 'demo' : 'real', creds.userKey ?? '');
    this.demo = env === 'demo';
    this.sleep = sleep;
    this.fallback = fallback;
  }

  private call(method: 'GET' | 'POST' | 'DELETE' | 'PATCH', path: string, requestId: string, body?: unknown, read = false): Promise<unknown> {
    // FIX-ETOROSLOW (the user, 23 Nov 2026: „eToro îmi refuză ordinele… de modificare a TP”): eToro answered an order
    // or a change of TP / SL after more than 20 s (logged „unknown”): a write waits for it up to `ETORO_WRITE_TIMEOUT_MS`.
    // `read`: a POST that only reads (FD-ETOROCRYPTO: eToro's rules for an instrument).
    const write = method !== 'GET' && !read;
    const sent = brokerCall('eToro', `${BASE}${path}`, { method, headers: { ...this.headers, 'x-request-id': requestId }, body, write, forbidden: FORBIDDEN, ...(write ? { timeoutMs: ETORO_WRITE_TIMEOUT_MS } : {}) });
    // FIX-BOT5S: after an order, a close or a change, the next portfolio read asks eToro again.
    return write ? sent.finally(() => forgetPnl(this.shareKey)) : sent;
  }

  private seg(): string {
    return this.demo ? 'demo/' : '';
  }

  async symbols(_market: TradeMarket): Promise<TradeSymbol[]> {
    return [];
  }

  /**
   * The instrument id of a symbol (exact match on eToro's full symbol). `marketData`: FIX-ETOROSTALE, the market data
   * prices the same instrument (a share of Nasdaq / NYSE, a forex pair); eToro's other symbols may be another thing there
   * (eToro's gold "GOLD" is Barrick at Nasdaq).
   *
   * FD-ETOROCRYPTO: a chart's pair is a coin: in USDT / USDC only a coin (an exchange's pair), in USD a coin when eToro
   * has it as one (else a share written with its currency, AAPL/USD, as before); in another quote (ETH/BTC) refused,
   * eToro trading the coin in USD. A plain symbol eToro does not have (SHIB, IOTA): the coin, by its eToro name.
   */
  private async resolve(symbol: string): Promise<Resolved> {
    const upper = symbol.trim().toUpperCase();
    if (upper.includes('/')) {
      const pair = upper.split(':')[0] as string;
      const [base = '', quote = ''] = pair.split('/');
      const key = `pair:${pair}`;
      const kept = resolved.get(key);
      if (kept) return kept;
      const coin = chartCoin(pair);
      const hit = base ? await etoroCoin(base).catch((err: unknown) => (quote === 'USDT' || quote === 'USDC' ? Promise.reject(err) : null)) : null;
      if (hit) {
        if (!coin) throw new TradingError('INVALID', `eToro tranzacționează ${base} în USD, nu în ${quote}: deschide graficul ${base}/USDT.`);
        return this.keep(key, this.coinResolved(hit, coin, pair));
      }
      if (quote === 'USDT' || quote === 'USDC') throw new TradingError('INVALID', `eToro nu are moneda ${base}.`);
    }
    const want = etoroSymbolOf(symbol);
    if (/^#\d+$/.test(want)) return { instrumentId: Number(want.slice(1)), symbol: want, name: want, marketData: false };
    const kept = resolved.get(want);
    if (kept) return kept;
    // FIX-ETOROSEARCH: the exact symbol among the partial matches, on the first pages.
    let hit: Record<string, unknown> | undefined;
    for (let page = 1; page <= ETORO_SEARCH_PAGES && !hit; page++) {
      const r = obj(await this.call('GET', `/api/v1/market-data/search?internalSymbolFull=${encodeURIComponent(want)}&pageSize=${ETORO_SEARCH_PAGE}&pageNumber=${page}`, randomUUID()));
      const items = arr(r.items);
      hit = items.find((i) => (str(i.internalSymbolFull) ?? '').toUpperCase() === want);
      const total = num(r.totalItems);
      if (items.length < ETORO_SEARCH_PAGE || (total !== null && page * ETORO_SEARCH_PAGE >= total)) break;
    }
    const id = hit ? num(hit.instrumentId ?? hit.instrumentID ?? hit.InstrumentID) : null;
    if (!hit || id === null) {
      // Not found by the search (a listing too new for it, or past its pages): eToro's own list of its instruments.
      const own = await etoroListed(want).catch(() => null);
      if (own?.crypto) return this.keep(want, this.coinResolved({ instrumentId: own.instrumentId, symbol: want, name: own.name, scale: coinOfEtoro(want).scale }, coinOfEtoro(want).coin));
      if (own) return this.keep(want, { instrumentId: own.instrumentId, symbol: want, name: own.name, marketData: own.marketData });
      // FD-ETOROCRYPTO: a coin eToro names otherwise (IOTA: MIOTA) or keeps „in millions” (SHIB: SHIBxM).
      const coin = await etoroCoin(want).catch(() => null);
      if (coin) return this.keep(want, this.coinResolved(coin, want));
      throw new TradingError('INVALID', `eToro nu are simbolul ${want}.`);
    }
    const cls = str(hit.internalAssetClassName) ?? '';
    const name = str(hit.displayname ?? hit.instrumentDisplayName ?? hit.displayName) ?? want;
    if (/crypto/i.test(cls)) return this.keep(want, this.coinResolved({ instrumentId: id, symbol: want, name, scale: coinOfEtoro(want).scale }, coinOfEtoro(want).coin));
    const exchange = str(hit.internalExchangeName) ?? '';
    const marketData = /^(stocks|etf)$/i.test(cls) && /^(nasdaq|nyse)/i.test(exchange);
    return this.keep(want, { instrumentId: id, symbol: want, name, marketData });
  }

  /** FD-ETOROCRYPTO: a coin found at eToro, with the pair its price is read from when eToro's is late. */
  private coinResolved(hit: { instrumentId: number; symbol: string; name: string; scale: number }, coin: string, pair?: string): Resolved {
    const chart = pair && chartCoin(pair) === coin ? pair : `${coin}/USDT`;
    return { instrumentId: hit.instrumentId, symbol: hit.symbol, name: hit.name, marketData: false, crypto: { coin, scale: hit.scale, chart } };
  }

  private keep(key: string, out: Resolved): Resolved {
    resolved.set(key, out);
    if (out.crypto) scaleById.set(out.instrumentId, out.crypto.scale);
    while (resolved.size > 2000) resolved.delete(resolved.keys().next().value as string);
    return out;
  }

  /**
   * FD-ETOROCRYPTO: coins per eToro unit of an instrument (1 but for a coin „in millions”): from the instruments found,
   * else eToro's own list (read for a coin's position only when none was found in this process).
   */
  private async scaleOf(instrumentId: number): Promise<number> {
    const kept = scaleById.get(instrumentId);
    if (kept !== undefined) return kept;
    let found: { symbol: string; crypto: boolean } | null = null;
    try {
      const r = obj(await this.call('GET', `/api/v2/market-data/instruments?instrumentsIds=${instrumentId}&pageSize=1`, randomUUID()));
      const row = arr(r.results).find((x) => num(x.instrumentId ?? x.instrumentID) === instrumentId);
      const sym = row ? str(row.symbol) : null;
      if (row && sym) found = { symbol: sym, crypto: /crypto/i.test(str(row.type) ?? '') };
    } catch {
      // eToro's own list below.
    }
    if (!found) {
      const own = await etoroListedById(instrumentId).catch(() => null);
      if (own) found = { symbol: own.symbol, crypto: own.type === CRYPTO_TYPE };
    }
    if (!found) return 1;
    const scale = found.crypto ? coinOfEtoro(found.symbol).scale : 1;
    scaleById.set(instrumentId, scale);
    while (scaleById.size > 2000) scaleById.delete(scaleById.keys().next().value as number);
    return scale;
  }

  /** FD-ETOROCRYPTO: eToro's rules for a coin on this account (kept 6 hours); null when they cannot be read. */
  private async eligibility(instrumentId: number, now = Date.now()): Promise<Eligibility | null> {
    const key = `${this.shareKey}|${instrumentId}`;
    const kept = eligibilities.get(key);
    if (kept && now - kept.at < ELIGIBILITY_TTL) return kept.value;
    try {
      const body = await this.call('POST', `/api/v2/trading/info/${this.seg()}eligibility`, randomUUID(), { instrumentIds: [instrumentId] }, true);
      const value = eligibilityOf(body, instrumentId);
      eligibilities.set(key, { at: now, value });
      while (eligibilities.size > 2000) eligibilities.delete(eligibilities.keys().next().value as string);
      return value;
    } catch {
      return null;
    }
  }

  /** FIX-ETOROLIMIT: whether eToro has a symbol (a bot's check), from the instrument kept or one search. */
  async known(symbol: string): Promise<void> {
    await this.resolve(symbol);
  }

  /**
   * FIX-BOT24: an instrument's price now (its id found once, then kept): a bot's price at any hour, on any exchange.
   * FIX-ETOROSTALE: null when eToro's rate is older than ETORO_RATE_MAX_AGE_MS or has no time (the bot takes another).
   */
  async price(symbol: string, now = Date.now()): Promise<number | null> {
    const want = symbol.includes('/') && chartCoin(symbol) ? symbol.trim().toUpperCase() : etoroSymbolOf(symbol);
    let id = instrumentIds.get(want);
    if (id === undefined) {
      id = (await this.resolve(want)).instrumentId;
      instrumentIds.set(want, id);
      while (instrumentIds.size > 2000) instrumentIds.delete(instrumentIds.keys().next().value as string);
    }
    if (now < ratesStaleUntil) return null;
    const r = await this.rateAt(id, now);
    if (r.price !== null && r.at !== null && now - r.at > ETORO_RATE_MAX_AGE_MS) ratesStaleUntil = now + RATES_STALE_PAUSE_MS;
    if (r.price === null || r.at === null || now - r.at > ETORO_RATE_MAX_AGE_MS) return null;
    // FD-ETOROCRYPTO: a coin „in millions” priced per coin.
    return r.price / (scaleById.get(id) ?? 1);
  }

  /**
   * FIX-ETOROSTALE (the user's choice): the price the order form shows and checks with: eToro's rate when it is at most
   * ETORO_RATE_MAX_AGE_MS old, else the market data's (Nasdaq for a share, Twelve Data for a pair), else none.
   */
  private async lastOf(ins: Resolved): Promise<number | null> {
    const now = Date.now();
    // FD-ETOROCRYPTO: a coin's price per coin (eToro's „in millions” over 1 000 000).
    const scale = ins.crypto?.scale ?? 1;
    if (now >= ratesStaleUntil) {
      const r = await this.rateAt(ins.instrumentId);
      if (r.price !== null && r.at !== null && now - r.at <= ETORO_RATE_MAX_AGE_MS) return r.price / scale;
      if (r.price !== null && r.at !== null) ratesStaleUntil = now + RATES_STALE_PAUSE_MS;
    }
    // A coin's late rate: the coin's price on the chart's exchange (FD-ETOROCRYPTO).
    if (ins.crypto) return this.fallback(ins.crypto.chart, 'spot').catch(() => null);
    return ins.marketData ? this.fallback(ins.symbol).catch(() => null) : null;
  }

  /**
   * An instrument's rate and its time (ms; null without one). FIX-BOT5S: read with every instrument this account asked
   * for lately, in one request (eToro: 120 market-data requests a minute).
   */
  private async rateAt(instrumentId: number, now = Date.now()): Promise<{ price: number | null; at: number | null }> {
    try {
      return await sharedRate(this.shareKey, instrumentId, (ids) => this.readRates(ids), now);
    } catch {
      return { price: null, at: null };
    }
  }

  /** Several instruments' rates in one request (comma-separated ids, at most 100). */
  private async readRates(ids: number[]): Promise<Map<number, SharedRate>> {
    const r = obj(await this.call('GET', `/api/v1/market-data/instruments/rates?instrumentIds=${ids.join(',')}`, randomUUID()));
    const out = new Map<number, SharedRate>();
    for (const row of [...arr(r.rates), ...arr(r.items)]) {
      const id = num(row.instrumentID ?? row.instrumentId) ?? (ids.length === 1 ? (ids[0] as number) : null);
      if (id === null) continue;
      const at = Date.parse(str(row.date) ?? '');
      out.set(id, { price: num(row.lastExecution ?? row.ask ?? row.bid ?? row.rate), at: Number.isFinite(at) ? at : null });
    }
    return out;
  }

  /** FIX-BOT5S: the account's portfolio (`/pnl`), shared by the bots and the pages for a few seconds; `fresh`: asked again. */
  private pnl(fresh = false): Promise<unknown> {
    const load = () => this.call('GET', `/api/v1/trading/info/${this.demo ? 'demo' : 'real'}/pnl`, randomUUID());
    if (fresh) forgetPnl(this.shareKey);
    return sharedPnl(this.shareKey, load);
  }

  /**
   * Free cash and the open positions on an instrument. FD-ETOROCRYPTO: `scale` coins an eToro unit (a coin „in
   * millions”): units and rates as the coin's (the money, invested and P/L, is USD as it is).
   */
  private async portfolio(instrumentId: number, scale = 1): Promise<{ cash: number | null; held: Held }> {
    const root = obj(await this.pnl());
    const pf = Object.keys(obj(root.clientPortfolio)).length ? obj(root.clientPortfolio) : root;
    const held: Held = { instrumentId, units: 0, positions: [], rate: null };
    const per = (v: number | null) => (v === null ? null : v / scale);
    for (const p of arr(pf.positions)) {
      if (num(p.instrumentID ?? p.instrumentId) !== instrumentId) continue;
      const units = (num(p.units) ?? 0) * scale;
      const id = str(p.positionID ?? p.positionId);
      if (!id) continue;
      const opened = Date.parse(str(p.openDateTime) ?? '');
      held.positions.push({
        id,
        units,
        isBuy: p.isBuy !== false,
        leverage: num(p.leverage) ?? 1,
        openRate: per(num(p.openRate)),
        openedAt: Number.isFinite(opened) ? opened : null,
        pnl: num(obj(p.unrealizedPnL).pnL ?? obj(p.unrealizedPnL).pnl) ?? num(p.netProfit),
        invested: num(p.amount),
      });
      held.units += units;
      held.rate = per(num(obj(p.unrealizedPnL).closeRate) ?? num(p.currentRate)) ?? held.rate;
    }
    return { cash: num(pf.credit), held };
  }

  async instrument(_market: TradeMarket, symbol: string): Promise<InstrumentInfo> {
    const ins = await this.resolve(symbol);
    const [{ cash, held }, rate, rules] = await Promise.all([this.portfolio(ins.instrumentId, ins.crypto?.scale), this.lastOf(ins), ins.crypto ? this.eligibility(ins.instrumentId) : null]);
    const longs = held.positions.filter((p) => p.isBuy);
    const shorts = held.positions.filter((p) => !p.isBuy);
    // One side: the position, as before. Both (FD-HEDGEALL: eToro keeps every position apart, a short beside the
    // buys): each side summed, as hedge mode on the exchanges.
    const sideOf = (side: 'long' | 'short', list: Held['positions']): HeldPosition | null =>
      list.length ? { side, amount: list.reduce((s, p) => s + p.units, 0), entryPrice: list[0]?.openRate ?? null } : null;
    const both = longs.length > 0 && shorts.length > 0;
    return {
      market: 'stock',
      // FD-ETOROCRYPTO: a coin by the chart's name (SHIB, not SHIBXM): its units and prices are the coin's.
      symbol: ins.crypto?.coin ?? ins.symbol,
      ref: String(ins.instrumentId),
      name: ins.name,
      currency: 'USD',
      base: ins.crypto?.coin ?? ins.symbol,
      last: rate,
      amountStep: null,
      minAmount: null,
      minCost: null,
      priceStep: null,
      contractSize: null,
      maxLeverage: null,
      availableQuote: cash,
      availableBase: longs.reduce((s, p) => s + p.units, 0),
      position: both ? null : (sideOf('long', longs) ?? sideOf('short', shorts)),
      ...(both ? { positionMode: 'hedge' as const, hedgePositions: { long: sideOf('long', longs), short: sideOf('short', shorts) } } : {}),
      // FD-ETOROPICK: each position, so the form can close the ones picked.
      positions: held.positions,
      ...(rules ? { leverages: { long: eligibleLeverages(rules, 'long'), short: eligibleLeverages(rules, 'short') } } : {}),
    };
  }

  async normalize(t: OrderTicket): Promise<OrderPreview> {
    const ins = await this.resolve(t.symbol);
    const opening = !t.close && !!ins.crypto;
    const [{ cash, held }, last, rules] = await Promise.all([this.portfolio(ins.instrumentId, ins.crypto?.scale), this.lastOf(ins), opening ? this.eligibility(ins.instrumentId) : null]);
    const warnings: string[] = [];
    const errors: string[] = [];
    if (t.market !== 'stock') errors.push('Pe eToro, instrumentele se tranzacționează ca acțiuni (simbolul eToro).');
    let amount = t.amount;
    let value: number | null = null;
    if (t.close) {
      // Closing: the positions must be this instrument's, the units within them.
      const ids = new Set(held.positions.map((p) => p.id));
      const missing = t.close.positionIds.filter((id) => !ids.has(id));
      if (missing.length) errors.push(`Poziția ${missing.join(', ')} nu mai e deschisă.`);
      const units = held.positions.filter((p) => t.close?.positionIds.includes(p.id)).reduce((s, p) => s + p.units, 0);
      const many = t.close.positionIds.length > 1;
      if (t.close.units !== undefined && t.close.units > units + 1e-9) errors.push(`${many ? 'Pozițiile au' : 'Poziția are'} ${fmtPlain(units)} unități; închizi ${fmtPlain(t.close.units)}.`);
      // Units of several positions: whole ones first, then part of the next (said, so the confirmation shows it).
      if (t.close.units !== undefined && many && !errors.length) {
        const plan = closePlan(held.positions, t.close.positionIds, t.close.units);
        const whole = plan.filter((x) => x.units === null).length;
        const part = plan.find((x) => x.units !== null);
        warnings.push(
          [whole ? `Se închid complet ${whole} ${whole === 1 ? 'poziție' : 'poziții'}` : '', part ? `${whole ? 'și' : 'Se închide'} parțial poziția ${part.id} (${fmtPlain(part.units as number)} ${part.units === 1 ? 'unitate' : 'unități'})` : '']
            .filter(Boolean)
            .join(' ') + '.',
        );
      }
      amount = t.close.units ?? units;
      value = last !== null ? amount * last : null;
      warnings.push('Închiderea se face la prețul pieței.');
    } else {
      if (!['market', 'mit', 'limit_ioc'].includes(t.kind)) errors.push('eToro deschide poziții la piață, la un preț țintă (market-if-touched) sau cu o limită imediată.');
      const lev = t.leverage ?? 1;
      // FD-ETOROCRYPTO: a coin's rules are eToro's for this account (read; the usual ones when they cannot be).
      if (rules) etoroCoinChecks(rules, ins.crypto?.coin ?? ins.symbol, t, { errors, warnings });
      // FIX-ETOROLEV3: another leverage is refused by eToro.
      else if (!isEtoroLeverage(lev)) errors.push(ETORO_LEVERAGE_TEXT);
      if ((lev > 1 || t.side === 'sell') && t.stopLoss === undefined) errors.push(lev > 1 ? 'eToro cere stop loss la un levier peste 1×.' : 'eToro cere stop loss la o poziție short.');
      if (t.kind === 'limit_ioc' && t.price !== undefined && last !== null && Math.abs(t.price - last) / last > 0.1) errors.push(`eToro refuză o limită la peste 10% de prețul de acum (${fmtPlain(last)}).`);
      // FIX-ETOROAMOUNT (5 Dec 2026): eToro's amount is the sum invested (from the budget); the position's value is that
      // × the leverage (the user's TSLA: 1 507,76 invested at 5×, 18,398252 units at 409,7568: 7 538,80). Taken as the
      // value, the cash warning and eToro's minimums were measured on a fifth of the sum at 5×.
      value = t.amountIn === 'quote' ? t.amount * lev : last !== null ? t.amount * last : null;
      if (t.amountIn === 'quote' && last !== null) amount = (t.amount * lev) / last;
      if (rules) {
        const min = etoroMinimum(rules, t.side === 'buy' ? 'long' : 'short', lev);
        if (min !== null && value !== null && min.amount > 0 && min.of(value, lev) < min.amount - 1e-9)
          errors.push(`eToro cere ${min.what} de cel puțin ${fmtPlain(min.amount)} USD pentru ${ins.crypto?.coin ?? ins.symbol}.`);
        const sized = etoroSize(rules, t, last);
        if (sized.error) errors.push(sized.error);
        else if (sized.note) warnings.push(sized.note);
      }
      if (value !== null && cash !== null) {
        if (value / lev > cash) warnings.push(`Disponibil: ${fmtPlain(cash)} USD; poziția cere ${fmtPlain(value / lev)}.`);
        else if (value / lev > cash * 0.5) warnings.push(`Poziția folosește peste jumătate din disponibil (${fmtPlain(cash)} USD).`);
      }
      if (lev > 10) warnings.push(`Levier ${lev}×: o mișcare de ${fmtPlain(100 / lev)}% împotriva poziției o închide.`);
      if (t.side === 'sell') warnings.push('Pe eToro, „Vinde” deschide o poziție short; o deținere se vinde cu „Închide”.');
      commonChecks({ ...t, kind: t.kind === 'mit' ? 'limit' : t.kind, price: t.kind === 'mit' ? undefined : t.price }, { last, entry: t.triggerPrice ?? t.price ?? last }, { warnings, errors }, fmtPlain);
    }
    // FD-ETOROFEES §2: what the opening costs (only for an order eToro would take).
    const costs = !t.close && errors.length === 0 ? await this.costsOf(t, ins, last) : null;
    return {
      ticket: t,
      displaySymbol: `${ins.crypto?.coin ?? ins.symbol} · ${ins.name}`,
      amount,
      contracts: null,
      price: t.price ?? null,
      triggerPrice: t.triggerPrice ?? null,
      last,
      value,
      margin: !t.close && value !== null ? value / (t.leverage ?? 1) : null,
      available: cash,
      currency: 'USD',
      env: 'live',
      warnings,
      errors,
      costs,
    };
  }

  /** An order's lookup read as a state: filled, rejected (with eToro's reason), cancelled; null: still in flight. */
  private static stateOf(r: Record<string, unknown>): { status: OrderResult['status']; message: string | null } | null {
    const status = obj(r.status);
    const id = num(status.id);
    if (id === 3 || id === 5) return { status: 'filled', message: null };
    if (id === 4 || id === 10) return { status: 'rejected', message: `Refuzat de eToro: ${str(status.errorMessage) ?? str(status.errorCode) ?? 'fără motiv'}` };
    if (id === 7 || id === 9) return { status: 'cancelled', message: 'Anulat la eToro.' };
    return null;
  }

  /** FIX-ETOROPENDING: an order's state now (one lookup); still in flight: pending. */
  async lookup(orderId: string): Promise<{ status: OrderResult['status']; message: string | null }> {
    const r = obj(await this.call('GET', `/api/v2/trading/info/${this.seg()}orders:lookup?orderId=${encodeURIComponent(orderId)}`, randomUUID()));
    return EtoroTrader.stateOf(r) ?? { status: 'pending', message: null };
  }

  /** Reads the order back: filled, rejected (with the reason) or still in flight after a few seconds. */
  private async outcome(orderId: string | null, requestId: string): Promise<OrderResult> {
    for (let i = 0; i < LOOKUP_TRIES; i++) {
      await this.sleep(1000);
      let r: Record<string, unknown>;
      try {
        const q = orderId ? `orderId=${encodeURIComponent(orderId)}` : `referenceId=${encodeURIComponent(requestId)}`;
        r = obj(await this.call('GET', `/api/v2/trading/info/${this.seg()}orders:lookup?${q}`, randomUUID()));
      } catch {
        continue;
      }
      const oid = str(r.orderId) ?? orderId;
      const s = EtoroTrader.stateOf(r);
      if (s) return { status: s.status, orderId: oid, message: s.status === 'cancelled' ? null : s.message, followUps: [] };
    }
    return { status: 'pending', orderId, message: 'Primit de eToro; se execută când piața permite (verifică pagina Tranzacții).', followUps: [] };
  }

  async place(preview: OrderPreview): Promise<OrderResult> {
    const t = preview.ticket;
    const ins = await this.resolve(t.symbol);
    if (t.close) {
      // Position by position: one that fails does not hide the ones already closed.
      const out: string[] = [];
      const failed: string[] = [];
      // A close whose answer was lost may have gone through: told apart from a refusal.
      const unsure: string[] = [];
      let firstError: unknown = null;
      let unsureError: unknown = null;
      // Units of several positions: split on the positions held now (whole ones, then part of the next).
      // FD-ETOROCRYPTO: units are the coin's (a position's „in millions” read times 1 000 000); eToro's own are sent.
      const scale = ins.crypto?.scale ?? 1;
      const plan =
        t.close.units !== undefined && t.close.positionIds.length > 1
          ? closePlan((await this.portfolio(ins.instrumentId, scale)).held.positions, t.close.positionIds, t.close.units)
          : t.close.positionIds.map((id) => ({ id, units: t.close?.units ?? null }));
      if (plan.length === 0) throw new TradingError('REJECTED', 'Pozițiile nu mai sunt deschise.');
      for (const [i, { id: positionId, units: deduct }] of plan.entries()) {
        try {
          const body = { InstrumentId: ins.instrumentId, UnitsToDeduct: deduct === null || scale === 1 ? deduct : Number((deduct / scale).toPrecision(12)) };
          const r = obj(await this.call('POST', `/api/v1/trading/execution/${this.seg()}market-close-orders/positions/${encodeURIComponent(positionId)}`, nthRequestId(t.idemKey, i), body));
          const oid = str(obj(r.orderForClose).orderID ?? obj(r.orderForClose).orderId ?? r.orderId);
          if (oid) out.push(oid);
        } catch (err) {
          firstError ??= err;
          if (err instanceof TradingError && err.code === 'UNKNOWN_OUTCOME') {
            unsureError ??= err;
            unsure.push(positionId);
          } else failed.push(`${positionId} (${(err as Error).message})`);
        }
      }
      const total = plan.length;
      const received = total - failed.length - unsure.length;
      if (received === 0) throw unsureError ?? firstError;
      const parts = [`Închiderea a fost primită pentru ${received} ${received === 1 ? 'poziție' : 'poziții'}`];
      if (failed.length) parts.push(`NU s-au închis: ${failed.join('; ')}`);
      if (unsure.length) parts.push(`nu știm sigur dacă s-au închis (verifică pe eToro): ${unsure.join(', ')}`);
      const message = received === total ? 'Cererea de închidere a fost primită de eToro.' : `${parts.join('; ')}.`;
      return { status: 'sent', orderId: out.join(', ') || null, message, followUps: [] };
    }
    const body = await this.openBody(t, ins, preview.last);
    const r = obj(await this.call('POST', `/api/v2/trading/execution/${this.seg()}orders`, t.idemKey, body));
    return this.outcome(str(r.orderId), t.idemKey);
  }

  /**
   * An opening's body as eToro takes it. FD-ETOROCRYPTO: a coin's units and prices are the coin's; eToro's („in
   * millions”) are sent. Sized as eToro takes it (only units or only an amount: converted at the form's price, as its
   * preview said).
   */
  private async openBody(t: OrderTicket, ins: Resolved, last: number | null): Promise<Record<string, unknown>> {
    const scale = ins.crypto?.scale ?? 1;
    const rate = (v: number | undefined) => (v === undefined || scale === 1 ? v : Number((v * scale).toPrecision(12)));
    const units = (v: number) => (scale === 1 ? v : Number((v / scale).toPrecision(12)));
    const rules = ins.crypto ? await this.eligibility(ins.instrumentId) : null;
    const size = rules ? etoroSize(rules, t, last) : t.amountIn === 'quote' ? { amount: t.amount } : { units: t.amount };
    if (size.error) throw new TradingError('INVALID', size.error);
    return {
      action: 'open',
      transaction: t.side === 'buy' ? 'buy' : 'sellShort',
      instrumentId: ins.instrumentId,
      orderType: t.kind === 'mit' ? 'mit' : t.kind === 'limit_ioc' ? 'limitIOC' : 'mkt',
      leverage: t.leverage ?? 1,
      ...(size.amount !== undefined ? { amount: size.amount, orderCurrency: 'usd' } : { units: units(size.units ?? t.amount) }),
      ...(t.kind === 'mit' ? { triggerRate: rate(t.triggerPrice) } : {}),
      ...(t.kind === 'limit_ioc' ? { limitRate: rate(t.price) } : {}),
      ...(t.stopLoss !== undefined ? { stopLossRate: rate(t.stopLoss) } : {}),
      ...(t.takeProfit !== undefined ? { takeProfitRate: rate(t.takeProfit) } : {}),
    };
  }

  /**
   * FD-ETOROFEES §2: what an opening costs: eToro's own figures for this order, else (a 429, an error, an answer not in
   * USD) Sentiq's rule; null for a coin without eToro's (no rule verified) or without a price. The sum in USD is the
   * sum invested (eToro's `amount`); the position's value is that times the leverage.
   */
  private async costsOf(t: OrderTicket, ins: Resolved, last: number | null): Promise<OrderCosts | null> {
    const entry = t.triggerPrice ?? t.price ?? last;
    if (entry === null || !(entry > 0)) return null;
    const lev = t.leverage ?? 1;
    let body: Record<string, unknown>;
    try {
      body = await this.openBody(t, ins, last);
    } catch {
      return null;
    }
    // What eToro is sent: an amount (the sum invested) or units (a coin's eToro units: the coin's price × scale).
    const amount = typeof body.amount === 'number' ? body.amount : null;
    const sentUnits = typeof body.units === 'number' ? body.units : null;
    const exposure = amount !== null ? amount * lev : sentUnits !== null ? sentUnits * (ins.crypto?.scale ?? 1) * entry : 0;
    const x: CostInputs = { exposure, budget: exposure / lev, entry, side: t.side, leverage: lev };
    const now = Date.now();
    const { stopLossRate: _sl, takeProfitRate: _tp, ...shape } = body;
    const key = `${this.shareKey}|${JSON.stringify(shape)}`;
    let quote: unknown = null;
    const kept = costsKept.get(key);
    if (kept && now - kept.at < COSTS_TTL_MS) quote = kept.body;
    else if (now >= costsPausedUntil) {
      try {
        quote = await this.call('POST', `/api/v2/trading/info/${this.seg()}costs`, randomUUID(), body, true);
        for (const [k, v] of costsKept) if (now - v.at >= COSTS_TTL_MS) costsKept.delete(k);
        costsKept.set(key, { at: now, body: quote });
      } catch (err) {
        if (err instanceof TradingError && err.code === 'RATE_LIMIT') costsPausedUntil = now + COSTS_PAUSE_MS;
        quote = null;
      }
    }
    return (quote !== null ? etoroQuoteCosts(quote, x, !!ins.crypto) : null) ?? etoroRuleCosts(x, !!ins.crypto);
  }

  async cancel(input: CancelInput): Promise<OrderResult> {
    if (!/^\d+$/.test(input.orderId)) throw new TradingError('INVALID', 'Acesta e un SL / TP al unei poziții eToro: se schimbă din eToro.');
    await this.call('DELETE', `/api/v2/trading/execution/${this.seg()}orders/${input.orderId}`, randomUUID());
    return { status: 'cancelled', orderId: input.orderId, message: 'Anularea a fost cerută (dacă ordinul nu s-a executat deja).', followUps: [] };
  }

  // ---------------- FD-ORDEREDIT: a position's stop loss / take profit ----------------

  /** One open position as eToro gives it (with its stop loss / take profit), or null when it is no longer open. */
  private async positionById(positionId: string, fresh = false): Promise<Record<string, unknown> | null> {
    const root = obj(await this.pnl(fresh));
    const pf = Object.keys(obj(root.clientPortfolio)).length ? obj(root.clientPortfolio) : root;
    return arr(pf.positions).find((p) => str(p.positionID ?? p.positionId) === positionId) ?? null;
  }

  async normalizeModify(t: ModifyTicket): Promise<ModifyPlan> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const steps: ModifyStepPlan[] = [];
    const ids: (string | null)[] = [];
    const scales: number[] = [];
    const cache = new Map<string, Record<string, unknown> | null>();
    let last: number | null = null;
    for (const [i, c] of t.changes.entries()) {
      if (c.what === 'order') {
        errors.push('Un ordin eToro în așteptare nu se poate modifica: anulează-l și pune altul.');
        continue;
      }
      const positionId = c.orderId ? etoroProtectionOf({ id: c.orderId, cancellable: false })?.positionId : t.position?.ref;
      if (!positionId) {
        errors.push('Poziția eToro lipsește.');
        continue;
      }
      if (!cache.has(positionId)) cache.set(positionId, await this.positionById(positionId));
      const p = cache.get(positionId);
      if (!p) {
        errors.push('Poziția nu mai e deschisă.');
        continue;
      }
      // FD-ETOROCRYPTO: a coin „in millions”: its levels and units as the coin's (eToro's are sent).
      const instrumentId = num(p.instrumentID ?? p.instrumentId);
      const scale = instrumentId !== null ? await this.scaleOf(instrumentId) : 1;
      const per = (v: number | null) => (v === null || scale === 1 ? v : v / scale);
      const isBuy = p.isBuy !== false;
      const rate = per(num(obj(p.unrealizedPnL).closeRate) ?? num(p.currentRate));
      last = rate ?? last;
      const sl = p.isNoStopLoss === true ? null : per(num(p.stopLossRate));
      const tp = p.isNoTakeProfit === true ? null : per(num(p.takeProfitRate));
      const now = c.what === 'sl' ? (sl !== null && sl > 0 ? sl : null) : tp !== null && tp > 0 ? tp : null;
      if (c.level !== null) protectionChecks(c.what, isBuy, c.level, rate, { errors }, fmtPlain);
      if (c.level === null && c.what === 'sl') {
        warnings.push('Fără stop loss, pierderea poziției nu mai e limitată de un ordin.');
        if ((num(p.leverage) ?? 1) > 1 || !isBuy) warnings.push('eToro poate refuza ștergerea stop loss-ului la o poziție cu levier sau short.');
      }
      if (c.level === now) continue;
      const key = c.what === 'sl' ? 'stopLoss' : 'takeProfit';
      const units = num(p.units);
      steps.push({
        change: i,
        how: 'position',
        orderId: c.orderId,
        side: isBuy ? 'sell' : 'buy',
        kind: c.what,
        before: { price: null, triggerPrice: null, amount: units === null ? null : units * scale, takeProfit: null, stopLoss: null, [key]: now },
        after: { price: null, triggerPrice: null, amount: units === null ? null : units * scale, takeProfit: null, stopLoss: null, [key]: c.level },
        removes: c.level === null,
      });
      ids.push(positionId);
      scales.push(scale);
    }
    if (!steps.length && !errors.length) errors.push('Nimic nu se schimbă: valorile sunt cele de acum.');
    const preview: ModifyPreview = { ticket: t, displaySymbol: t.symbol, last, currency: 'USD', env: '', steps, warnings: [...new Set(warnings)], errors };
    return { preview, internal: { ids, scales } };
  }

  async modify(plan: ModifyPlan): Promise<ModifyResult> {
    const { ids, scales = [] } = plan.internal as { ids: string[]; scales?: number[] };
    // A position's stop loss and take profit go out together, in one request (PATCH .../positions/{id}).
    const byPosition = new Map<string, { body: Record<string, unknown>; changes: number[] }>();
    plan.preview.steps.forEach((s, i) => {
      const id = ids[i] as string;
      const e = byPosition.get(id) ?? { body: {}, changes: [] };
      // FD-ETOROCRYPTO: the coin's level as eToro's („in millions”: times 1 000 000).
      const scale = scales[i] ?? 1;
      const asked = s.kind === 'sl' ? s.after.stopLoss : s.after.takeProfit;
      const level = asked === null || scale === 1 ? asked : Number((asked * scale).toPrecision(12));
      if (s.kind === 'sl') Object.assign(e.body, level === null ? { clearStopLoss: true } : { stopLossRate: level });
      else Object.assign(e.body, level === null ? { clearTakeProfit: true } : { takeProfitRate: level });
      e.changes.push(s.change);
      byPosition.set(id, e);
    });
    const results: (ModifyResult['steps'][number] & { unknown?: boolean })[] = [];
    let n = 0;
    for (const [id, e] of byPosition) {
      try {
        // eToro answers 202: accepted, carried out a moment later.
        await this.call('PATCH', `/api/v2/trading/${this.seg()}positions/${encodeURIComponent(id)}`, nthRequestId(plan.preview.ticket.idemKey, n++), e.body);
        for (const c of e.changes) results.push({ change: c, what: 'cerere primită de eToro', ok: true, orderId: id, message: null });
      } catch (err) {
        const unknown = err instanceof TradingError && err.code === 'UNKNOWN_OUTCOME';
        // FIX-ETOROSLOW: eToro did not answer: the position read again (a few times, eToro applies a change a moment
        // later); the levels asked for there: done.
        if (unknown && (await this.applied(id, e.body))) {
          for (const c of e.changes) results.push({ change: c, what: 'aplicată la eToro (verificat după)', ok: true, orderId: id, message: null });
          continue;
        }
        for (const c of e.changes) results.push({ change: c, what: 'eroare', ok: false, orderId: id, message: unknown ? `${(err as Error).message} eToro n-a răspuns, iar poziția nu arată încă nivelul nou: verifică în Tranzacții peste un minut.` : (err as Error).message, ...(unknown ? { unknown } : {}) });
        if (unknown) break;
      }
    }
    return { status: modifyStatus(results), steps: results.map(({ unknown: _u, ...r }) => r) };
  }

  /** FIX-ETOROSLOW: whether a position shows the stop loss / take profit a change asked for (read up to 3 times, 3 s apart). */
  private async applied(positionId: string, body: Record<string, unknown>): Promise<boolean> {
    const same = (a: number | null, b: unknown) => (b === undefined ? true : typeof b === 'number' && a !== null && Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * 1e-6));
    for (let k = 0; k < ETORO_VERIFY_READS; k++) {
      if (k > 0) await new Promise((r) => setTimeout(r, ETORO_VERIFY_GAP_MS));
      const p = await this.positionById(positionId, true).catch(() => null);
      if (!p) continue;
      const sl = p.isNoStopLoss === true ? null : num(p.stopLossRate);
      const tp = p.isNoTakeProfit === true ? null : num(p.takeProfitRate);
      const slOk = body.clearStopLoss === true ? sl === null || !(sl > 0) : same(sl, body.stopLossRate);
      const tpOk = body.clearTakeProfit === true ? tp === null || !(tp > 0) : same(tp, body.takeProfitRate);
      if (slOk && tpOk) return true;
    }
    return false;
  }
}
