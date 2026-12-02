import type { TradeMarket } from '../../shared/trading.ts';

/** The free money of an account's market in a currency, as last read, and when. */
export interface FreeMoney {
  value: number;
  currency: string;
  at: number;
}

/**
 * FD-AIADVICE §5: the last free money read from each account, per market and currency: the order form's read (the
 * exact figure the ticket shows) and the Tranzacții page's (the same figure: eToro's and Trading 212's cash, the free
 * USDT of futures, the free quote of the spot trading account). When the account does not answer at the moment of an
 * AI view, this one is sent, with its age. Kept while the server runs (a restart starts empty).
 */
export class FreeMoneyMemory {
  private readonly last = new Map<string, FreeMoney>();

  private static key(accountId: number, market: TradeMarket, currency: string): string {
    return `${accountId}|${market}|${currency.toUpperCase()}`;
  }

  /** A figure just read; nothing for an unknown one, and an older read never replaces a newer one. */
  remember(accountId: number, market: TradeMarket, currency: string, value: number | null | undefined, at = Date.now()): void {
    if (value == null || !Number.isFinite(value) || value < 0 || !currency) return;
    const k = FreeMoneyMemory.key(accountId, market, currency);
    const prev = this.last.get(k);
    if (prev && prev.at > at) return;
    this.last.set(k, { value, currency: currency.toUpperCase(), at });
  }

  /** The last one of the account's market: in `currency`, or (without one) the newest in any currency. */
  latest(accountId: number, market: TradeMarket, currency?: string): FreeMoney | null {
    if (currency) return this.last.get(FreeMoneyMemory.key(accountId, market, currency)) ?? null;
    let best: FreeMoney | null = null;
    const prefix = `${accountId}|${market}|`;
    for (const [k, v] of this.last) if (k.startsWith(prefix) && (!best || v.at > best.at)) best = v;
    return best;
  }

  /** An account deleted: its figures go. */
  forget(accountId: number): void {
    for (const k of [...this.last.keys()]) if (k.startsWith(`${accountId}|`)) this.last.delete(k);
  }
}
