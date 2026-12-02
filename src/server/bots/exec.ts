// How a bot's order is carried out (TD-BOT §4): through the trading service on the bot's account (the same checks,
// journal and key as the order form; FD-PAPER: a Paper Trading profile's engine fills it), rounded to the platform's
// step first. Every real order's key is saved before it leaves, so a restart sends it again with the same key.
import { perpetualOf, type BotMarginMode, type BotMarket, type BotSide } from '../../shared/bot.ts';
import { ETORO_LEVERAGE_TEXT, isEtoroLeverage, type ClosablePosition, type InstrumentInfo, type OrderTicket } from '../../shared/trading.ts';
import type { TradingService } from '../exchange/trading/service.ts';
import { TradingError } from '../exchange/trading/types.ts';
import { UNSURE_WAIT_MS, type BrokerRefs, type RefsWait } from './state.ts';

export interface BotOrder {
  /** The chart's symbol (BTC/USDT, AAPL); a futures bot trades its perpetual. */
  symbol: string;
  side: 'buy' | 'sell';
  /** In the asset. */
  qty: number;
  /** Closing what the bot holds (reduce-only on futures; at eToro, the bot's own positions). */
  reduce: boolean;
  lev: number;
  /**
   * FIX-BOTMARGIN, futures: the margin it goes with (an opening: the settings'; what adds to or closes a position: the
   * position's). Absent: none named, the pair's (a position from before FIX-BOTMARGIN).
   */
  mm?: BotMarginMode;
  /** The price of the look: the order's estimate (its fill when the platform does not say one). */
  price: number;
  /** eToro: the stop loss a short opens with (the platform asks for one, FD-BOT §10). */
  sl?: number | null;
  /**
   * FIX-ETOROTP: a Slingshot entry's take profit (its stop loss is `sl`): at eToro the position opens with both, as the
   * indicator gives them.
   */
  tp?: number | null;
  /** When the order was first decided (an order sent again after a restart keeps its time). */
  at?: number;
}

export interface Fill {
  qty: number;
  price: number;
  fee: number;
}

/**
 * `retry`: try again at the next look with the same key; `refused`: the platform said no to this order (the key is
 * free again); `problem`: the bot cannot go on by itself; `gone`: the account is no more.
 */
/** `orderId` (FIX-BOTSTRAY): an eToro order it refused, which eToro may still keep waiting (the engine cancels it then). */
export type ExecResult = { ok: true; fill: Fill } | { ok: false; kind: 'retry' | 'refused' | 'problem' | 'gone' | 'unknown'; message: string; orderId?: string | null };

export interface Executor {
  /**
   * `ready`: called with the quantity that will leave, just before it leaves (the engine saves the key then). `again`: an
   * order sent before with this key, sent as it was (no new rounding or checks: it may have gone through already).
   */
  order(o: BotOrder, key: string, ready?: (qty: number) => Promise<void>, again?: boolean): Promise<ExecResult>;
}

const RETRY = new Set(['RATE_LIMIT', 'IN_PROGRESS']);
const REFUSED = new Set(['INVALID', 'MIN_SIZE', 'INSUFFICIENT', 'REJECTED', 'MARKET_CLOSED']);
const INSTRUMENT_TTL_MS = 60 * 60_000;

/** What the trading service's answer means for the bot. */
function outcomeOf(err: unknown): ExecResult {
  if (err instanceof TradingError) {
    if (RETRY.has(err.code)) return { ok: false, kind: 'retry', message: err.message };
    if (REFUSED.has(err.code)) return { ok: false, kind: 'refused', message: err.message };
    if (err.code === 'NO_ACCOUNT') return { ok: false, kind: 'gone', message: err.message };
    // FIX-BOTUNSURE: the platform did not answer (a timeout): the order may have gone through; the engine looks for it.
    if (err.code === 'UNKNOWN_OUTCOME') return { ok: false, kind: 'unknown', message: err.message };
    return { ok: false, kind: 'problem', message: err.message };
  }
  // The network, the database: the same key next time (the journal answers for an order that did leave).
  return { ok: false, kind: 'retry', message: (err as Error).message };
}

/**
 * Rounds down to the platform's step (a step of 0.001 keeps 0.0019 as 0.001). A whole number of steps stays whole: the
 * tolerance is relative, since 3 × 2.56410256 / 1e-8 is 769230767.9999999 in floating point, not 769230768.
 */
export function floorToStep(qty: number, step: number | null): number {
  if (step === null || !(step > 0)) return qty;
  const x = qty / step;
  const n = Math.floor(x + Math.max(1e-9, Math.abs(x) * 1e-12));
  return Number((n * step).toFixed(12));
}

export interface RealExecDeps {
  trading: TradingService;
  userId: number;
  accountId: number;
  market: BotMarket;
  /** The account's platform: eToro closes by position (FD-BOT §10). */
  etoro: boolean;
  /** FIX-PAPERLEV: a Paper Trading profile: every market takes leverage, margin and reduce-only, as futures. */
  paper?: boolean;
  /** eToro: the bot's positions (the engine's state, changed here) and the openings still to find. */
  refs: Record<string, BrokerRefs>;
  refsWait: Record<string, RefsWait>;
  /** FIX-ETOROUNITS: the openings found, with their real units and price (the engine takes them). */
  found?: Record<string, { side: BotSide; units: number; openRate: number | null }>;
  feePct: number;
  /** Instruments read in the last hour (one per account, market and symbol), shared by the engine's looks. */
  instruments: Map<string, { info: InstrumentInfo; at: number }>;
  now: () => number;
}

export class RealExec implements Executor {
  private readonly d: RealExecDeps;

  constructor(d: RealExecDeps) {
    this.d = d;
  }

  /** eToro: positions apart, closed by id (FD-BOT §10). */
  get etoro(): boolean {
    return this.d.etoro;
  }

  /** The symbol the platform trades: the perpetual on futures. */
  tradeSymbol(symbol: string): string {
    return this.d.market === 'futures' ? perpetualOf(symbol) : symbol;
  }

  /** The platform's step for a symbol's quantity (a grid's units are whole steps). */
  async step(symbol: string): Promise<number | null> {
    return (await this.instrument(this.tradeSymbol(symbol), false)).amountStep;
  }

  private async instrument(symbol: string, fresh: boolean): Promise<InstrumentInfo> {
    const key = `${this.d.accountId}|${this.d.market}|${symbol}`;
    const known = this.d.instruments.get(key);
    if (!fresh && known && this.d.now() - known.at < INSTRUMENT_TTL_MS) return known.info;
    const info = await this.d.trading.instrument(this.d.userId, this.d.accountId, this.d.market, symbol);
    this.d.instruments.set(key, { info, at: this.d.now() });
    return info;
  }

  /** eToro: the bot's position ids on a symbol. */
  private pool(symbol: string): BrokerRefs {
    return (this.d.refs[symbol] ??= { long: [], short: [] });
  }

  /**
   * eToro: the positions open now on the instrument; an opening still to find is found among them (the new ones of its
   * side: not seen before it, or opened since it), and the bot's ids that are gone are forgotten.
   */
  private async positions(o: BotOrder): Promise<ClosablePosition[]> {
    const open = (await this.instrument(o.symbol, true)).positions ?? [];
    const pool = this.pool(o.symbol);
    const wait = this.d.refsWait[o.symbol];
    if (wait) {
      const mine = new Set([...pool.long, ...pool.short]);
      const found = open.filter((p) => p.isBuy === (wait.side === 'long') && !mine.has(p.id) && (wait.before ? !wait.before.includes(p.id) : (p.openedAt ?? 0) >= wait.at - 60_000)).map((p) => p.id);
      if (found.length) {
        pool[wait.side].push(...found);
        delete this.d.refsWait[o.symbol];
        // FIX-ETOROUNITS: what eToro really opened (its units from the amount sent, at its own price).
        const mine = open.filter((p) => found.includes(p.id));
        const units = mine.reduce((a, p) => a + p.units, 0);
        if (this.d.found && units > 0) this.d.found[o.symbol] = { side: wait.side, units, openRate: mine[0]?.openRate ?? null };
      }
    }
    const ids = new Set(open.map((p) => p.id));
    pool.long = pool.long.filter((id) => ids.has(id));
    pool.short = pool.short.filter((id) => ids.has(id));
    return open;
  }

  /** FIX-BOTSTRAY: cancels an order at eToro (one it counted refused that eToro still keeps waiting). */
  async cancelStray(orderId: string, symbol: string): Promise<void> {
    await this.d.trading.cancel(this.d.userId, this.d.accountId, { orderId, symbol, market: 'stock', trigger: false });
  }

  /** FIX-BOT24: eToro's price of a share now (any hour, any exchange); null: none. */
  async platformPrice(symbol: string): Promise<number | null> {
    return this.d.trading.price(this.d.userId, this.d.accountId, symbol);
  }

  /**
   * FIX-ETOROPENDING: an opening sent that has not shown as a position yet: still on its way (pending), or refused /
   * cancelled by eToro (void: the wait is dropped, the bot drops the position it noted). Its state is asked at eToro by
   * its id (an older wait without one: its order found in Sentiq's log). Null: no opening waits there.
   */
  async opening(symbol: string): Promise<{ side: BotSide; state: 'pending' | 'void'; message: string | null } | null> {
    if (!this.d.refsWait[symbol]) return null;
    await this.positions({ symbol, side: 'buy', qty: 0, reduce: false, lev: 1, price: 0 });
    const w = this.d.refsWait[symbol];
    if (!w) return null;
    const drop = (message: string | null) => {
      delete this.d.refsWait[symbol];
      return { side: w.side, state: 'void' as const, message };
    };
    let orderId = w.orderId ?? null;
    if (!orderId) {
      const log = await this.d.trading.openingSince(this.d.userId, this.d.accountId, symbol, w.side === 'long' ? 'buy' : 'sell', w.at - 60_000).catch(() => null);
      // Refused before leaving (the checks) or after (eToro's answer); an error: never sent.
      if (log && (log.status === 'rejected' || log.status === 'error')) return drop(log.message);
      orderId = log?.orderId ?? null;
      // FIX-BOTUNSURE: eToro did not answer it and no position of it shows after `UNSURE_WAIT_MS`: it did not open.
      if (!orderId && (w.unsure || log?.status === 'unknown') && this.d.now() - w.at >= UNSURE_WAIT_MS)
        return drop(`eToro nu a răspuns la ordin, iar după ${UNSURE_WAIT_MS / 60_000} minute nu arată nicio poziție deschisă de el`);
    }
    if (orderId) {
      const s = await this.d.trading.orderState(this.d.userId, this.d.accountId, orderId).catch(() => null);
      if (s && (s.status === 'rejected' || s.status === 'cancelled')) return drop(s.message);
    }
    return { side: w.side, state: 'pending', message: null };
  }

  /**
   * eToro: the units the bot's own positions of a side still have (their ids read again); null while an opening of that
   * side has not shown yet (nothing can be told).
   */
  async ownUnits(symbol: string, side: BotSide): Promise<number | null> {
    const open = await this.positions({ symbol, side: 'buy', qty: 0, reduce: false, lev: 1, price: 0 });
    if (this.d.refsWait[symbol]?.side === side) return null;
    const ids = this.pool(symbol)[side];
    return open.filter((p) => ids.includes(p.id)).reduce((a, p) => a + p.units, 0);
  }

  async order(o: BotOrder, key: string, ready?: (qty: number) => Promise<void>, again = false): Promise<ExecResult> {
    try {
      if (this.d.etoro) return await this.etoroOrder(o, key, ready, again);
    } catch (err) {
      return outcomeOf(err);
    }
    const symbol = this.tradeSymbol(o.symbol);
    const futures = this.d.market === 'futures';
    const margined = futures || this.d.paper === true;
    let qty = o.qty;
    try {
      if (!again) {
        // A spot sale never asks for more than is free (a fee taken in the asset leaves a little less than was bought).
        const info = await this.instrument(symbol, !futures && o.side === 'sell');
        if (!futures && o.side === 'sell' && info.availableBase !== null) qty = Math.min(qty, info.availableBase);
        qty = floorToStep(qty, info.amountStep);
        if (!(qty > 0) || (info.minAmount !== null && qty < info.minAmount)) return { ok: false, kind: 'refused', message: `Cantitatea (${qty}) e sub minimul platformei pe ${symbol}.` };
        if (info.minCost !== null && qty * o.price < info.minCost) return { ok: false, kind: 'refused', message: `Ordinul (${(qty * o.price).toFixed(2)} ${info.currency}) e sub minimul platformei pe ${symbol} (${info.minCost} ${info.currency}).` };
        await ready?.(qty);
      }
      const result = await this.d.trading.place(this.d.userId, {
        accountId: this.d.accountId,
        idemKey: key,
        market: this.d.market,
        symbol,
        side: o.side,
        kind: 'market',
        amount: qty,
        amountIn: 'base',
        ...(margined && !o.reduce ? { leverage: Math.max(1, Math.min(125, Math.round(o.lev))) } : {}),
        ...(margined && o.reduce ? { reduceOnly: true } : {}),
        ...(margined && o.mm ? { marginMode: o.mm } : {}),
      });
      // FD-PAPER: a Paper Trading profile says the execution itself (its price, its commission).
      if (result.fill) return { ok: true, fill: { qty: result.fill.qty, price: result.fill.price, fee: result.fill.fee } };
      // FIX-CONTRACTROUND: the amount that left (rounded by the platform), not the one asked for.
      const placed = result.amount !== undefined && result.amount > 0 ? result.amount : qty;
      return { ok: true, fill: { qty: placed, price: o.price, fee: (placed * o.price * this.d.feePct) / 100 } };
    } catch (err) {
      return outcomeOf(err);
    }
  }

  /**
   * eToro (FD-BOT §10): an opening is a new position (a short, FIX-ETOROLEV: a leverage over 1×, with its stop loss), whose id becomes the bot's; a closing
   * closes the bot's positions of that side, all or `qty` units of them, never the user's.
   */
  private async etoroOrder(o: BotOrder, key: string, ready?: (qty: number) => Promise<void>, again = false): Promise<ExecResult> {
    const side: BotSide = o.reduce ? (o.side === 'sell' ? 'long' : 'short') : o.side === 'buy' ? 'long' : 'short';
    const base: OrderTicket = { accountId: this.d.accountId, idemKey: key, market: 'stock', symbol: o.symbol, side: o.side, kind: 'market', amount: o.qty, amountIn: 'base' };
    if (o.reduce) {
      const open = await this.positions(o);
      const ids = this.pool(o.symbol)[side];
      if (!ids.length) return { ok: false, kind: 'refused', message: `Botul nu mai are poziții ${side} pe ${o.symbol} la eToro (închise din afara lui?).` };
      const units = open.filter((p) => ids.includes(p.id)).reduce((a, p) => a + p.units, 0);
      const qty = Math.min(o.qty, units);
      if (!again) await ready?.(qty);
      await this.d.trading.place(this.d.userId, { ...base, amount: qty, close: { positionIds: [...ids], ...(qty < units - 1e-9 ? { units: qty } : {}) } });
      return { ok: true, fill: { qty, price: o.price, fee: (qty * o.price * this.d.feePct) / 100 } };
    }
    // FIX-ETOROLEV: the bot's leverage goes with the opening; eToro asks for a stop loss with a short and a leverage over 1×.
    const lev = Math.max(1, Math.min(125, Math.round(o.lev || 1)));
    // FIX-ETOROLEV3: a leverage eToro refuses is not sent (a bot saved with one before the rule).
    if (!isEtoroLeverage(lev)) return { ok: false, kind: 'refused', message: `${ETORO_LEVERAGE_TEXT} Botul are ${lev}×: schimbă-i levierul.` };
    const needsSl = side === 'short' || lev > 1;
    // FIX-ETOROTP: an entry with its take profit (Slingshot) opens with both levels.
    const tp = o.tp && o.tp > 0 ? o.tp : null;
    const withSl = (needsSl || tp !== null) && o.sl && o.sl > 0;
    if (needsSl && !(o.sl && o.sl > 0))
      return { ok: false, kind: 'refused', message: `eToro cere stop loss la ${side === 'short' ? 'un short' : 'un levier peste 1×'}: botul nu are unul pentru această intrare.` };
    // The positions before: the new one after the order is the bot's.
    const before = again ? null : (await this.positions(o)).map((p) => p.id);
    if (!again) await ready?.(o.qty);
    const at = o.at ?? this.d.now();
    let r;
    try {
      r = await this.d.trading.place(this.d.userId, { ...base, ...(lev > 1 ? { leverage: lev } : {}), ...(withSl ? { stopLoss: o.sl as number } : {}), ...(tp !== null ? { takeProfit: tp } : {}) });
    } catch (err) {
      if (!(err instanceof TradingError && err.code === 'UNKNOWN_OUTCOME')) throw err;
      // FIX-BOTUNSURE (the user: „de ce nu verifici ulterior? … verifică statusul”): eToro did not answer. The position
      // is noted as on its way; the next looks find it among the account's positions (it is then the bot's), or drop it
      // when none shows within `UNSURE_WAIT_MS`.
      this.d.refsWait[o.symbol] = { side, at, before, orderId: null, unsure: true };
      return { ok: true, fill: { qty: o.qty, price: o.price, fee: (o.qty * o.price * this.d.feePct) / 100 } };
    }
    // FIX-ETOROPENDING: eToro's answer read: refused or cancelled, no position (nothing to wait for).
    if (r.status === 'rejected' || r.status === 'cancelled') return { ok: false, kind: 'refused', message: r.message ?? (r.status === 'cancelled' ? 'eToro a anulat ordinul.' : 'eToro a refuzat ordinul.'), orderId: r.orderId };
    this.d.refsWait[o.symbol] = { side, at, before, orderId: r.orderId };
    try {
      await this.positions(o);
    } catch {
      // found at the next reading of the positions
    }
    return { ok: true, fill: { qty: o.qty, price: o.price, fee: (o.qty * o.price * this.d.feePct) / 100 } };
  }
}
