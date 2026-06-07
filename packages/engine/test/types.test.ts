import { describe, expect, it } from "bun:test";

import type {
  BacktestConfig,
  BacktestResult,
  Bar,
  Metrics,
  OrderIntent,
  PortfolioSnapshot,
  RiskHook,
  StrategyContext,
  StrategyOutput,
} from "../src/types";

describe("engine public type contract", () => {
  it("accepts the MVP engine shapes", () => {
    const bar: Bar = {
      date: "2026-01-02",
      open: 10,
      high: 11,
      low: 9,
      close: 10.5,
      volume: 1000,
    };
    const portfolio: PortfolioSnapshot = {
      date: bar.date,
      cash: 1000,
      equity: 1000,
      positions: {},
    };
    const order: OrderIntent = { symbol: "ETF_A", side: "buy", targetWeight: 0.2 };
    const risk: RiskHook = {
      check: (intended, state, ctx) => ({
        approved: intended,
        rejected: [],
        level: "pass",
        card: {
          date: ctx.date,
          symbol: intended[0]?.symbol ?? "*",
          action: "allow",
          reason: String(state.equity),
          violatedRules: [],
          verdict: "allow",
        },
      }),
    };
    const config: BacktestConfig = {
      initialCash: 1000,
      cost: { commissionRate: 0.0003, minCommission: 5, slippageBps: 5 },
      risk,
    };
    const ctx: StrategyContext = {
      today: bar.date,
      index: 0,
      history: () => [bar],
      indicator: () => undefined,
      portfolio,
      params: {},
    };
    const output: StrategyOutput = { kind: "orders", orders: [order] };
    const metrics: Metrics = {
      totalReturn: 0,
      annualReturn: 0,
      maxDrawdown: 0,
      volatility: 0,
      sharpe: 0,
      winRate: 0,
      profitFactor: 0,
      numTrades: 0,
      maxConsecutiveLosses: 0,
    };
    const result: BacktestResult = {
      equityCurve: [],
      trades: [],
      metrics,
      decisionCards: [],
    };

    expect(config.initialCash).toBe(1000);
    expect(ctx.history("ETF_A")[0]).toEqual(bar);
    expect(output.kind).toBe("orders");
    expect(result.metrics.numTrades).toBe(0);
  });
});
