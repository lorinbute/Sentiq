// FD-YAHOOLIVE: a share chart's last candles, read every second (/api/market/live), over the candles read every 5 s.
// Shared by the site and the iOS app's chart engine.
import type { CandlesResult } from '../../shared/api-types.ts';

/** How often a share chart asks for its last candles (TradingView's pace: the price stream gives about one a second). */
export const LIVE_EVERY_MS = 1_000;

/**
 * The chart's candles with the last ones read every second in their place: the full read's candles before the tail's
 * first, then the tail's; the candle closed last and the read's time the tail's. The full read alone when the tail is
 * of another chart (symbol, timeframe), empty, or older than the full read (that one already has it).
 */
export function withLiveTail(full: CandlesResult | undefined, tail: CandlesResult | undefined): CandlesResult | undefined {
  if (!full || !tail || tail.candles.length === 0 || tail.symbol !== full.symbol || tail.tf !== full.tf || tail.fetchedAt < full.fetchedAt) return full;
  const first = (tail.candles[0] as { t: number }).t;
  const head = full.candles.filter((c) => c.t < first);
  const closedInTail = Math.min(tail.lastClosedIndex, tail.candles.length - 1);
  return {
    ...full,
    candles: [...head, ...tail.candles],
    lastClosedIndex: closedInTail >= 0 ? head.length + closedInTail : head.length - 1,
    fetchedAt: tail.fetchedAt,
    exchange: tail.exchange,
    ...(tail.notice ? { notice: tail.notice } : {}),
  };
}
