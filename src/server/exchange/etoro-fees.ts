// FD-ETOROFEES (4 Dec 2026, the user: „vreau să investighezi de ce eToro nu îți dă datele despre comision… există o
// discrepanță”, then „implementează 1 și 2”): eToro's trading fees, which its trade history leaves out. Found on the
// user's real account (read from Azure, with consent) and reconciled to the cent with the end-of-day cash:
// - a CFD on a share (leverage over 1×, or short): 0.15% of the position's value at the open and again at the close;
// - a real share (1×, long): 1 USD at the open and 1 USD at the close;
// - the history's `netProfit` is the price's result alone, its `fees` the overnight fees only;
// - the opening fee is in the opening order (`orders:lookup`), the closing one in no endpoint (only in the cash).
// Pure.

/** A CFD's fee, per side, of the position's value. */
export const ETORO_CFD_RATE = 0.0015;
/** A real share's fee, per side. */
export const ETORO_REAL_FEE = 1;

/** What the order that opened a position says of its costs (`orders:lookup`); `fee` null: the order cannot be read. */
export interface EtoroOpenCost {
  /** The opening's fee (eToro's `fees`). */
  fee: number | null;
  /** Its taxes (a UK share's stamp duty: of the value, paid on the purchase only); absent: none. */
  taxes?: number;
  settlement: string | null;
  /** The units the order opened (eToro's own). */
  units: number | null;
}

/** A closed position as the fees need it (eToro's units and rates, not a coin's). */
export interface EtoroFeeBasis {
  units: number | null;
  openRate: number | null;
  closeRate: number | null;
  leverage: number;
  isBuy: boolean;
  crypto: boolean;
}

const cents = (v: number) => Math.round(v * 100) / 100;
const num = (v: unknown): number | null => {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && v.trim() !== ""
        ? Number(v)
        : NaN;
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/**
 * The kept cost's form (`market_cache`): 2 since a split position's repeated fill is counted once and taxes are apart
 * (5 Dec 2026); a row of another form (the first counted a split position's fee twice) is read from eToro again.
 */
export const OPEN_COST_VERSION = 2;

/** A kept cost as stored. */
export function openCostValue(cost: EtoroOpenCost): string {
  return JSON.stringify({ v: OPEN_COST_VERSION, ...cost });
}

/** A kept cost read back; null: of another form or unreadable (asked of eToro again). */
export function readOpenCost(value: string): EtoroOpenCost | null {
  let v: Record<string, unknown>;
  try {
    v = obj(JSON.parse(value));
  } catch {
    return null;
  }
  if (v.v !== OPEN_COST_VERSION) return null;
  return {
    fee: typeof v.fee === "number" ? v.fee : null,
    ...(typeof v.taxes === "number" && v.taxes !== 0 ? { taxes: v.taxes } : {}),
    settlement: typeof v.settlement === "string" ? v.settlement : null,
    units: typeof v.units === "number" ? v.units : null,
  };
}

/**
 * The opening order's fee and taxes (every fill), its settlement and units; null: nothing to read. A position eToro
 * split by a partial close is listed once per piece, each repeating the order's same fill (its units and fees: read on
 * the user's NVDA order 1654711775, two pieces, each with the whole 4.277993 units and fee 1): a fill is counted once.
 */
export function parseOpenCost(body: unknown): EtoroOpenCost | null {
  const r = obj(body);
  const execs = Array.isArray(r.positionExecutions) ? r.positionExecutions : [];
  let fee: number | null = null;
  let taxes = 0;
  let units: number | null = null;
  const fills = new Set<string>();
  for (const e of execs) {
    const o = obj(obj(e).openingData);
    const key = JSON.stringify(o);
    if (fills.has(key)) continue;
    fills.add(key);
    const f = num(o.fees);
    const t = num(o.taxes);
    if (f !== null || t !== null) fee = (fee ?? 0) + (f ?? 0);
    if (t !== null) taxes += t;
    const u = num(o.units);
    if (u !== null) units = (units ?? 0) + u;
  }
  if (fee === null) return null;
  const st = obj(r.asset).settlementType;
  return {
    fee: cents(fee),
    ...(taxes ? { taxes: cents(taxes) } : {}),
    settlement: typeof st === "string" && st ? st.toUpperCase() : null,
    units,
  };
}

/**
 * The opening's and the closing's fee of a closed position (null: not known, a coin without its order). The order's
 * fee and taxes are split by the units closed (a partial close). A CFD's or a coin's closing fee is the opening's
 * rate on the closing value; a real share's is the fixed fee again, on each closing: the user's NVDA order (4.277993
 * units, fee 1, closed in two pieces on 25 and 30 Nov 2026) cost 1 at the open and 1 at each close, as the cash
 * shows. Taxes (stamp duty) are paid on the purchase only. Without the order, the rule.
 */
export function etoroTradeFees(
  b: EtoroFeeBasis,
  cost: EtoroOpenCost | null,
): { open: number; close: number } | null {
  if (cost && cost.fee !== null) {
    const share =
      cost.units && b.units && cost.units > 0
        ? Math.min(1, b.units / cost.units)
        : 1;
    const fee = cost.fee * share;
    const open = fee + (cost.taxes ?? 0) * share;
    if (cost.settlement === "REAL" && !b.crypto)
      return { open: cents(open), close: cents(cost.fee) };
    // A share CFD whose order took the rule's 0.15%: the closing by the rule on the closing value, rounded once as
    // eToro does (the opening fee is already rounded to the cent; its rate carried over was 0.04 off eToro's „Total
    // taxe” over the user's 84 trades, 20 Nov – 4 Dec 2026, the rule exact). Another rate (a coin): carried over.
    const byRule =
      !b.crypto &&
      b.units !== null &&
      b.openRate !== null &&
      b.closeRate !== null &&
      Math.abs(
        Math.round(fee * 100) -
          Math.round(ETORO_CFD_RATE * b.units * b.openRate * 100),
      ) <= 1;
    const close = byRule
      ? ETORO_CFD_RATE * (b.units as number) * (b.closeRate as number)
      : b.openRate && b.closeRate && b.openRate > 0
        ? (fee * b.closeRate) / b.openRate
        : fee;
    return { open: cents(open), close: cents(close) };
  }
  if (b.crypto) return null;
  if (b.leverage > 1 || !b.isBuy) {
    if (b.units === null || b.openRate === null || b.closeRate === null)
      return null;
    return {
      open: cents(ETORO_CFD_RATE * b.units * b.openRate),
      close: cents(ETORO_CFD_RATE * b.units * b.closeRate),
    };
  }
  return { open: ETORO_REAL_FEE, close: ETORO_REAL_FEE };
}

/** FD-ETOROFEES §2: what an eToro opening costs, in USD. */
export interface CostInputs {
  /** The position's value (the sum invested × the leverage). */
  exposure: number;
  /** The sum taken from the budget. */
  budget: number;
  /** The price it opens at (the trigger, the limit or the price now). */
  entry: number;
  side: "buy" | "sell";
  leverage: number;
}

export interface OrderCostsCalc {
  open: number;
  close: number;
  inPrice: number | null;
  overnight: number | null;
  weekend: number | null;
  entry: number;
  breakEven: number;
  breakEvenPct: number;
  budget: number;
  quoted: boolean;
}

function withBreakEven(
  c: Omit<OrderCostsCalc, "breakEven" | "breakEvenPct" | "entry" | "budget">,
  x: CostInputs,
): OrderCostsCalc {
  const total = c.open + c.close + (c.inPrice ?? 0);
  const move = x.entry * (total / x.exposure);
  const up = x.side === "buy";
  return {
    ...c,
    entry: x.entry,
    budget: cents(x.budget),
    breakEven: up ? x.entry + move : x.entry - move,
    breakEvenPct: ((up ? 1 : -1) * total * 100) / x.exposure,
  };
}

/** The rule's fee per side for a share (null: a coin, no rule verified): a CFD 0.15% of the value, a real share 1 USD. */
function shareFee(x: CostInputs, crypto: boolean): number | null {
  if (crypto) return null;
  return x.leverage > 1 || x.side === "sell"
    ? cents(ETORO_CFD_RATE * x.exposure)
    : ETORO_REAL_FEE;
}

/** The rule's costs (no spread known); null for a coin (no rule verified) or without a value. */
export function etoroRuleCosts(
  x: CostInputs,
  crypto: boolean,
): OrderCostsCalc | null {
  const fee = shareFee(x, crypto);
  if (fee === null || !(x.exposure > 0) || !(x.entry > 0)) return null;
  return withBreakEven(
    {
      open: fee,
      close: fee,
      inPrice: null,
      overnight: null,
      weekend: null,
      quoted: false,
    },
    x,
  );
}

/**
 * eToro's own costs of the order (`POST /api/v2/trading/info/costs`: `costs[]` of `{ costType, value, currency }`):
 * what is paid in the price (spread and markup), stamp duty (on a purchase only), the overnight and weekend fees. A
 * share's transaction fee is the rule's: the quote's is the rate on the sum less the fee (11.17 for 1 500 USD at 5×,
 * 0.92 for a real share of 616.63; read on the user's real account, 5 Dec 2026), while eToro charges the rate on the
 * whole value on top of the sum (1.87 on 250 at 5×, frozen 251.87) and 1 USD on a real share (on 310.78 and on 616.63),
 * as the cash shows to the cent. A coin's is the quote's (no rule verified). The closing's fee is the opening's at
 * today's price. Null when not in USD or without a fee.
 */
export function etoroQuoteCosts(
  body: unknown,
  x: CostInputs,
  crypto = false,
): OrderCostsCalc | null {
  if (!(x.exposure > 0) || !(x.entry > 0)) return null;
  const list = Array.isArray(obj(body).costs)
    ? (obj(body).costs as unknown[])
    : [];
  const by = new Map<string, number>();
  for (const c of list) {
    const o = obj(c);
    const type = typeof o.costType === "string" ? o.costType : "";
    const value = num(o.value);
    const cur =
      typeof o.currency === "string" ? o.currency.toUpperCase() : "USD";
    if (!type || value === null) continue;
    if (cur !== "USD") return null;
    by.set(type, (by.get(type) ?? 0) + value);
  }
  if (!by.has("transactionFee") && !by.has("marketSpread")) return null;
  const closeFee = shareFee(x, crypto) ?? cents(by.get("transactionFee") ?? 0);
  const fee = cents(closeFee + (by.get("sdrt") ?? 0));
  const inPrice =
    by.has("marketSpread") || by.has("markup")
      ? cents((by.get("marketSpread") ?? 0) + (by.get("markup") ?? 0))
      : null;
  const opt = (k: string) => (by.has(k) ? cents(by.get(k) as number) : null);
  return withBreakEven(
    {
      open: fee,
      close: closeFee,
      inPrice,
      overnight: opt("overnightFee"),
      weekend: opt("overWeekendFee"),
      quoted: true,
    },
    x,
  );
}
