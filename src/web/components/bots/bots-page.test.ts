// FD-BOTSPAGE: the Boți page's cards and order, as the iOS app's.
import { describe, expect, it } from 'vitest';
import type { BotView } from '../../../shared/bot.ts';
import type { WatchItem } from '../../../shared/api-types.ts';
import { zonedTimeToUtc } from '../../../shared/time.ts';
import { accountRowOf, applyBotOrder, botChartPath, botFoot, botLine, botPnl, botRate, botsSubtitle, botTrades, budgetShare, budgetUsed, firstCryptoPair, sectionOrder, waitingOrderOf } from './bots-page.ts';

const TZ = 'Europe/Bucharest';
const bot = (o: Partial<BotView> = {}): BotView => ({
  id: 1,
  name: 'Acțiuni',
  notify: false,
  strategy: 'premium',
  exec: 'real',
  market: 'stock',
  area: 'stocks',
  symbols: ['SPCX', 'ANT'],
  tf: '5m',
  account: null,
  status: 'running',
  statusReason: null,
  startsAt: zonedTimeToUtc('2026-11-17', TZ, 18, 55),
  endsAt: null,
  currency: 'USD',
  maxAmount: 1000,
  committed: 130,
  realized: 20,
  unrealized: -5.5,
  trades: 7,
  wins: 5,
  openPositions: 1,
  createdAt: 0,
  ranAt: null,
  ...o,
});

describe('a bot’s card (FD-BOTSPAGE)', () => {
  it('its result, its share of the budget, the budget in play, its numbers', () => {
    const b = bot();
    expect([botPnl(b), budgetUsed(b)]).toEqual([14.5, 0.13]);
    expect(budgetShare(b)).toBeCloseTo(1.45, 10);
    expect(budgetShare(bot({ maxAmount: 0 }))).toBeNull();
    expect(budgetUsed(bot({ committed: 2000 }))).toBe(1);
    expect([botLine(b), botTrades(b), botRate(b), botRate(bot({ trades: 0, wins: 0 }))]).toEqual(['Slingshot · 5m', '7 · 5 / 2', '71,4 %', '—']);
  });

  it('its timeline: running, scheduled, ended', () => {
    const end = zonedTimeToUtc('2026-11-30', TZ, 9);
    expect(botFoot(bot({ endsAt: end }), TZ)).toMatch(/^Pornit 17 nov\.?, 18:55 · se termină 30 nov\.?$/);
    expect(botFoot(bot({ status: 'scheduled' }), TZ)).toMatch(/^Pornește 17 nov\.?, 18:55$/);
    expect(botFoot(bot({ status: 'ended', endsAt: end }), TZ)).toMatch(/^17 nov\.? – 30 nov\.?$/);
  });

  it('the title line: the running ones and the result of those not ended', () => {
    expect(botsSubtitle([bot(), bot({ id: 2, status: 'paused', realized: -4, unrealized: null }), bot({ id: 3, status: 'ended', realized: 100 })])).toBe('1 activ · +10,50 USD');
    expect(botsSubtitle([])).toBe('0 activi · 0,00 USD');
  });
});

describe('the bots’ order (FIX-BOTORDER)', () => {
  it('those named first, in order; the others after, as listed; a section moved keeps the other', () => {
    const list = [bot({ id: 1 }), bot({ id: 2 }), bot({ id: 3, status: 'ended' }), bot({ id: 4 })];
    expect(applyBotOrder(list, [4, 1]).map((b) => b.id)).toEqual([4, 1, 2, 3]);
    expect(sectionOrder(list, [4, 2, 1], true)).toEqual([4, 2, 1, 3]);
    expect(sectionOrder(list, [3], false)).toEqual([1, 2, 4, 3]);
  });
});

describe('where a bot leads', () => {
  it('its symbol’s chart: a share, a forex pair, a coin; a new bot’s first coin', () => {
    expect(botChartPath('SPCX', 'stocks')).toBe('/charts/s/SPCX');
    expect(botChartPath('EUR/USD', 'stocks')).toBe('/charts/f/EUR-USD');
    expect(botChartPath('BTC/USDT', 'crypto')).toBe('/charts/BTC/USDT');
    const w = (kind: WatchItem['kind'], coin: string, quote = 'USDT'): WatchItem => ({ coin, quote, position: 0, aliases: [], kind, name: null, exchange: null });
    expect(firstCryptoPair([w('stock', 'AAPL', 'USD'), w('crypto', 'SOL')])).toBe('SOL/USDT');
    expect(firstCryptoPair(undefined)).toBe('BTC/USDT');
  });
});

describe('a bot’s position on its account', () => {
  const row = (symbol: string, side: string, size: number) => ({ symbol, side, size, contracts: size });
  it('by its pair and side (a share by its ticker, a pair at eToro compact); of several, the closest size', () => {
    const rows = [row('BTC/USDT:USDT', 'long', 0.01), row('SPCX/USD', 'short', 3), row('SPCX/USD', 'short', 5), row('EURUSD/USD', 'long', 100)];
    expect(accountRowOf(rows, { symbol: 'BTC/USDT', side: 'long', qty: 0.01 }, 'crypto')).toBe(rows[0]);
    expect(accountRowOf(rows, { symbol: 'BTC/USDT', side: 'short', qty: 0.01 }, 'crypto')).toBeNull();
    expect(accountRowOf(rows, { symbol: 'SPCX', side: 'short', qty: 5 }, 'stocks')).toBe(rows[2]);
    expect(accountRowOf(rows, { symbol: 'EUR/USD', side: 'long', qty: 100 }, 'stocks')).toBe(rows[3]);
  });

  it('FIX-ETOROOPENORDERS: its opening waiting at eToro: the market order on its ticker, selling for a short, the closest size', () => {
    const order = (id: string, symbol: string, side: string, amount: number | null, type = 'market', cancellable?: boolean) => ({ id, symbol, side, amount, type, cancellable });
    const orders = [order('sl-1', 'SNDK/USD', 'sell', 6.7, 'stop', false), order('1', 'SNDK/USD', 'sell', 3), order('2', 'SNDK/USD', 'sell', 6.756), order('3', 'SNDK/USD', 'buy', 6.756), order('4', 'NVDA/USD', 'sell', null)];
    expect(waitingOrderOf(orders, { symbol: 'SNDK', side: 'short', qty: 6.756756 }, 'stocks')?.id).toBe('2');
    expect(waitingOrderOf(orders, { symbol: 'SNDK', side: 'long', qty: 6.756756 }, 'stocks')?.id).toBe('3');
    expect(waitingOrderOf(orders, { symbol: 'NVDA', side: 'short', qty: 4.23 }, 'stocks')?.id).toBe('4');
    expect(waitingOrderOf(orders, { symbol: 'META', side: 'short', qty: 1 }, 'stocks')).toBeNull();
  });
});

