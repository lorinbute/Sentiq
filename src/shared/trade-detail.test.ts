// FD-TRADEDETAIL: a trade's result taken apart (the iOS design's example: SOL/USDT long 5×, 5.5 SOL 182.42 → 189.20).
import { describe, expect, it } from 'vitest';
import { grossOf, tradeBreakdown, type DetailRow } from './trade-detail.ts';

const sol: DetailRow = { symbol: 'SOL/USDT', qty: 5.5, entry: 182.42, exit: 189.2, pnl: 35.88, fee: 1.23, funding: -0.18, margin: 200.66, currency: 'USDT' };

describe('the result taken apart (FD-TRADEDETAIL)', () => {
  it('gross = net + fee − funding; the percents of the sum from the budget add up', () => {
    const b = tradeBreakdown(sol);
    expect(b.gross).toBeCloseTo(37.29, 9);
    expect(b.pct.gross! - b.pct.fee! + b.pct.funding!).toBeCloseTo(b.pct.net!, 9);
    expect(b.pct.net).toBeCloseTo(17.88, 2);
    expect(b.pct.fee).toBeCloseTo(0.61, 2);
    // The fee over the value traded at the opening and the closing: 1.23 / (5.5 × (182.42 + 189.2)) ≈ 0.06 %.
    expect(b.feeRate).toBeCloseTo(0.0602, 4);
  });

  it('no fee from the platform: no gross and no rate; the net stays the platform’s', () => {
    const b = tradeBreakdown({ ...sol, fee: null, funding: null });
    expect(b).toMatchObject({ net: 35.88, gross: null, fee: null, feeRate: null, pct: { gross: null, fee: null } });
    expect(b.pct.net).toBeCloseTo(17.88, 2);
  });

  it('no sum from the budget: amounts only; an inverse contract: no rate (its value is in another currency)', () => {
    expect(tradeBreakdown({ ...sol, margin: null }).pct).toEqual({ net: null, gross: null, fee: null, funding: null });
    expect(tradeBreakdown({ ...sol, symbol: 'BTC/USD', currency: 'BTC', qty: 1, entry: 100_000, exit: 101_000, fee: 0.00001 }).feeRate).toBeNull();
    // A share (no pair): its value is in its currency.
    expect(tradeBreakdown({ ...sol, symbol: 'NVDA', currency: 'USD' }).feeRate).toBeCloseTo(0.0602, 4);
  });

  it('a known fee without funding counts none; an unknown result has no gross', () => {
    expect(grossOf({ pnl: 4.8, fee: 0.2, funding: null })).toBeCloseTo(5, 9);
    expect(grossOf({ pnl: null, fee: 0.2, funding: null })).toBeNull();
  });
});
