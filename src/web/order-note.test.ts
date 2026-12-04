import { describe, expect, it } from "vitest";
import { budgetSum, orderNote, SENT_STATES } from "./order-note.ts";
import type { OrderResult } from "../shared/trading.ts";

const ok = (
  status: OrderResult["status"],
  extra: Partial<OrderResult> = {},
): OrderResult => ({
  status,
  orderId: "1",
  message: null,
  followUps: [],
  ...extra,
});
const etoro = {
  symbol: "TSLA",
  sideText: "Cumpără",
  last: 400,
  currency: "USD",
  base: "TSLA",
  etoro: true,
  margined: false,
};

describe("FD-ONECLICK: the word after an order", () => {
  it("the sum from the budget and the leverage, never the position", () => {
    // eToro: 1 500 USD invested at 5× (a position of 7 500).
    expect(
      orderNote(
        { amount: 1500, amountIn: "quote", leverage: 5 },
        ok("filled"),
        etoro,
      ).text,
    ).toBe(`TSLA · Cumpără 5× · ${"1.500,00 USD"} din buget — executat`);
    // eToro in units: 2 shares at 400, 2×: 400 from the budget.
    expect(budgetSum({ amount: 2, amountIn: "base", leverage: 2 }, etoro)).toBe(
      400,
    );
    // Futures: the value written ÷ the leverage; spot: the units × the price.
    expect(
      budgetSum(
        { amount: 1000, amountIn: "quote", leverage: 10 },
        { last: 100, etoro: false, margined: true },
      ),
    ).toBe(100);
    expect(
      budgetSum(
        { amount: 0.5, amountIn: "base" },
        { last: 100, etoro: false, margined: false },
      ),
    ).toBe(50);
    // No price: the quantity.
    expect(
      orderNote({ amount: 0.01, amountIn: "base" }, ok("sent"), {
        ...etoro,
        symbol: "BTC/USDT",
        base: "BTC",
        etoro: false,
        last: null,
        currency: "USDT",
        sideText: "Cumpără",
      }).text,
    ).toBe("BTC/USDT · Cumpără · 0,01 BTC — trimis");
  });

  it("a close says the platform's word; a pending one its message; an SL not placed is red", () => {
    expect(
      orderNote(
        { amount: 3, amountIn: "base", close: { positionIds: ["9"] } },
        ok("sent", {
          message: "Cererea de închidere a fost primită de eToro.",
        }),
        { ...etoro, sideText: "Închide poziția" },
      ).text,
    ).toBe(
      "TSLA · Închide poziția — Cererea de închidere a fost primită de eToro.",
    );
    expect(
      orderNote(
        { amount: 100, amountIn: "quote" },
        ok("pending", { message: "Primit de eToro." }),
        etoro,
      ).text,
    ).toMatch(/— primit, în așteptare\. Primit de eToro\.$/);
    const red = orderNote(
      { amount: 100, amountIn: "quote", leverage: 2 },
      ok("filled", {
        followUps: [
          {
            what: "stop-loss",
            ok: false,
            orderId: null,
            message: "preț invalid",
          },
        ],
      }),
      etoro,
    );
    expect(red.bad).toBe(true);
    expect(red.text).toMatch(
      /Poziția e deschisă, dar stop loss-ul NU s-a pus \(preț invalid\): pune-l din nou\.$/,
    );
  });

  it("only a placed order closes the form", () => {
    expect(SENT_STATES).toEqual(["filled", "sent", "pending", "open"]);
  });
});
