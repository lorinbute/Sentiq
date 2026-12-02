// FD-CLOSEALL: „Închide tot” on the site: what is sent, the confirmation, what did not close.
import { describe, expect, it } from 'vitest';
import type { PositionRow } from '../../shared/api-types.ts';
import { closeAllConfirm, closeAllPositions, closeAllProblems } from './close-all.ts';

const pos = (symbol: string, side: string, ids?: string[]): PositionRow => ({
  symbol,
  side,
  contracts: 1,
  size: 1,
  entryPrice: 100,
  markPrice: 101,
  unrealizedPnl: 1,
  percentage: 1,
  liquidationPrice: null,
  leverage: 5,
  marginMode: 'isolated',
  notional: 101,
  ...(ids ? { ref: { positionIds: ids } } : {}),
});

describe('„Închide tot” (FD-CLOSEALL)', () => {
  it('names each row: its symbol, its side, eToro’s positions', () => {
    expect(closeAllPositions([pos('BTC/USDT:USDT', 'long'), pos('SPCX/USD', 'short', ['3411'])])).toEqual([
      { symbol: 'BTC/USDT:USDT', side: 'long' },
      { symbol: 'SPCX/USD', side: 'short', ids: ['3411'] },
    ]);
  });

  it('the confirmation: one position, several, more than six', () => {
    expect(closeAllConfirm('eToro', [pos('SPCX/USD', 'short', ['1'])], true)).toBe('Închizi toate pozițiile?\n\nSe închide la prețul pieței poziția SPCX short de pe eToro.');
    expect(closeAllConfirm('KuCoin', [pos('BTC/USDT:USDT', 'long'), pos('ETH/USDT:USDT', 'short')], false)).toBe(
      'Închizi toate pozițiile?\n\nSe închid la prețul pieței cele 2 poziții de pe KuCoin: BTC/USDT long, ETH/USDT short.',
    );
    const eight = Array.from({ length: 8 }, (_, i) => pos(`C${i + 1}/USDT:USDT`, 'long'));
    expect(closeAllConfirm('KuCoin', eight, false)).toMatch(/: C1\/USDT long, C2\/USDT long, C3\/USDT long, C4\/USDT long, C5\/USDT long, C6\/USDT long și încă 2\.$/);
  });

  it('what did not close, a line each; nothing when all closed or were closed already', () => {
    const r = {
      results: [
        { symbol: 'BTC/USDT:USDT', side: 'long', status: 'sent' as const, message: null },
        { symbol: 'ETH/USDT:USDT', side: 'short', status: 'gone' as const, message: 'Poziția nu mai e deschisă.' },
        { symbol: 'SOL/USDT:USDT', side: 'long', status: 'error' as const, message: 'Cantitatea e sub minim.' },
        { symbol: 'XRP/USDT:USDT', side: 'long', status: 'rejected' as const, message: null },
      ],
    };
    expect(closeAllProblems(r, false)).toEqual(['SOL/USDT long: Cantitatea e sub minim.', 'XRP/USDT long: respins']);
    expect(closeAllProblems({ results: [{ symbol: 'SPCX/USD', side: 'short', status: 'sent', message: 'Cererea de închidere a fost primită de eToro.' }] }, true)).toEqual([]);
  });
});
