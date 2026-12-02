// FD-CLOSEALL: „Închide tot”: each open position the confirmation named, closed at market as its own „Închide” closes
// it (the site's `closeSeed`): the opposite side, the whole size, reduce-only where the market has it (futures, a Paper
// Trading profile), eToro by its positions.
import type { PositionRow } from '../accounts.ts';
import type { CloseAllInput, OrderTicket, TradeMarket } from '../../../shared/trading.ts';
import { isPaperExchange } from '../../../shared/providers.ts';

/** What the ticket needs of the account. */
export interface CloseAccount {
  id: number;
  exchange: string;
  kind: 'crypto' | 'stocks';
  markets: readonly TradeMarket[];
}

/** A position's closing order, or why Sentiq cannot close it. */
export function closeTicket(a: CloseAccount, pos: PositionRow, idemKey: string): { ticket: OrderTicket } | { reason: string } {
  const base = pos.symbol.split('/')[0] ?? pos.symbol;
  const side = pos.side === 'short' ? 'buy' : 'sell';
  const amount = Math.abs(pos.size ?? pos.contracts);
  const common = { accountId: a.id, idemKey, kind: 'market', amountIn: 'base' } as const;
  if (a.exchange === 'etoro') {
    // A copied position belongs to its copy (eToro closes it there): it has no position of the user's to close.
    const ids = pos.ref?.positionIds;
    if (!ids?.length) return { reason: 'Poziția e copiată de la alt investitor: se închide din copiere, pe eToro.' };
    return { ticket: { ...common, market: 'stock', symbol: base, side, amount: amount > 0 ? amount : 1, close: { positionIds: ids } } };
  }
  if (!(amount > 0)) return { reason: 'Mărimea poziției nu se poate citi acum.' };
  const paper = isPaperExchange(a.exchange);
  // FIX-PAPERLEV: a profile's position closes reduce-only on its own market (a spot pair has no settlement), never turning.
  if (a.kind === 'stocks') return { ticket: { ...common, market: 'stock', symbol: base, side, amount, ...(paper ? { reduceOnly: true } : {}) } };
  const market: TradeMarket = paper && !pos.symbol.includes(':') ? 'spot' : 'futures';
  if (!a.markets.includes(market)) return { reason: market === 'futures' ? 'Tranzacționarea nu e pornită pentru futures pe acest cont.' : 'Tranzacționarea nu e pornită pentru spot pe acest cont.' };
  const mode = pos.marginMode === 'cross' || pos.marginMode === 'isolated' ? pos.marginMode : undefined;
  return { ticket: { ...common, market, symbol: pos.symbol, side, amount, reduceOnly: true, ...(mode ? { marginMode: mode } : {}) } };
}

/**
 * The open rows of the positions asked for, in the order asked (null: closed since); each row matched once (its symbol and
 * side, and its eToro positions when named).
 */
export function matchPositions(open: readonly PositionRow[], asked: CloseAllInput['positions']): (PositionRow | null)[] {
  const used = new Set<number>();
  const same = (a: readonly string[] | undefined, b: readonly string[] | undefined) => !a || (b !== undefined && a.length === b.length && a.every((x) => b.includes(x)));
  return asked.map((w) => {
    const i = open.findIndex((p, k) => !used.has(k) && p.symbol === w.symbol && p.side === w.side && same(w.ids, p.ref?.positionIds));
    if (i < 0) return null;
    used.add(i);
    return open[i] as PositionRow;
  });
}
