import { describe, expect, it } from "bun:test";

import type { TradeRecord } from "../src/types";
import { computeMetrics } from "../src/metrics";

function trade(overrides: Partial<TradeRecord>): TradeRecord {
  return {
    date: "2026-01-02",
    symbol: "ETF_A",
    side: "buy",
    qty: 100,
    price: 10,
    gross: 1000,
    commission: 0,
    stampDuty: 0,
    slippage: 0,
    totalCost: 0,
    cashDelta: -1000,
    ...overrides,
  };
}

describe("performance metrics", () => {
  it("computes returns, drawdown, volatility and sharpe from an equity curve", () => {
    const metrics = computeMetrics([
      { date: "2026-01-02", equity: 100, drawdown: 0 },
      { date: "2026-01-05", equity: 110, drawdown: 0 },
      { date: "2026-01-06", equity: 123, drawdown: 0 },
    ]);

    expect(metrics.totalReturn).toBeCloseTo(0.23);
    expect(metrics.annualReturn).toBeCloseTo((1.23) ** (252 / 2) - 1);
    expect(metrics.maxDrawdown).toBe(0);
    expect(metrics.volatility).toBeGreaterThan(0);
    expect(metrics.sharpe).toBeGreaterThan(0);
  });

  it("uses equity over peak minus one as max drawdown", () => {
    const metrics = computeMetrics([
      { date: "2026-01-02", equity: 100, drawdown: 0 },
      { date: "2026-01-05", equity: 120, drawdown: 0 },
      { date: "2026-01-06", equity: 90, drawdown: 0 },
      { date: "2026-01-07", equity: 108, drawdown: 0 },
    ]);

    expect(metrics.totalReturn).toBeCloseTo(0.08);
    expect(metrics.maxDrawdown).toBeCloseTo(-0.25);
  });

  it("computes trade win rate, profit factor and max consecutive losses", () => {
    const trades = [
      trade({ side: "buy", price: 10, gross: 1000, totalCost: 5, cashDelta: -1005 }),
      trade({ side: "sell", price: 12, gross: 1200, totalCost: 5, cashDelta: 1195 }),
      trade({ side: "buy", price: 10, gross: 1000, totalCost: 5, cashDelta: -1005 }),
      trade({ side: "sell", price: 9, gross: 900, totalCost: 5, cashDelta: 895 }),
    ];

    const metrics = computeMetrics(
      [
        { date: "2026-01-02", equity: 1000, drawdown: 0 },
        { date: "2026-01-05", equity: 1080, drawdown: 0 },
      ],
      trades,
    );

    expect(metrics.numTrades).toBe(4);
    expect(metrics.winRate).toBe(0.5);
    expect(metrics.profitFactor).toBeCloseTo(190 / 110);
    expect(metrics.maxConsecutiveLosses).toBe(1);
  });

  it("returns zero metrics for an empty curve", () => {
    expect(computeMetrics([])).toEqual({
      totalReturn: 0,
      annualReturn: 0,
      maxDrawdown: 0,
      volatility: 0,
      sharpe: 0,
      winRate: 0,
      profitFactor: 0,
      numTrades: 0,
      maxConsecutiveLosses: 0,
    });
  });
});
