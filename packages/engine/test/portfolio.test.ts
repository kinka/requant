import { describe, expect, it } from "bun:test";

import type { TradeRecord } from "../src/types";
import { applyFill, createPortfolio, markToMarket } from "../src/portfolio";

function trade(overrides: Partial<TradeRecord>): TradeRecord {
  return {
    date: "2026-01-02",
    symbol: "ETF_A",
    side: "buy",
    qty: 100,
    price: 10,
    gross: 1000,
    commission: 5,
    stampDuty: 0,
    slippage: 0.5,
    totalCost: 5,
    cashDelta: -1005,
    ...overrides,
  };
}

describe("portfolio state machine", () => {
  it("creates an all-cash portfolio", () => {
    expect(createPortfolio("2026-01-02", 10_000)).toEqual({
      date: "2026-01-02",
      cash: 10_000,
      equity: 10_000,
      positions: {},
    });
  });

  it("applies buy and sell fills and recomputes equity weights", () => {
    const initial = createPortfolio("2026-01-02", 10_000);
    const afterBuy = applyFill(initial, trade({}));

    expect(afterBuy.cash).toBe(8_995);
    expect(afterBuy.equity).toBe(9_995);
    expect(afterBuy.positions.ETF_A).toEqual({
      symbol: "ETF_A",
      qty: 100,
      avgCost: 10,
      marketValue: 1000,
      weight: 1000 / 9995,
    });

    const afterSell = applyFill(
      afterBuy,
      trade({
        side: "sell",
        qty: 40,
        price: 12,
        gross: 480,
        commission: 5,
        stampDuty: 0.24,
        totalCost: 5.24,
        cashDelta: 474.76,
      }),
    );

    expect(afterSell.cash).toBe(9469.76);
    expect(afterSell.equity).toBe(10189.76);
    expect(afterSell.positions.ETF_A?.qty).toBe(60);
    expect(afterSell.positions.ETF_A?.avgCost).toBe(10);
    expect(afterSell.positions.ETF_A?.marketValue).toBe(720);
  });

  it("marks positions to market using supplied prices", () => {
    const state = applyFill(createPortfolio("2026-01-02", 10_000), trade({}));
    const marked = markToMarket(state, "2026-01-05", { ETF_A: 11 });

    expect(marked.date).toBe("2026-01-05");
    expect(marked.cash).toBe(8_995);
    expect(marked.equity).toBe(10_095);
    expect(marked.positions.ETF_A?.marketValue).toBe(1_100);
    expect(marked.positions.ETF_A?.weight).toBeCloseTo(1100 / 10095);
  });
});
