import { describe, expect, it } from "bun:test";

import type { DataSet, Instrument, StrategyFn } from "../src/types";
import { runBacktest } from "../src/engine";

function dataset(): DataSet {
  const instrument: Instrument = {
    symbol: "ETF_A",
    bars: [
      { date: "2026-01-01", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
      { date: "2026-01-02", open: 20, high: 25, low: 20, close: 25, volume: 1000 },
      { date: "2026-01-05", open: 30, high: 35, low: 30, close: 35, volume: 1000 },
    ],
  };
  return {
    instruments: new Map([[instrument.symbol, instrument]]),
    tradingDays: instrument.bars.map((bar) => bar.date),
  };
}

const zeroCost = {
  commissionRate: 0,
  minCommission: 0,
  slippageBps: 0,
  stampDutyRate: 0,
};

describe("backtest engine main loop", () => {
  it("generates signals at t and fills orders at t+1 open", () => {
    const strategy: StrategyFn = (ctx) =>
      ctx.index === 0
        ? { kind: "orders", orders: [{ symbol: "ETF_A", side: "buy", qty: 500, reason: "entry" }] }
        : { kind: "orders", orders: [] };

    const result = runBacktest(dataset(), strategy, { initialCash: 10_000, cost: zeroCost });

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      date: "2026-01-02",
      symbol: "ETF_A",
      side: "buy",
      qty: 500,
      price: 20,
      reason: "entry",
    });
    expect(result.equityCurve.map((point) => [point.date, point.equity])).toEqual([
      ["2026-01-02", 12_500],
      ["2026-01-05", 17_500],
    ]);
  });

  it("never exposes future bars through ctx.history", () => {
    const seen: Array<{ today: string; maxHistoryDate: string }> = [];
    const strategy: StrategyFn = (ctx) => {
      const history = ctx.history("ETF_A");
      const maxHistoryDate = history.at(-1)?.date ?? "";
      seen.push({ today: ctx.today, maxHistoryDate });
      expect(history.every((bar) => bar.date <= ctx.today)).toBe(true);
      return { kind: "orders", orders: [] };
    };

    runBacktest(dataset(), strategy, { initialCash: 10_000, cost: zeroCost });

    expect(seen).toEqual([
      { today: "2026-01-01", maxHistoryDate: "2026-01-01" },
      { today: "2026-01-02", maxHistoryDate: "2026-01-02" },
    ]);
  });

  it("converts target weights to deterministic next-open orders", () => {
    const strategy: StrategyFn = (ctx) =>
      ctx.index === 0
        ? { kind: "targetWeights", weights: { ETF_A: 1 } }
        : { kind: "orders", orders: [] };

    const first = runBacktest(dataset(), strategy, { initialCash: 10_000, cost: zeroCost });
    const second = runBacktest(dataset(), strategy, { initialCash: 10_000, cost: zeroCost });

    expect(first.trades[0]?.qty).toBe(500);
    expect(first).toEqual(second);
  });
});
