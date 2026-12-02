// FD-EXTHOURS: a share's chart header: its live price and the label of its change.

/** The quote's part the header reads (`session`: which price `last` is, from CNBC). */
export interface HeaderQuote {
  last: number | null;
  status: string | null;
  session?: 'pre' | 'regular' | 'post' | 'night';
}

const OUTSIDE = new Set(['pre', 'post', 'night']);

/** The price shown: outside the session the live one (pre-market, after-hours), on every timeframe; in it the last candle's. */
export function stockHeaderPrice(q: HeaderQuote | undefined, lastClose: number | null): number | null {
  return q?.session && OUTSIDE.has(q.session) && q.last !== null ? q.last : lastClose;
}

/** The change's label: the session of the live price, else „azi” in the session and „la închidere” outside it. */
export function stockChangeLabel(q: HeaderQuote | undefined, market: { state: string } | null | undefined): string {
  if (q?.session === 'pre') return 'pre-market';
  if (q?.session === 'post') return 'after-hours';
  if (q?.session === 'night') return 'noaptea';
  const closed = market?.state === 'closed' || market?.state === 'pre' || (!market && q?.status != null && /closed/i.test(q.status));
  return closed ? 'la închidere' : 'azi';
}
