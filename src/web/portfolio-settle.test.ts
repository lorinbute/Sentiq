// FIX-SLTPDUP, FD-TRADESALL: an account's portfolio, and „Toate”, read every few seconds while an action settles.
import { describe, expect, it } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { allInterval, portfolioInterval, SETTLE_MS, SETTLE_POLL_MS, settlePortfolio } from './portfolio-settle.ts';

describe('reading again after a trading action', () => {
  it('the account and „Toate” every few seconds while it settles, then as usual; both read at once', () => {
    const asked: unknown[] = [];
    const qc = { invalidateQueries: (q: { queryKey: unknown }) => (asked.push(q.queryKey), Promise.resolve()) } as unknown as QueryClient;
    const t = 1_000_000_000;
    expect(allInterval(30_000, t)).toBe(30_000);
    settlePortfolio(qc, 7, t);
    expect(asked).toEqual([['portfolio', 7], ['portfolio-all']]);
    expect([portfolioInterval(7, 30_000, t + 1000), portfolioInterval(8, 30_000, t + 1000), allInterval(30_000, t + 1000)]).toEqual([SETTLE_POLL_MS, 30_000, SETTLE_POLL_MS]);
    expect([portfolioInterval(7, 30_000, t + SETTLE_MS + 1), allInterval(30_000, t + SETTLE_MS + 1)]).toEqual([30_000, 30_000]);
  });
});
