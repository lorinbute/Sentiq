// FD-AIADVICE §3: what the AI reads before its view of a trade on the chart's symbol: the symbol and its session, the
// price on three timeframes (stats and the chart's last candles), the last sessions and today's candle by candle with
// the chart's VWAP and its bands (sessions.ts), the weekly and the monthly VWAP, the sentiment's score, the day's and
// the symbol's news, the calendar, the market (QQQ / SPY / VIX or BTC) and the account the trade would go to (its free
// money and its positions' value). Not Slingshot (25 nov., the user: „la Slingshot mă pot uita și eu … am nevoie de o
// nouă perspectivă”). A part that cannot be read is said, not invented; only the chart's own candles are required.
import { WEIGHT_RO, DEFAULT_WEIGHTS, type BotArea } from '../../shared/bot.ts';
import type { Candle } from '../../shared/indicator/slingshot.ts';
import { SHARE_ZONE, UTC_ZONE } from '../../shared/indicator/vwap.ts';
import { commissionText } from '../../shared/paper.ts';
import { ETORO_LEVERAGES, TRADING, type InstrumentInfo, type TradeMarket, type TradingCaps } from '../../shared/trading.ts';
import { tfSeconds, type Timeframe } from '../../shared/time.ts';
import type { CalendarService } from '../calendar/service.ts';
import type { Logger } from '../log.ts';
import type { MarketData } from '../market/market.ts';
import type { MarketSource } from '../market/source.ts';
import type { StockData } from '../market/stocks.ts';
import type { PaperService } from '../paper/service.ts';
import type { SettingsService } from '../settings.ts';
import type { DailySentimentService } from '../sentiment/daily.ts';
import type { TradingService } from '../exchange/trading/service.ts';
import type { FreeMoneyMemory } from '../exchange/free-money.ts';
import { highImpact, readMood, readSymbolNews } from '../bots/inputs.ts';
import { marketScore } from '../bots/score.ts';
import type { Portfolio } from '../exchange/accounts.ts';
import { STABLES } from '../exchange/cost-basis.ts';
import { anchoredNow, vwapLines } from './sessions.ts';

export type AdviceAsset = 'crypto' | 'stock';

export interface AdviceRequest {
  /** As the chart names it: "BTC/USDT", "AAPL", "EUR/USD", "XAU/USD". */
  symbol: string;
  asset: AdviceAsset;
  tf: Timeframe;
}

/** The account the trade would go to (FD-AIADVICE §3.8, §4). */
export interface AdviceAccount {
  accountId: number;
  label: string;
  exchange: string;
  kind: 'crypto' | 'stocks';
  markets: TradeMarket[];
  /** Free money in `currency` (null: the platform did not say, now or before). */
  free: number | null;
  currency: string;
  /** When `free` was read, if not now: the account did not answer and the last figure read is used (§5). */
  freeAt: number | null;
  /** The open positions' and holdings' value in `currency` (what selling them would free), null when not read. */
  positionsValue: number | null;
  /** The most leverage it allows on this symbol (1: none). */
  maxLeverage: number;
  /** It can open a short on this symbol. */
  canShort: boolean;
  /** The ticket's amount on it: the units (`base`) or a sum (`quote`). */
  amountIn: ('base' | 'quote')[];
  /** Futures / Paper: the amount is the position's value (margin × leverage); eToro: the margin, leverage apart. */
  margined: boolean;
  etoro: boolean;
}

export interface AdviceContext {
  prompt: string;
  /** What it read, for the footer („grafic 1h, 4h, 1 zi; Slingshot; …”). */
  read: string[];
  /** What it could not read. */
  missing: string[];
  price: number;
  account: AdviceAccount | null;
}

export interface AdviceDeps {
  settings: SettingsService;
  stocks: StockData;
  market: MarketData;
  marketSource: MarketSource;
  daily: DailySentimentService;
  calendar: CalendarService;
  trading: TradingService;
  paper: PaperService;
  /** FD-AIADVICE §5: the free money last read from the account, when it does not answer now. */
  freeMoney: Pick<FreeMoneyMemory, 'latest'>;
  /** The account's portfolio (Tranzacții's, kept a few minutes), for its positions' value. */
  portfolio: (accountId: number) => Promise<Portfolio>;
  log: Logger;
}

const LADDER: Timeframe[] = ['15m', '1h', '4h', '1d', '1w'];
const TF_RO: Partial<Record<Timeframe, string>> = { '1d': '1 zi', '1w': '1 săptămână' };
export const tfRo = (tf: Timeframe): string => TF_RO[tf] ?? tf;
/** An age for the AI: „12 min”, „5 h”, „3 zile”. */
export function agoRo(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  return min < 120 ? `${min} min` : min < 48 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} zile`;
}

/** The two timeframes above the chart's (from 15m, 1h, 4h, 1d, 1w), among those allowed. */
export function higherTfs(tf: Timeframe, allowed: readonly Timeframe[]): Timeframe[] {
  const sec = tfSeconds(tf);
  return LADDER.filter((t) => tfSeconds(t) > sec && allowed.includes(t)).slice(0, 2);
}

// ---------------- the stats of one timeframe ----------------

function ema(values: number[], n: number): number | null {
  if (values.length < n) return null;
  const k = 2 / (n + 1);
  let e = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < values.length; i++) e = values[i]! * k + e * (1 - k);
  return e;
}

function rsi(closes: number[], n = 14): number | null {
  if (closes.length <= n) return null;
  let up = 0;
  let dn = 0;
  for (let i = 1; i <= n; i++) {
    const ch = closes[i]! - closes[i - 1]!;
    if (ch > 0) up += ch;
    else dn -= ch;
  }
  up /= n;
  dn /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const ch = closes[i]! - closes[i - 1]!;
    up = (up * (n - 1) + Math.max(0, ch)) / n;
    dn = (dn * (n - 1) + Math.max(0, -ch)) / n;
  }
  return dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
}

function atr(c: Candle[], n = 14): number | null {
  if (c.length <= n) return null;
  const tr = (i: number) => Math.max(c[i]!.h - c[i]!.l, Math.abs(c[i]!.h - c[i - 1]!.c), Math.abs(c[i]!.l - c[i - 1]!.c));
  let a = 0;
  for (let i = 1; i <= n; i++) a += tr(i) / n;
  for (let i = n + 1; i < c.length; i++) a = (a * (n - 1) + tr(i)) / n;
  return a;
}

export interface TfStats {
  tf: Timeframe;
  close: number;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  atrPct: number | null;
  chg20Pct: number | null;
  hi20: number;
  lo20: number;
  hi100: number;
  lo100: number;
  /** The last closed candle's volume over the mean of the 20 before it (null without volume). */
  relVol: number | null;
  bars: number;
}

export function tfStats(tf: Timeframe, c: Candle[]): TfStats | null {
  if (c.length < 2) return null;
  const closes = c.map((x) => x.c);
  const last = c[c.length - 1]!;
  const tail = (n: number) => c.slice(-n);
  const a = atr(c);
  // The volume of the last closed candle (the one still forming has only part of its volume).
  const closedIdx = c.length - 2;
  const prev20 = c.slice(Math.max(0, closedIdx - 20), closedIdx);
  const meanVol = prev20.length ? prev20.reduce((s, x) => s + (x.v ?? 0), 0) / prev20.length : 0;
  const base20 = c.length > 20 ? c[c.length - 21]!.c : null;
  return {
    tf,
    close: last.c,
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    rsi14: rsi(closes),
    atrPct: a === null ? null : (a / last.c) * 100,
    chg20Pct: base20 ? (last.c / base20 - 1) * 100 : null,
    hi20: Math.max(...tail(20).map((x) => x.h)),
    lo20: Math.min(...tail(20).map((x) => x.l)),
    hi100: Math.max(...tail(100).map((x) => x.h)),
    lo100: Math.min(...tail(100).map((x) => x.l)),
    relVol: meanVol > 0 ? (c[closedIdx]!.v ?? 0) / meanVol : null,
    bars: c.length,
  };
}

/** A price for the AI: enough digits for a coin of a few cents, two decimals for a share. */
export const px = (v: number): string => String(Number(Math.abs(v) >= 1000 ? v.toFixed(2) : Math.abs(v) >= 1 ? v.toFixed(4) : v.toPrecision(5)));
const pct = (v: number | null, d = 2) => (v === null ? 'n/a' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`);
const side = (close: number, level: number | null) => (level === null ? 'n/a' : `${px(level)} (prețul ${close >= level ? 'peste' : 'sub'})`);

export function statsLines(s: TfStats): string[] {
  return [
    `Interval ${tfRo(s.tf)} (${s.bars} lumânări): închidere ${px(s.close)}; EMA20 ${side(s.close, s.ema20)}, EMA50 ${side(s.close, s.ema50)}, EMA200 ${side(s.close, s.ema200)}.`,
    `  RSI(14) ${s.rsi14 === null ? 'n/a' : s.rsi14.toFixed(1)}; ATR(14) ${s.atrPct === null ? 'n/a' : `${s.atrPct.toFixed(2)}% din preț`}; schimbare pe 20 de lumânări ${pct(s.chg20Pct)}; maxim / minim pe 20: ${px(s.hi20)} / ${px(s.lo20)}, pe 100: ${px(s.hi100)} / ${px(s.lo100)}; volumul ultimei lumânări închise ${s.relVol === null ? 'n/a' : `${s.relVol.toFixed(2)}× media celor 20 dinainte`}.`,
  ];
}

/** The chart's last candles, compact (UTC time, OHLCV). */
export function candleRows(c: Candle[], n = 40): string[] {
  return c.slice(-n).map((x) => `${new Date(x.t).toISOString().slice(0, 16).replace('T', ' ')} O ${px(x.o)} H ${px(x.h)} L ${px(x.l)} C ${px(x.c)} V ${Math.round(x.v ?? 0)}`);
}

/** The day's close in its range, 0 (the low) … 1 (the high) (research §18: a weak close of the index). */
export const ibsOf = (x: Candle): number | null => (x.h > x.l ? (x.c - x.l) / (x.h - x.l) : null);

// ---------------- reads ----------------

const kindOf = (asset: AdviceAsset): 'crypto' | 'stocks' => (asset === 'crypto' ? 'crypto' : 'stocks');

async function candlesOf(d: AdviceDeps, userId: number, asset: AdviceAsset, symbol: string, tf: Timeframe, count: number): Promise<Candle[]> {
  if (asset === 'stock') return (await d.stocks.candles(symbol, tf, count, userId, false, 'app')).candles;
  const exchange = await d.marketSource.forSymbol(userId, symbol, tf);
  return (await d.market.candles(exchange, symbol, tf, count)).candles;
}

async function allowedTfs(d: AdviceDeps, userId: number, asset: AdviceAsset, symbol: string): Promise<Timeframe[]> {
  if (asset === 'stock') return d.stocks.timeframesFor(symbol, userId);
  return LADDER;
}

/** The account the ticket would open on (FD-AIADVICE §3.8): the one picked last for the kind, else the first eligible. */
export function pickAccount(caps: TradingCaps[], last: number | undefined, req: AdviceRequest): TradingCaps | null {
  const kind = kindOf(req.asset);
  const eligible = caps.filter((a) => a.enabled && a.markets.length > 0 && a.kind === kind);
  return eligible.find((a) => a.accountId === last) ?? eligible[0] ?? null;
}

/** The market the ticket would use on the account: a share's "stock"; a coin's futures for a short or leverage, else spot. */
export function marketFor(a: Pick<TradingCaps, 'kind' | 'markets'>, wantsShortOrLeverage: boolean): TradeMarket {
  if (a.kind === 'stocks') return a.markets.includes('stock') ? 'stock' : (a.markets[0] as TradeMarket);
  if (wantsShortOrLeverage && a.markets.includes('futures')) return 'futures';
  return a.markets.includes('spot') ? 'spot' : (a.markets[0] as TradeMarket);
}

/** The ticket's symbol on a market: a coin's perpetual on futures ("BTC/USDT:USDT"), else as the chart names it. */
export const tradeSymbol = (symbol: string, market: TradeMarket): string => (market === 'futures' && !symbol.includes(':') ? `${symbol}:${symbol.split('/')[1] ?? 'USDT'}` : symbol);

/**
 * What the account's open positions and holdings are worth (FD-AIADVICE §3.8, the user: „ce poți tu să-i trimiți este
 * suma pozițiilor mele”): the holdings' value (not the cash or stablecoins) plus each futures position's margin and its
 * profit or loss. Null when neither could be read.
 */
export function positionsValueOf(pf: Pick<Portfolio, 'currency' | 'balances' | 'positions' | 'errors'>): number | null {
  if (pf.errors.balances && pf.errors.positions) return null;
  let v = 0;
  for (const b of pf.balances) if (!STABLES.has(b.asset) && b.asset !== pf.currency && b.value !== null) v += b.value;
  for (const p of pf.positions) {
    const margin = p.margin ?? (p.notional !== null && p.leverage ? Math.abs(p.notional) / p.leverage : null);
    v += (margin ?? 0) + (p.unrealizedPnl ?? 0);
  }
  return v;
}

export async function readAccount(d: Pick<AdviceDeps, 'trading' | 'settings' | 'paper' | 'freeMoney' | 'portfolio'>, userId: number, req: AdviceRequest, missing: string[], now: number): Promise<{ account: AdviceAccount; lines: string[] } | null> {
  let caps: TradingCaps[];
  try {
    caps = await d.trading.caps(userId);
  } catch {
    missing.push('conturile');
    return null;
  }
  const memory = (await d.settings.forUser(userId)).orderTicket;
  const a = pickAccount(caps, memory.lastAccount[kindOf(req.asset)], req);
  if (!a) return null;
  const platform = TRADING[a.exchange as keyof typeof TRADING];
  const paper = a.exchange === 'paper';
  const etoro = a.exchange === 'etoro';
  const futuresOk = a.markets.includes('futures');
  const margined = paper || (a.kind === 'crypto' && futuresOk);
  // A share on a real-share platform without CFDs cannot be shorted; eToro (CFD), Paper and futures can.
  const canShort = paper || etoro || (a.kind === 'crypto' && futuresOk);
  const market = marketFor(a, canShort && a.kind === 'crypto');
  let ins: InstrumentInfo | null = null;
  try {
    ins = await d.trading.instrument(userId, a.accountId, market, tradeSymbol(req.symbol, market));
  } catch {
    // The account did not answer: the rest of what it says (its position, its leverage) is not known now.
  }
  // The free money: read now, else the last figure read from this account and market (§5), else unknown.
  const wantCurrency = a.kind === 'crypto' ? (market === 'futures' ? 'USDT' : (req.symbol.split('/')[1] ?? 'USDT')) : undefined;
  let free = ins?.availableQuote ?? null;
  let currency = ins?.currency ?? wantCurrency ?? 'USD';
  let freeAt: number | null = null;
  if (free === null && !paper) {
    const last = d.freeMoney.latest(a.accountId, market, wantCurrency);
    if (last) {
      free = last.value;
      currency = last.currency;
      freeAt = last.at;
    }
  }
  if (free === null) missing.push('banii liberi ai contului');
  // What its open positions and holdings are worth (selling them frees money): Tranzacții's read, kept a few minutes.
  let positionsValue: number | null = null;
  let positionsCurrency = currency;
  try {
    const pf = await d.portfolio(a.accountId);
    positionsValue = positionsValueOf(pf);
    positionsCurrency = pf.currency;
  } catch {
    // Not read: said below.
  }
  if (positionsValue === null) missing.push('valoarea pozițiilor din cont');
  const leverageAllowed = margined || etoro;
  const maxLeverage = leverageAllowed ? Math.max(1, Math.floor(ins?.maxLeverage ?? platform?.futures?.maxLeverage ?? (etoro ? 5 : 1))) : 1;
  let cost = 'comisionul exchange-ului, de obicei ~0,1% pe parte';
  if (etoro) cost = a.kind === 'stocks' ? 'eToro: o acțiune cu levier 1 și long e reală (1 USD pe ordin); cu levier sau short e CFD, 0,15% pe parte plus o taxă pe noapte' : 'eToro: 0,15% pe parte (CFD)';
  else if (paper) {
    const p = await d.paper.account(a.accountId).catch(() => undefined);
    cost = p ? `profilul Paper: ${commissionText(p.commission_type, p.commission_value)}` : 'profilul Paper: comisionul lui';
  }
  const pos = ins?.position ?? null;
  const held = ins?.positions ?? [];
  const heldLine = held.length
    ? `Poziții deschise pe simbol: ${held.length} (${held.map((p) => `${p.isBuy === false ? 'SHORT' : 'LONG'} ${p.units} unități${p.openRate ? ` de la ${px(p.openRate)}` : ''}${p.pnl != null ? `, profit ${p.pnl.toFixed(2)} USD` : ''}`).join('; ')}).`
    : null;
  const lines = [
    // The platform only: never the account's name, its keys or its ids (FD-AIADVICE §3.8).
    `Contul: platforma ${a.exchange}${paper ? ' (simulare)' : ''}, piața biletului ${market}.`,
    `Bani liberi: ${free === null ? 'necunoscuți' : `${free.toFixed(2)} ${currency}${freeAt !== null ? ` (ultima citire din cont, de acum ${agoRo(now - freeAt)}; contul nu a răspuns acum)` : ''}`}. Levier maxim pe acest simbol: ${maxLeverage}×${leverageAllowed ? '' : ' (contul nu are levier aici)'}${etoro ? `; la eToro levierul e doar ${ETORO_LEVERAGES.filter((l) => l <= maxLeverage).join('×, ')}×` : ''}. Short: ${canShort ? 'se poate' : 'nu se poate pe acest cont'}.`,
    positionsValue === null
      ? 'Valoarea pozițiilor deschise din cont: necunoscută.'
      : `Valoarea pozițiilor deschise din cont (deținerile și pozițiile, cu profitul sau pierderea lor; vânzându-le se eliberează bani): ${positionsValue.toFixed(2)} ${positionsCurrency}${free !== null && positionsCurrency === currency ? `; cu banii liberi, contul are în total ~${(free + positionsValue).toFixed(2)} ${currency}` : ''}.`,
    `Costul: ${cost}.`,
    ...(etoro ? ['La eToro nu există ordin limită: o intrare la un preț devine „la atingerea prețului” (se execută la piață când prețul ajunge acolo).'] : []),
    heldLine ?? (pos ? `Poziția deja deschisă pe simbol: ${pos.side.toUpperCase()}, ${pos.amount} unități${pos.entryPrice ? `, intrare ${px(pos.entryPrice)}` : ''}.` : 'Nicio poziție deschisă pe simbol în acest cont.'),
  ];
  return {
    account: {
      accountId: a.accountId,
      label: a.label,
      exchange: a.exchange,
      kind: a.kind,
      markets: a.markets,
      free,
      currency,
      freeAt,
      positionsValue: positionsCurrency === currency ? positionsValue : null,
      maxLeverage,
      canShort,
      amountIn: platform?.amountIn ?? ['base'],
      margined,
      etoro,
    },
    lines,
  };
}

async function marketLines(d: AdviceDeps, userId: number, req: AdviceRequest, missing: string[], read: string[]): Promise<string[]> {
  const out: string[] = [];
  const trend = (c: Candle[]) => {
    const e20 = ema(c.map((x) => x.c), 20);
    const e50 = ema(c.map((x) => x.c), 50);
    return e20 === null || e50 === null ? 'n/a' : e20 > e50 ? 'în sus' : 'în jos';
  };
  if (req.asset === 'crypto') {
    try {
      const btc = 'BTC/USDT';
      const [h, dd] = await Promise.all([candlesOf(d, userId, 'crypto', btc, '1h', 120), candlesOf(d, userId, 'crypto', btc, '1d', 120)]);
      const last = h[h.length - 1];
      const ago24 = h[h.length - 25];
      out.push(`BTC: trend pe 1h ${trend(h)}, pe 1 zi ${trend(dd)}; schimbare pe 24 h ${last && ago24 ? pct((last.c / ago24.c - 1) * 100) : 'n/a'}.`);
      read.push('BTC');
    } catch {
      missing.push('BTC');
    }
    return out;
  }
  for (const sym of ['QQQ', 'SPY']) {
    try {
      const dd = await candlesOf(d, userId, 'stock', sym, '1d', 120);
      const allowed = await d.stocks.timeframesFor(sym, userId);
      const h = allowed.includes('1h') ? await candlesOf(d, userId, 'stock', sym, '1h', 120).catch(() => null) : null;
      const n = dd.length;
      const today = dd[n - 1];
      const prev = dd[n - 2];
      const ibs = prev ? ibsOf(prev) : null;
      out.push(
        `${sym}: trend pe 1 zi ${trend(dd)}${h ? `, pe 1h ${trend(h)}` : ''}; schimbare azi ${today && prev ? pct((today.c / prev.c - 1) * 100) : 'n/a'}; închiderea de ieri în intervalul zilei: ${ibs === null ? 'n/a' : `${Math.round(ibs * 100)}%`}${ibs !== null && ibs < 0.2 ? ' (închidere slabă: istoric, zilele următoare au adus peste medie)' : ''}.`,
      );
      read.push(sym);
    } catch {
      missing.push(sym);
    }
  }
  try {
    const vix = await d.stocks.candles('^VIX', '1d', 60, userId, false, 'app');
    const v = vix.candles[vix.candles.length - 1];
    if (v) {
      out.push(`VIX: ${v.c.toFixed(1)} (media pe 60 de zile ${(vix.candles.reduce((a, x) => a + x.c, 0) / vix.candles.length).toFixed(1)}).`);
      read.push('VIX');
    }
  } catch {
    missing.push('VIX');
  }
  return out;
}

/** Everything the AI reads (FD-AIADVICE §3). Throws only when the chart's own candles cannot be read. */
export async function buildAdviceContext(d: AdviceDeps, userId: number, req: AdviceRequest, now: number): Promise<AdviceContext> {
  const read: string[] = [];
  const missing: string[] = [];
  const s = await d.settings.forUser(userId);
  const tz = s.timezone;
  const count = 300;
  const chart = await candlesOf(d, userId, req.asset, req.symbol, req.tf, count);
  if (chart.length < 30) throw new Error('prea puține lumânări');
  const price = chart[chart.length - 1]!.c;
  const allowed = await allowedTfs(d, userId, req.asset, req.symbol).catch(() => [req.tf]);
  const higher = higherTfs(req.tf, allowed);
  const stats: TfStats[] = [tfStats(req.tf, chart)!];
  for (const tf of higher) {
    try {
      const c = await candlesOf(d, userId, req.asset, req.symbol, tf, count);
      const st = tfStats(tf, c);
      if (st) stats.push(st);
    } catch {
      missing.push(`graficul ${tfRo(tf)}`);
    }
  }
  read.push(`grafic ${stats.map((x) => tfRo(x.tf)).join(', ')}`);

  // The last sessions and today's, candle by candle, with the chart's VWAP (FD-AIADVICE §3, the user's method), and
  // the weekly and the monthly VWAP: 15m candles (else 1h) for the sessions, 1h for the week, 4h (else 1 day) for
  // the month.
  let vwap: string[] = [];
  try {
    const zone = req.asset === 'stock' ? SHARE_ZONE : UTC_ZONE;
    const intraTf = (['15m', '1h'] as Timeframe[]).find((t) => allowed.includes(t));
    if (!intraTf) throw new Error('fără interval intraday');
    const intra = await candlesOf(d, userId, req.asset, req.symbol, intraTf, req.asset === 'crypto' ? (intraTf === '15m' ? 480 : 120) : intraTf === '15m' ? 340 : 120);
    const weekTf: Timeframe | undefined = allowed.includes('1h') ? '1h' : undefined;
    const monthTf: Timeframe | undefined = allowed.includes('4h') ? '4h' : allowed.includes('1d') ? '1d' : undefined;
    const [wk, mo] = await Promise.all([
      weekTf ? candlesOf(d, userId, req.asset, req.symbol, weekTf, 300).catch(() => null) : null,
      monthTf ? candlesOf(d, userId, req.asset, req.symbol, monthTf, monthTf === '1d' ? 60 : 300).catch(() => null) : null,
    ]);
    vwap = vwapLines({
      candles: intra,
      tfLabel: tfRo(intraTf),
      tfMs: tfSeconds(intraTf) * 1000,
      zone,
      zoneRo: req.asset === 'stock' ? 'ale New York-ului (bursa deschide la 09:30, închide la 16:00; înainte e pre-market, după e after-hours)' : 'UTC',
      week: wk ? anchoredNow(wk, 'Week', zone) : null,
      month: mo ? anchoredNow(mo, 'Month', zone) : null,
      price,
      now,
    });
    read.push(`VWAP și sesiunile (${tfRo(intraTf)})`);
  } catch {
    missing.push('VWAP-ul și sesiunile');
  }

  // The session and today's change.
  let session = 'crypto: piața e deschisă non-stop';
  let change = '';
  if (req.asset === 'stock') {
    const st = await d.stocks.confirmedStatus().catch(() => null);
    session = st ? `bursa americană: ${st.state === 'open' ? 'deschisă' : st.state === 'pre' ? 'pre-market' : st.state === 'after' ? 'after-hours' : 'închisă'}` : 'bursa americană: starea necunoscută';
    const q = await d.stocks.quote(req.symbol).catch(() => null);
    if (q?.changePct != null) change = `Schimbarea de azi: ${pct(q.changePct)}${q.last != null ? ` (ultimul preț ${px(q.last)})` : ''}.`;
  } else {
    const ago = chart.find((x) => x.t >= now - 24 * 3_600_000);
    if (ago) change = `Schimbarea pe 24 h: ${pct((price / ago.o - 1) * 100)}.`;
  }

  // The market's score, the day's and the symbol's news.
  const area: BotArea = req.asset === 'crypto' ? 'crypto' : 'stocks';
  const coin = req.asset === 'crypto' ? (req.symbol.split('/')[0] as string) : req.symbol;
  let scoreLines: string[] = [];
  let newsLines: string[] = [];
  let drivers: string[] = [];
  try {
    const mood = await readMood(d.daily, userId, tz, area, now);
    const news = await readSymbolNews(d.daily, userId, coin, now);
    // The bots' score of the sentiment and the news, without its Slingshot part (its weight 0).
    const m = marketScore({ day: mood.day, area: mood.area, general: mood.general, symbol: news.score, slingshot: { structure: 'none' } }, { ...DEFAULT_WEIGHTS, slingshot: 0 });
    scoreLines = [
      `Scorul sentimentului și al știrilor (0–100, 50 neutru; peste 50 favorizează long-ul, sub 50 short-ul): ${m.score}.`,
      ...m.parts.filter((p) => p.key !== 'slingshot').map((p) => `- ${WEIGHT_RO[p.key]}: ${p.value === null ? 'fără date' : `${Math.round(p.value)} (${p.note})`}, pondere ${p.weight}.`),
    ];
    drivers = mood.drivers;
    newsLines = news.headlines.map((h) => `- ${h.sentiment === null ? 'fără scor' : h.sentiment.toFixed(2)}: ${h.title}`);
    read.push('scorul sentimentului', `${news.headlines.length} ${news.headlines.length === 1 ? 'știre a simbolului' : 'știri ale simbolului'}`);
  } catch {
    missing.push('știrile și scorul sentimentului');
  }

  // The calendar: high-impact USD events in 24 h; a share's earnings in 14 days (when it is in the user's lists).
  let eventLines: string[] = [];
  try {
    const events = await highImpact(d.calendar, userId, now, now + 24 * 3_600_000);
    eventLines = events.map((e) => `- peste ${Math.max(0, Math.round((e.ts - now) / 60_000))} min: ${e.title}`);
    if (req.asset === 'stock') {
      const earn = (await d.calendar.query({ userId, from: now, to: now + 14 * 86_400_000, earnings: true })).filter((e) => e.source === 'earn' && e.id.toUpperCase().startsWith(`${req.symbol}:`));
      for (const e of earn) eventLines.push(`- rezultatele financiare ${req.symbol} peste ${Math.max(0, Math.round((e.ts - now) / 3_600_000))} h${e.allDay ? ' (ziua lor)' : ''}`);
    }
    read.push(`${eventLines.length} ${eventLines.length === 1 ? 'eveniment' : 'evenimente'}`);
  } catch {
    missing.push('calendarul');
  }

  const market = await marketLines(d, userId, req, missing, read);
  const acc = await readAccount(d, userId, req, missing, now);
  if (acc) read.push('contul');

  const kindRo = req.asset === 'crypto' ? 'crypto' : 'acțiune / ETF american';
  const localTime = new Intl.DateTimeFormat('ro-RO', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(now);
  const lines = [
    `Simbol: ${req.symbol} (${kindRo}). Intervalul graficului: ${tfRo(req.tf)}. Acum: ${localTime} (${tz}). Prețul: ${px(price)}. ${change}`,
    `Sesiunea: ${session}.`,
    '',
    'Prețul pe intervale:',
    ...stats.flatMap(statsLines),
    '',
    ...(vwap.length ? vwap : ['VWAP-ul și sesiunile: nu s-au putut citi.']),
    '',
    ...(scoreLines.length ? scoreLines : ['Scorul sentimentului și al știrilor: fără date.']),
    '',
    'Motivele zilei (+ pozitive, − negative):',
    ...(drivers.length ? drivers.map((x) => `- ${x}`) : ['- niciunul']),
    `Știrile simbolului din ultimele 24 h (scor −1…+1):`,
    ...(newsLines.length ? newsLines : ['- niciuna']),
    '',
    'Calendarul (următoarele 24 h, impact mare, USD; rezultatele financiare în 14 zile):',
    ...(eventLines.length ? eventLines : ['- nimic']),
    '',
    'Piața:',
    ...(market.length ? market : ['- fără date']),
    '',
    ...(acc ? acc.lines : ['Contul: niciun cont al utilizatorului nu tranzacționează acest simbol (nu propune sumă și levier: pune 0 la sumă și 1 la levier).']),
    '',
    `Ultimele ${Math.min(40, chart.length)} lumânări ale graficului (${tfRo(req.tf)}, ora UTC; ultima poate fi încă în formare):`,
    ...candleRows(chart),
  ];
  if (missing.length) lines.push('', `Nu s-au putut citi: ${missing.join(', ')}.`);
  return { prompt: lines.join('\n'), read, missing, price, account: acc?.account ?? null };
}
