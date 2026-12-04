// FD-ETOROCRYPTO, TD-ETOROCRYPTO §1: a chart's coin and its instrument at eToro.
import { describe, expect, it } from 'vitest';
import { chartCoin, coinOfEtoro, etoroCandidates, XM_SCALE } from './etoro-coins.ts';

describe('a coin at eToro', () => {
  it('the chart’s coin: a USD-like quote (USDT, USDC, USD), a futures pair too; another quote or no pair: none', () => {
    expect(chartCoin('BTC/USDT')).toBe('BTC');
    expect(chartCoin('btc/usdc')).toBe('BTC');
    expect(chartCoin('SOL/USD')).toBe('SOL');
    expect(chartCoin('ETH/USDT:USDT')).toBe('ETH');
    expect(chartCoin('2Z/USDT')).toBe('2Z');
    expect(chartCoin('ETH/BTC')).toBeNull();
    expect(chartCoin('BTC/EUR')).toBeNull();
    expect(chartCoin('BTC')).toBeNull();
    expect(chartCoin('/USDT')).toBeNull();
  });

  it('eToro’s names: an alias first (IOTA: MIOTA, LUNA: LUNA2), else the coin; then „in millions”', () => {
    expect(etoroCandidates('btc')).toEqual(['BTC', 'BTCXM']);
    expect(etoroCandidates('IOTA')).toEqual(['MIOTA', 'IOTAXM']);
    expect(etoroCandidates('LUNA')).toEqual(['LUNA2', 'LUNAXM']);
    expect(etoroCandidates('SHIB')).toEqual(['SHIB', 'SHIBXM']);
  });

  it('back from eToro: „in millions” is the coin with 1 000 000 a unit; an alias its chart name; else as it is', () => {
    expect(coinOfEtoro('SHIBxM')).toEqual({ coin: 'SHIB', scale: XM_SCALE });
    expect(coinOfEtoro('PEPEXM')).toEqual({ coin: 'PEPE', scale: XM_SCALE });
    expect(coinOfEtoro('MIOTA')).toEqual({ coin: 'IOTA', scale: 1 });
    expect(coinOfEtoro('LUNA2')).toEqual({ coin: 'LUNA', scale: 1 });
    expect(coinOfEtoro('LUNC')).toEqual({ coin: 'LUNC', scale: 1 });
    expect(coinOfEtoro('BTC')).toEqual({ coin: 'BTC', scale: 1 });
    expect(coinOfEtoro('2z')).toEqual({ coin: '2Z', scale: 1 });
  });
});
