// FD-ETOROCRYPTO, TD-ETOROCRYPTO §4: which accounts' trades a chart shows, and which of their rows. A share's chart: the
// brokers'; a coin's: the exchanges' and a broker's that trades coins too (eToro), its coin rows only, in USD. Shared by
// the chart page (useTradeLines, useTradeEndSound) and the iOS engine (ios-core/trades.ts).
import type { AccountView, Portfolio } from '../../shared/api-types.ts';
import { TRADING } from '../../shared/trading.ts';

/** Whether an account's trades can be on this chart (`stock`: a share's chart, else a coin's). */
export function holdsOnChart(a: Pick<AccountView, 'kind' | 'exchange'>, stock: boolean): boolean {
  if ((a.kind === 'stocks') === stock) return true;
  return !stock && TRADING[a.exchange as keyof typeof TRADING]?.coins === true;
}

/** A broker's portfolio as this chart sees it: on a coin's chart only its coins, on a share's chart none of them. */
export function chartPortfolio(p: Portfolio, stock: boolean): Portfolio {
  if (p.kind !== 'stocks') return p;
  const keep = (r: { crypto?: boolean }) => !!r.crypto !== stock;
  return { ...p, positions: p.positions.filter(keep), balances: p.balances.filter(keep), orders: p.orders.filter(keep) };
}

/** The quote an account's trades on this chart are in: a broker's coins are in USD (the chart's may be USDT). */
export const chartQuote = (p: Pick<Portfolio, 'kind'>, stock: boolean, quote: string): string => (!stock && p.kind === 'stocks' ? 'USD' : quote);
