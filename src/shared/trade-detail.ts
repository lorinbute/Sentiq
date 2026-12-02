// FD-TRADEDETAIL (1 dec. 2026, the user: „vreau să văd câștigul net, după ce mi se ia comisionul, și vreau să știu și ce
// valoare are comisionul”, „procent și valoare absolută”): a trade's result taken apart: the gross (the price's move),
// the fees, the funding and the net; each also as a percent of the sum the trade took from the budget (its margin, as
// the history's PnL %), so that gross − fee + funding = net in percents too. Pure.

/** What the breakdown reads of a history row. */
export interface DetailRow {
  symbol: string;
  qty: number | null;
  entry: number | null;
  exit: number | null;
  /** Net, after fees and funding. */
  pnl: number | null;
  /** The fees paid (a rebate negative); null: the platform does not say. */
  fee: number | null;
  /** Funding received (+) or paid (−); null: none or not said. */
  funding: number | null;
  /** The sum taken from the budget (without leverage). */
  margin: number | null;
  currency: string;
}

/** The result before fees and funding (net + fee − funding); null when the fees are not known. */
export function grossOf(r: Pick<DetailRow, 'pnl' | 'fee' | 'funding'>): number | null {
  if (r.pnl === null || r.fee === null) return null;
  return r.pnl + r.fee - (r.funding ?? 0);
}

export interface TradeBreakdown {
  net: number | null;
  gross: number | null;
  fee: number | null;
  funding: number | null;
  /** The sum the percents are of (the margin); null: no percents. */
  base: number | null;
  /** Each as a percent of `base`, with its own sign (the fee positive when paid). */
  pct: { net: number | null; gross: number | null; fee: number | null; funding: number | null };
  /** The fee as a percent of the value traded (the opening's and the closing's), the platform's rate; null when not known. */
  feeRate: number | null;
}

/** A pair whose value is not in its settlement coin (BTC/USD settled in BTC): its traded value is in another currency. */
const inverse = (symbol: string, currency: string): boolean => symbol.includes('/') && (symbol.split(':')[0]?.split('/')[1] ?? '') !== currency;

export function tradeBreakdown(r: DetailRow): TradeBreakdown {
  const gross = grossOf(r);
  const base = r.margin !== null && r.margin > 0 ? r.margin : null;
  const of = (v: number | null) => (v === null || base === null ? null : (v / base) * 100);
  const traded = r.qty !== null && r.entry !== null && r.exit !== null && !inverse(r.symbol, r.currency) ? Math.abs(r.qty) * (r.entry + r.exit) : null;
  return {
    net: r.pnl,
    gross,
    fee: r.fee,
    funding: r.funding,
    base,
    pct: { net: of(r.pnl), gross: of(gross), fee: of(r.fee), funding: of(r.funding) },
    feeRate: r.fee !== null && traded !== null && traded > 0 ? (r.fee / traded) * 100 : null,
  };
}
