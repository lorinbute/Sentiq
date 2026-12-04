import { describe, expect, it } from "vitest";
import { coinAccountsFirst } from "./OrderTicket.tsx";

describe("FIX-ETOROFIRST", () => {
  const accounts = [
    { id: 1, exchange: "kucoin" },
    { id: 2, exchange: "binance" },
    { id: 3, exchange: "etoro" },
    { id: 4, exchange: "paper" },
  ];
  it("on a coin's chart, eToro first, the others in their order", () => {
    expect(
      coinAccountsFirst(accounts, { kind: "crypto", symbol: "BTC/USDT" }).map(
        (a) => a.id,
      ),
    ).toEqual([3, 1, 2, 4]);
  });
  it("elsewhere (a share, a close, a pair without a quote) the order as it was", () => {
    expect(
      coinAccountsFirst(accounts, { kind: "stocks", symbol: "TSLA" }).map(
        (a) => a.id,
      ),
    ).toEqual([1, 2, 3, 4]);
    expect(
      coinAccountsFirst(accounts, {
        kind: "crypto",
        symbol: "BTC/USDT",
        close: { positionIds: ["1"] },
      }).map((a) => a.id),
    ).toEqual([1, 2, 3, 4]);
    expect(
      coinAccountsFirst(accounts, { kind: "crypto", symbol: "BTC" }).map(
        (a) => a.id,
      ),
    ).toEqual([1, 2, 3, 4]);
  });
});
