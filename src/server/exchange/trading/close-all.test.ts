// FD-CLOSEALL: each position's closing order, as its own „Închide” makes it, and the rows the confirmation named.
import { describe, expect, it } from 'vitest';
import type { PositionRow } from '../accounts.ts';
import { closeTicket, matchPositions, type CloseAccount } from './close-all.ts';

const KEY = '0f3c2a1e-5b6d-4c7e-8f90-000000000001';
const pos = (o: Partial<PositionRow> = {}): PositionRow => ({
  symbol: 'BTC/USDT:USDT',
  side: 'long',
  contracts: 3,
  size: 0.003,
  entryPrice: 90_000,
  markPrice: 91_000,
  unrealizedPnl: 3,
  percentage: 1,
  liquidationPrice: null,
  leverage: 5,
  marginMode: 'isolated',
  notional: 273,
  ...o,
});
const kucoin: CloseAccount = { id: 7, exchange: 'kucoin', kind: 'crypto', markets: ['spot', 'futures'] };

describe('„Închide tot”: a position closed as its „Închide” closes it (FD-CLOSEALL)', () => {
  it('a futures position: the other side at market, all of it in the asset, reduce-only, its margin mode', () => {
    expect(closeTicket(kucoin, pos(), KEY)).toEqual({
      ticket: { accountId: 7, idemKey: KEY, kind: 'market', amountIn: 'base', market: 'futures', symbol: 'BTC/USDT:USDT', side: 'sell', amount: 0.003, reduceOnly: true, marginMode: 'isolated' },
    });
    const short = closeTicket(kucoin, pos({ side: 'short', marginMode: 'cross', size: null, contracts: 2 }), KEY);
    expect(short).toMatchObject({ ticket: { side: 'buy', amount: 2, marginMode: 'cross' } });
    // A margin mode the platform does not name: none sent (the pair's, as a bot's close).
    const plain = closeTicket(kucoin, pos({ marginMode: null }), KEY) as { ticket: Record<string, unknown> };
    expect(plain.ticket).toMatchObject({ reduceOnly: true, side: 'sell' });
    expect(Object.hasOwn(plain.ticket, 'marginMode')).toBe(false);
  });

  it('not closable from Sentiq: futures not switched on, no size', () => {
    expect(closeTicket({ ...kucoin, markets: ['spot'] }, pos(), KEY)).toEqual({ reason: 'Tranzacționarea nu e pornită pentru futures pe acest cont.' });
    expect(closeTicket(kucoin, pos({ size: 0, contracts: 0 }), KEY)).toEqual({ reason: 'Mărimea poziției nu se poate citi acum.' });
  });

  it('eToro: by its positions (the symbol eToro knows); a copied one belongs to its copy', () => {
    const etoro: CloseAccount = { id: 3, exchange: 'etoro', kind: 'stocks', markets: ['stock'] };
    const row = pos({ symbol: 'SPCX/USD', side: 'short', size: 5, contracts: 5, ref: { positionIds: ['3411'], instrumentId: 15618 } });
    expect(closeTicket(etoro, row, KEY)).toEqual({ ticket: { accountId: 3, idemKey: KEY, kind: 'market', amountIn: 'base', market: 'stock', symbol: 'SPCX', side: 'buy', amount: 5, close: { positionIds: ['3411'] } } });
    expect(closeTicket(etoro, pos({ symbol: 'AAPL/USD', marginMode: 'copiat de la x' }), KEY)).toEqual({ reason: 'Poziția e copiată de la alt investitor: se închide din copiere, pe eToro.' });
  });

  it('a broker short (Alpaca) bought back; a Paper Trading profile reduce-only on its own market', () => {
    const alpaca: CloseAccount = { id: 4, exchange: 'alpaca', kind: 'stocks', markets: ['stock'] };
    expect(closeTicket(alpaca, pos({ symbol: 'TSLA/USD', side: 'short', size: 2, contracts: 2 }), KEY)).toEqual({ ticket: { accountId: 4, idemKey: KEY, kind: 'market', amountIn: 'base', market: 'stock', symbol: 'TSLA', side: 'buy', amount: 2 } });
    const paperStocks: CloseAccount = { id: 5, exchange: 'paper', kind: 'stocks', markets: ['stock'] };
    expect(closeTicket(paperStocks, pos({ symbol: 'NVDA/USD', size: 1 }), KEY)).toMatchObject({ ticket: { market: 'stock', symbol: 'NVDA', side: 'sell', reduceOnly: true } });
    const paperCrypto: CloseAccount = { id: 6, exchange: 'paper', kind: 'crypto', markets: ['spot', 'futures'] };
    expect(closeTicket(paperCrypto, pos({ symbol: 'ETH/USDT', size: 0.5 }), KEY)).toMatchObject({ ticket: { market: 'spot', symbol: 'ETH/USDT', reduceOnly: true } });
    expect(closeTicket(paperCrypto, pos(), KEY)).toMatchObject({ ticket: { market: 'futures', symbol: 'BTC/USDT:USDT', reduceOnly: true } });
  });

  it('the rows asked for, in their order, each matched once; a row closed since is null', () => {
    const a = pos({ symbol: 'SPCX/USD', side: 'short', ref: { positionIds: ['1'] } });
    const b = pos({ symbol: 'SPCX/USD', side: 'short', ref: { positionIds: ['2'] } });
    const c = pos({ symbol: 'ETH/USDT:USDT', side: 'long' });
    const asked = [
      { symbol: 'ETH/USDT:USDT', side: 'long' },
      { symbol: 'SPCX/USD', side: 'short', ids: ['2'] },
      { symbol: 'SPCX/USD', side: 'short', ids: ['9'] },
      { symbol: 'ETH/USDT:USDT', side: 'long' },
      { symbol: 'ETH/USDT:USDT', side: 'short' },
    ];
    expect(matchPositions([a, b, c], asked)).toEqual([c, b, null, null, null]);
  });
});
