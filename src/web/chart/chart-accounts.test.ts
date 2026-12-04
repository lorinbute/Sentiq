// FD-ETOROCRYPTO, TD-ETOROCRYPTO §4: a coin's chart shows an eToro account's coin trades (in USD), a share's chart its
// shares only; the exchanges as before.
import { describe, expect, it } from 'vitest';
import type { AccountView, Portfolio } from '../../shared/api-types.ts';
import { chartPortfolio, chartQuote, holdsOnChart } from './chart-accounts.ts';
import { PNL_COLORS, tradeLinesOf } from './pnl.ts';

const account = (exchange: string, kind: 'crypto' | 'stocks') => ({ id: 1, exchange, kind }) as unknown as AccountView;
const etoro = {
  accountId: 2,
  kind: 'stocks',
  currency: 'USD',
  balances: [
    {
      asset: 'BTC',
      account: 'etoro',
      total: 0.01,
      free: 0.01,
      used: 0,
      price: 90_000,
      value: 900,
      avgPrice: 80_000,
      avgSource: 'broker',
      pnl: 100,
      pnlPct: 12.5,
      crypto: true,
      ref: { positionIds: ['7'], instrumentId: 100000 },
    },
    { asset: 'AAPL', account: 'etoro', total: 2, free: 2, used: 0, price: 200, value: 400, avgPrice: 180, avgSource: 'broker', pnl: 40, pnlPct: 11 },
  ],
  positions: [
    {
      symbol: 'BTC/USD',
      side: 'short',
      contracts: 0.02,
      size: 0.02,
      entryPrice: 95_000,
      markPrice: 90_000,
      unrealizedPnl: 100,
      percentage: 10,
      liquidationPrice: null,
      leverage: 2,
      marginMode: null,
      notional: 1800,
      margin: 950,
      crypto: true,
      ref: { positionIds: ['8'], instrumentId: 100000 },
    },
    {
      symbol: 'TSLA/USD',
      side: 'long',
      contracts: 1,
      size: 1,
      entryPrice: 300,
      markPrice: 310,
      unrealizedPnl: 10,
      percentage: 3,
      liquidationPrice: null,
      leverage: 2,
      marginMode: null,
      notional: 310,
      margin: 150,
    },
  ],
  orders: [
    {
      id: 'sl-8',
      market: 'futures',
      symbol: 'BTC/USD',
      type: 'stop',
      side: 'buy',
      price: null,
      triggerPrice: 99_000,
      amount: 0.02,
      filled: null,
      status: 'open',
      timestamp: null,
      reduceOnly: true,
      stop: 'up',
      cancellable: false,
      crypto: true,
    },
    {
      id: 'sl-9',
      market: 'futures',
      symbol: 'TSLA/USD',
      type: 'stop',
      side: 'sell',
      price: null,
      triggerPrice: 280,
      amount: 1,
      filled: null,
      status: 'open',
      timestamp: null,
      reduceOnly: true,
      stop: 'down',
      cancellable: false,
    },
  ],
  errors: {},
  stale: {},
} as unknown as Portfolio;

describe('the accounts and rows a chart shows', () => {
  it('a coin’s chart: the exchanges and eToro (it trades coins); a share’s chart: the brokers only', () => {
    expect(holdsOnChart(account('kucoin', 'crypto'), false)).toBe(true);
    expect(holdsOnChart(account('etoro', 'stocks'), false)).toBe(true);
    expect(holdsOnChart(account('trading212', 'stocks'), false)).toBe(false);
    expect(holdsOnChart(account('alpaca', 'stocks'), false)).toBe(false);
    expect(holdsOnChart(account('etoro', 'stocks'), true)).toBe(true);
    expect(holdsOnChart(account('kucoin', 'crypto'), true)).toBe(false);
  });

  it('eToro on a coin’s chart: its coins only, in USD; on a share’s chart: its shares only; an exchange’s as it is', () => {
    const coins = chartPortfolio(etoro, false);
    expect(coins.balances.map((b) => b.asset)).toEqual(['BTC']);
    expect(coins.positions.map((p) => p.symbol)).toEqual(['BTC/USD']);
    expect(coins.orders.map((o) => o.id)).toEqual(['sl-8']);
    const shares = chartPortfolio(etoro, true);
    expect(shares.balances.map((b) => b.asset)).toEqual(['AAPL']);
    expect(shares.positions.map((p) => p.symbol)).toEqual(['TSLA/USD']);
    expect(shares.orders.map((o) => o.id)).toEqual(['sl-9']);
    const exchange = { ...etoro, kind: 'crypto' } as Portfolio;
    expect(chartPortfolio(exchange, false)).toBe(exchange);
    expect(chartQuote(etoro, false, 'USDT')).toBe('USD');
    expect(chartQuote(exchange, false, 'USDT')).toBe('USDT');
    expect(chartQuote(etoro, true, 'USD')).toBe('USD');
  });

  it('the BTC/USDT chart draws eToro’s BTC holding and short with their stop loss, in USD', () => {
    const d = chartPortfolio(etoro, false);
    const r = tradeLinesOf(
      { base: 'BTC', quote: chartQuote(d, false, 'USDT'), lastPrice: 90_000, positions: d.positions, balances: d.balances, orders: d.orders, accountId: 2, stock: false },
      PNL_COLORS,
    );
    const roles = r.lines.filter((l) => l.role !== 'pnl').map((l) => [l.role, l.price]);
    expect(roles).toEqual(
      expect.arrayContaining([
        ['entry', 95_000],
        ['sl', 99_000],
        ['entry', 80_000],
      ]),
    );
    expect(r.lines.some((l) => l.price === 280 || l.price === 300)).toBe(false);
  });
});
