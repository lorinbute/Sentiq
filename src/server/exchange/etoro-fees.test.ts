import { describe, expect, it } from "vitest";
import {
  etoroQuoteCosts,
  etoroRuleCosts,
  etoroTradeFees,
  openCostValue,
  parseOpenCost,
  readOpenCost,
} from "./etoro-fees.ts";

describe("FD-ETOROFEES", () => {
  it("reads an opening order's fees and taxes over its executions; nothing to read: null", () => {
    const body = {
      asset: { settlementType: "cfd" },
      positionExecutions: [
        { openingData: { fees: 1.2, taxes: 0.05, units: 3 } },
        { openingData: { fees: 0.4, units: 1 } },
      ],
    };
    expect(parseOpenCost(body)).toEqual({
      fee: 1.6,
      taxes: 0.05,
      settlement: "CFD",
      units: 4,
    });
    expect(parseOpenCost({ positionExecutions: [] })).toBeNull();
    expect(parseOpenCost("nope")).toBeNull();
  });

  it("a position eToro split: its repeated fill counted once; each piece pays its share of the opening and a whole closing fee (the user's NVDA, cash 25 and 30 Nov)", () => {
    // The user's order 1654711775 (read 4 Dec 2026): one fill of 4.277993 units, fee 1, listed once per piece.
    const fill = {
      openTime: "2026-11-25T14:56:16.437Z",
      orderId: 1654711775,
      executionTime: "2026-11-25T14:56:16.577Z",
      units: 4.277993,
      avgPrice: 144.14,
      priceId: 166126155131,
      fees: 1,
      taxes: 0,
    };
    const order = {
      totalCosts: 2,
      asset: { settlementType: "REAL" },
      positionExecutions: [
        { positionId: 3648078151, remainingUnits: 2.14, openingData: fill },
        { positionId: 3647714597, remainingUnits: 2.137993, openingData: fill },
      ],
    };
    const cost = parseOpenCost(order);
    expect(cost).toEqual({ fee: 1, settlement: "REAL", units: 4.277993 });
    const piece = (units: number, closeRate: number) =>
      etoroTradeFees(
        {
          units,
          openRate: 144.14,
          closeRate,
          leverage: 1,
          isBuy: true,
          crypto: false,
        },
        cost,
      );
    // 0,50 + 1 and 0,50 + 1: 3 USD for the order, as the cash fell (one opening fee, one fee on each closing).
    expect(piece(2.14, 145.44)).toEqual({ open: 0.5, close: 1 });
    expect(piece(2.137993, 147.05)).toEqual({ open: 0.5, close: 1 });
    // Two fills that differ are both counted.
    expect(
      parseOpenCost({
        positionExecutions: [
          { openingData: { ...fill, fees: 0.6 } },
          { openingData: { ...fill, executionTime: "x", fees: 0.4 } },
        ],
      }),
    ).toMatchObject({ fee: 1, units: 8.555986 });
  });

  it("a share CFD whose order took 0.15% (to a cent): the closing by the rule, rounded once; another rate: carried over", () => {
    const basis = {
      units: 4,
      openRate: 312.5,
      closeRate: 313.3,
      leverage: 5,
      isBuy: true,
      crypto: false,
    };
    // 0.15% × 4 × 312.5 = 1.875: eToro's 1.88 (or 1.87) is the rule; the closing 0.15% × 4 × 313.3 = 1.8798 → 1.88.
    for (const fee of [1.87, 1.88, 1.89])
      expect(
        etoroTradeFees(basis, { fee, settlement: "CFD", units: 4 })?.close,
      ).toBe(1.88);
    // Two cents off: another rate, carried over (1.91 × 313.3 ÷ 312.5 = 1.9149 → 1.91).
    expect(
      etoroTradeFees(basis, { fee: 1.91, settlement: "CFD", units: 4 })?.close,
    ).toBe(1.91);
  });

  it("taxes (stamp duty) at the open only, split like the fee", () => {
    const basis = {
      units: 1,
      openRate: 100,
      closeRate: 120,
      leverage: 1,
      isBuy: true,
      crypto: false,
    };
    expect(
      etoroTradeFees(basis, { fee: 1, taxes: 4, settlement: "REAL", units: 2 }),
    ).toEqual({ open: 2.5, close: 1 });
    expect(
      etoroTradeFees(
        { ...basis, leverage: 2 },
        { fee: 1, taxes: 1, settlement: "CFD", units: 1 },
      ),
    ).toEqual({ open: 2, close: 1.2 });
  });

  it("a kept cost: read back in its form; a row of the first form (no version) or unreadable: asked again", () => {
    const cost = { fee: 1, taxes: 0.2, settlement: "REAL", units: 4.277993 };
    expect(readOpenCost(openCostValue(cost))).toEqual(cost);
    expect(
      readOpenCost(openCostValue({ fee: null, settlement: null, units: null })),
    ).toEqual({ fee: null, settlement: null, units: null });
    expect(
      readOpenCost(
        JSON.stringify({ fee: 2, settlement: "REAL", units: 8.555986 }),
      ),
    ).toBeNull();
    expect(readOpenCost("{")).toBeNull();
  });

  it("a real share's partial close: part of the opening fee, the closing's whole; a coin with its order: by its rate", () => {
    const basis = {
      units: 1,
      openRate: 100,
      closeRate: 120,
      leverage: 1,
      isBuy: true,
      crypto: false,
    };
    expect(
      etoroTradeFees(basis, { fee: 1, settlement: "REAL", units: 2 }),
    ).toEqual({ open: 0.5, close: 1 });
    // A coin (real) at 1% read from its order: the closing's on the closing value.
    expect(
      etoroTradeFees(
        { ...basis, crypto: true },
        { fee: 1, settlement: "REAL", units: 1 },
      ),
    ).toEqual({ open: 1, close: 1.2 });
    // An order eToro could not give: the rule.
    expect(
      etoroTradeFees(
        { ...basis, leverage: 2 },
        { fee: null, settlement: null, units: null },
      ),
    ).toEqual({ open: 0.15, close: 0.18 });
    // A CFD without its units or rates: not known.
    expect(
      etoroTradeFees({ ...basis, leverage: 2, units: null }, null),
    ).toBeNull();
  });

  it("costs: a share's fee is the rule's, not the quote's (eToro's answers on the user's real account, 5 Dec 2026)", () => {
    const quote = (fee: number, spread: number, overnight: number) => ({
      costs: [
        { costType: "transactionFee", currency: "USD", value: fee },
        { costType: "markup", currency: "USD", value: 0 },
        { costType: "marketSpread", currency: "USD", value: spread },
        { costType: "overnightFee", currency: "USD", value: overnight },
      ],
    });
    // TSLA 1 500 USD at 5×: eToro quotes 11.17 (0.15% of the sum less the fee); it charges 0.15% of 7 500.
    const cfd = {
      exposure: 7500,
      budget: 1500,
      entry: 409.86,
      side: "buy" as const,
      leverage: 5,
    };
    expect(etoroQuoteCosts(quote(11.17, 3.44, 2.23), cfd)).toMatchObject({
      open: 11.25,
      close: 11.25,
      inPrice: 3.44,
      overnight: 2.23,
      quoted: true,
    });
    // NVDA 616.63 USD real: eToro quotes 0.92; the order of that sum paid 1.00 (and 1.00 on 310.78).
    const real = {
      exposure: 616.63,
      budget: 616.63,
      entry: 144.14,
      side: "buy" as const,
      leverage: 1,
    };
    expect(etoroQuoteCosts(quote(0.92, 0.04, 0), real)).toMatchObject({
      open: 1,
      close: 1,
      inPrice: 0.04,
    });
    // A coin: the quote's fee (no rule verified).
    expect(etoroQuoteCosts(quote(0.92, 0.04, 0), real, true)).toMatchObject({
      open: 0.92,
      close: 0.92,
    });
  });

  it("costs: eToro's only in USD; the rule none for a coin or without a value", () => {
    const x = {
      exposure: 1000,
      budget: 500,
      entry: 50,
      side: "buy" as const,
      leverage: 2,
    };
    expect(
      etoroQuoteCosts(
        {
          costs: [{ costType: "transactionFee", value: 1.5, currency: "EUR" }],
        },
        x,
      ),
    ).toBeNull();
    expect(etoroQuoteCosts({ costs: [] }, x)).toBeNull();
    expect(
      etoroQuoteCosts(
        { costs: [{ costType: "transactionFee", value: 1.5 }] },
        x,
      ),
    ).toMatchObject({
      open: 1.5,
      close: 1.5,
      inPrice: null,
      quoted: true,
      breakEven: 50.15,
    });
    // Stamp duty (a UK share) is paid on the purchase only: in the opening's fee, not the closing's.
    expect(
      etoroQuoteCosts(
        {
          costs: [
            { costType: "transactionFee", value: 1 },
            { costType: "sdrt", value: 5 },
          ],
        },
        x,
      ),
    ).toMatchObject({ open: 6.5, close: 1.5 });
    expect(etoroRuleCosts(x, true)).toBeNull();
    expect(etoroRuleCosts({ ...x, exposure: 0 }, false)).toBeNull();
    expect(etoroRuleCosts({ ...x, side: "sell" }, false)).toMatchObject({
      open: 1.5,
      close: 1.5,
      breakEven: 49.85,
      breakEvenPct: -0.3,
    });
  });
});
