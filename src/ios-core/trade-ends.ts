// Sentiq.iOS FD-TRADESOUND: the site's watch of the chart's trades (useTradeEndSound) without React: the readings of each
// account kept here, compared only with one made while watching (from `start`: the chart seen, another symbol, the app
// back in front), and never across a gap of more than 50 s (trade-ends' MAX_GAP_MS).
import type { Portfolio } from '../shared/api-types.ts';
import { endedTrades, tradeKeys, type TradeSnapshot } from '../web/chart/trade-ends.ts';
import { chartPortfolio } from '../web/chart/chart-accounts.ts';

// FD-TVLAYOUT (iOS): several charts on screen, each the sound's owner of its symbol: each watches on its own (`watch`, the
// chart's id), so one chart's readings and start never touch another's. Without `watch`: the one chart, as before.
// FD-ETOROCRYPTO: `stock` (the chart's kind) keeps a broker's coins to a coin's chart and its shares to a share's.
export type TradeEndsArgs = { op: 'start'; now: number; watch?: string } | { op: 'read'; accountId: number; at: number; portfolio: Portfolio; base: string; watch?: string; stock?: boolean };

const seen = new Map<string, TradeSnapshot>();
const watchFrom = new Map<string, number>();

/** `read`: whether a trade of the chart's asset ended since this account's last reading. */
export function tradeEndsCall(a: TradeEndsArgs): { ended: boolean } | null {
  const watch = a.watch ?? '';
  if (a.op === 'start') {
    for (const k of [...seen.keys()]) if (k.startsWith(`${watch}|`)) seen.delete(k);
    watchFrom.set(watch, a.now);
    return null;
  }
  const key = `${watch}|${a.accountId}`;
  const prev = seen.get(key);
  const next = tradeKeys(a.stock === undefined ? a.portfolio : chartPortfolio(a.portfolio, a.stock), a.at, a.base);
  seen.set(key, next);
  return { ended: Boolean(prev && prev.at >= (watchFrom.get(watch) ?? Number.POSITIVE_INFINITY) && endedTrades(prev, next).length > 0) };
}
