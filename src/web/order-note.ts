// FD-ONECLICK §2: the short word after an order sent from the form (the form closes): the symbol, the side, the sum
// taken from the budget and the leverage (never the position's value or units), the state. A stop loss / take profit
// not placed makes it red (it stays until closed). Pure.
import type { OrderResult, OrderTicket } from "../shared/trading.ts";
import { fmtMoney, fmtNum } from "./format.ts";

/** The states an order sent from the form leaves it in (the form closes); the others keep it open, with the reason. */
export const SENT_STATES: readonly OrderResult["status"][] = [
  "filled",
  "sent",
  "pending",
  "open",
];

const STATE_RO: Partial<Record<OrderResult["status"], string>> = {
  filled: "executat",
  sent: "trimis",
  pending: "primit, în așteptare",
  open: "în carte",
};

export interface NoteContext {
  /** The symbol as the form shows it (TSLA, BTC/USDT). */
  symbol: string;
  /** The side as the button said it (Long, Short, Cumpără, Vinde, Închide poziția). */
  sideText: string;
  /** The price now (to turn a quantity into a sum); null: not known. */
  last: number | null;
  /** The quote currency (USD, USDT). */
  currency: string;
  /** The asset (TSLA, BTC). */
  base: string;
  /** eToro: a sum in USD is the sum invested (the position is it × the leverage). */
  etoro: boolean;
  /** Futures / a Paper profile: a sum is the position's value (the budget's is it ÷ the leverage). */
  margined: boolean;
}

/** The sum an opening takes from the budget, in the quote currency; null when it cannot be known (no price). */
export function budgetSum(
  t: Pick<OrderTicket, "amount" | "amountIn" | "leverage">,
  c: Pick<NoteContext, "last" | "etoro" | "margined">,
): number | null {
  const lev = c.etoro || c.margined ? Math.max(1, t.leverage ?? 1) : 1;
  if (t.amountIn === "quote") return c.etoro ? t.amount : t.amount / lev;
  return c.last !== null && c.last > 0 ? (t.amount * c.last) / lev : null;
}

export function orderNote(
  t: Pick<
    OrderTicket,
    "amount" | "amountIn" | "leverage" | "close" | "reduceOnly"
  >,
  r: OrderResult,
  c: NoteContext,
): { text: string; bad: boolean } {
  const state = STATE_RO[r.status] ?? r.status;
  const failed = r.followUps.filter((f) => !f.ok);
  let text: string;
  if (t.close || t.reduceOnly) {
    // A close: what the platform said of it (eToro: „Cererea de închidere a fost primită…”), else its state.
    text = `${c.symbol} · ${c.sideText} — ${r.message ?? state}`;
  } else {
    const lev =
      (c.etoro || c.margined) && (t.leverage ?? 1) > 1 ? ` ${t.leverage}×` : "";
    const sum = budgetSum(t, c);
    const size =
      sum !== null
        ? `${fmtMoney(sum, c.currency)} din buget`
        : `${fmtNum(t.amount, 8)} ${c.base}`;
    text = `${c.symbol} · ${c.sideText}${lev} · ${size} — ${state}`;
    if (r.status === "pending" && r.message) text += `. ${r.message}`;
  }
  if (failed.length) {
    const what = failed
      .map(
        (f) =>
          `${f.what === "stop-loss" ? "stop loss-ul" : "take profit-ul"} NU s-a pus${f.message ? ` (${f.message})` : ""}`,
      )
      .join(", ");
    return {
      text: `${text}. Poziția e deschisă, dar ${what}: pune-l din nou.`,
      bad: true,
    };
  }
  return { text, bad: false };
}
