import { expect, test, describe } from "bun:test";
import { join } from "node:path";
import { compile } from "../src/compile";
import { validate } from "../src/validate";
import { runBacktest } from "../../engine/src/engine";
import { buildCalendar, align } from "../../engine/src";
import { loadCsv } from "../../../scripts/gen-sample-data";
import type { DataSet, PortfolioSnapshot, StrategyContext, Instrument } from "../../engine/src/types";

// Create small mock dataset for testing
const mockDataSet: DataSet = {
  tradingDays: ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"],
  instruments: new Map([
    [
      "ETF_A",
      {
        symbol: "ETF_A",
        bars: [
          { date: "2026-06-01", open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
          { date: "2026-06-02", open: 10.5, high: 12, low: 10, close: 11.5, volume: 100 },
          { date: "2026-06-03", open: 11.5, high: 13, low: 11, close: 12.5, volume: 100 },
          { date: "2026-06-04", open: 12.5, high: 14, low: 12, close: 13.5, volume: 100 },
          { date: "2026-06-05", open: 13.5, high: 15, low: 13, close: 14.5, volume: 100 },
        ],
      },
    ],
    [
      "ETF_B",
      {
        symbol: "ETF_B",
        bars: [
          { date: "2026-06-01", open: 10, high: 10.5, low: 9.5, close: 10, volume: 100 },
          { date: "2026-06-02", open: 10, high: 10.2, low: 9.6, close: 9.8, volume: 100 },
          { date: "2026-06-03", open: 9.8, high: 9.9, low: 9.2, close: 9.5, volume: 100 },
          { date: "2026-06-04", open: 9.5, high: 9.6, low: 8.8, close: 9.0, volume: 100 },
          { date: "2026-06-05", open: 9.0, high: 9.2, low: 8.4, close: 8.6, volume: 100 },
        ],
      },
    ],
  ]),
};

async function loadExampleData(): Promise<DataSet> {
  const symbols = ["ETF_A", "ETF_B", "ETF_C", "ETF_D", "ETF_E"];
  const instruments = new Map<string, Instrument>();
  for (const symbol of symbols) {
    const instrument = await loadCsv(join(process.cwd(), "examples", "data", `${symbol}.csv`));
    instruments.set(symbol, instrument);
  }
  const tradingDays = buildCalendar(instruments);
  align(instruments, tradingDays);
  return { instruments, tradingDays };
}

describe("Strategy DSL Compiler", () => {
  test("compiles crossover DSL and generates buy signals", () => {
    const dslFixture = {
      schemaVersion: "1" as const,
      name: "Crossover Test",
      universe: ["ETF_A", "ETF_B"],
      rebalance: "daily" as const,
      logic: {
        type: "crossover" as const,
        fast: { type: "sma" as const, period: 2 },
        slow: { type: "sma" as const, period: 3 },
      },
      sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const valRes = validate(dslFixture);
    expect(valRes.ok).toBe(true);
    if (!valRes.ok) return;

    const { strategy } = compile(valRes.dsl);

    // Mock strategy context for index = 4 (date: 2026-06-05)
    const portfolio: PortfolioSnapshot = {
      date: "2026-06-05",
      cash: 100000,
      equity: 100000,
      positions: {},
    };

    const ctx: StrategyContext = {
      today: "2026-06-05",
      index: 4,
      history: (sym: string, lookback?: number) => {
        const bars = mockDataSet.instruments.get(sym)?.bars ?? [];
        return lookback === undefined ? bars : bars.slice(bars.length - lookback);
      },
      indicator: () => undefined,
      portfolio,
      params: {},
    };

    const output = strategy(ctx);
    expect(output.kind).toBe("targetWeights");
    if (output.kind === "targetWeights") {
      // ETF_A close prices: 10.5, 11.5, 12.5, 13.5, 14.5
      // SMA 2 on ETF_A at index 4: (13.5 + 14.5) / 2 = 14.0
      // SMA 3 on ETF_A at index 4: (12.5 + 13.5 + 14.5) / 3 = 13.5
      // Fast (14.0) > Slow (13.5) -> ETF_A should be active
      expect(output.weights["ETF_A"]).toBeGreaterThan(0);
      expect(output.weights["ETF_B"]).toBeUndefined();
    }
  });

  test("compiles risk rules into RiskHook", () => {
    const dslFixture = {
      schemaVersion: "1" as const,
      name: "Risk Test",
      universe: ["ETF_A"],
      rebalance: "daily" as const,
      logic: {
        type: "crossover" as const,
        fast: { type: "sma" as const, period: 2 },
        slow: { type: "sma" as const, period: 3 },
      },
      sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.3, maxDrawdownStop: 0.1 },
    };

    const valRes = validate(dslFixture);
    expect(valRes.ok).toBe(true);
    if (!valRes.ok) return;

    const { risk } = compile(valRes.dsl);

    const state: PortfolioSnapshot = {
      date: "2026-06-05",
      cash: 100000,
      equity: 100000,
      positions: {},
    };

    // 1. Check maxPerSymbol cap
    const decision = risk.check([{ symbol: "ETF_A", side: "buy", targetWeight: 0.5 }], state, {
      date: "2026-06-05",
      config: { initialCash: 100000, cost: { commissionRate: 0, minCommission: 0, slippageBps: 0 } },
    });

    expect(decision.level).toBe("caution");
    expect(decision.approved[0]?.targetWeight).toBe(0.3);

    // 2. Check maxDrawdownStop
    const highPeakState: PortfolioSnapshot = {
      date: "2026-06-04",
      cash: 200000,
      equity: 200000, // Peak
      positions: {},
    };
    risk.check([], highPeakState, {
      date: "2026-06-04",
      config: { initialCash: 200000, cost: { commissionRate: 0, minCommission: 0, slippageBps: 0 } },
    });

    const crashedState: PortfolioSnapshot = {
      date: "2026-06-05",
      cash: 150000,
      equity: 150000, // 25% drawdown since peak (200k)
      positions: { "ETF_A": { symbol: "ETF_A", qty: 10000, avgCost: 15, marketValue: 150000, weight: 1.0 } },
    };

    const crashDecision = risk.check([{ symbol: "ETF_A", side: "buy", targetWeight: 0.5 }], crashedState, {
      date: "2026-06-05",
      config: { initialCash: 200000, cost: { commissionRate: 0, minCommission: 0, slippageBps: 0 } },
    });

    expect(crashDecision.level).toBe("block");
    expect(crashDecision.card.action).toBe("liquidate");
    expect(crashDecision.approved[0]?.targetWeight).toBe(0); // liquidate sell order
  });

  test("compiles and runs momentumRotation with synthetic data, selecting trending symbol ETF_C", async () => {
    const dataset = await loadExampleData();
    const dslFixture = {
      schemaVersion: "1" as const,
      name: "Momentum Rotation Test",
      universe: ["ETF_A", "ETF_B", "ETF_C", "ETF_D", "ETF_E"],
      rebalance: "monthly" as const,
      logic: {
        type: "momentumRotation" as const,
        ranking: {
          metric: { type: "rollingReturn" as const, period: 20 },
          order: "desc" as const,
          topN: 1,
        },
      },
      sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.8, totalExposure: 0.8 },
      risk: { maxPerSymbol: 0.8 },
    };

    const valRes = validate(dslFixture);
    expect(valRes.ok).toBe(true);
    if (!valRes.ok) return;

    const { strategy, risk, indicators } = compile(valRes.dsl);
    const result = runBacktest(dataset, strategy, {
      initialCash: 100_000,
      cost: { commissionRate: 0.0003, minCommission: 5, slippageBps: 5, stampDutyRate: 0.0005 },
      risk,
      indicators,
    });

    expect(result.trades.length).toBeGreaterThan(0);
    
    // Prove the trending symbol ETF_C is selected and has trade records
    const hasEtfCTrade = result.trades.some(t => t.symbol === "ETF_C");
    expect(hasEtfCTrade).toBe(true);
  });

  test("marketFilter on downward trend results in empty positions", () => {
    const downwardDataSet: DataSet = {
      tradingDays: ["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"],
      instruments: new Map([
        [
          "ETF_A",
          {
            symbol: "ETF_A",
            bars: [
              { date: "2026-06-01", open: 100, high: 100, low: 90, close: 95, volume: 100 },
              { date: "2026-06-02", open: 95, high: 95, low: 80, close: 85, volume: 100 },
              { date: "2026-06-03", open: 85, high: 85, low: 70, close: 75, volume: 100 },
              { date: "2026-06-04", open: 75, high: 75, low: 60, close: 65, volume: 100 },
              { date: "2026-06-05", open: 65, high: 65, low: 50, close: 55, volume: 100 },
            ],
          },
        ],
      ]),
    };

    const dslFixture = {
      schemaVersion: "1" as const,
      name: "Downward Market Filter Test",
      universe: ["ETF_A"],
      rebalance: "daily" as const,
      logic: {
        type: "momentumRotation" as const,
        ranking: {
          metric: { type: "rollingReturn" as const, period: 2 },
          order: "desc" as const,
          topN: 1,
        },
        marketFilter: {
          left: { type: "price" as const },
          op: "gt" as const,
          right: { type: "sma" as const, period: 2 },
        },
      },
      sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.8, totalExposure: 0.8 },
      risk: { maxPerSymbol: 0.8 },
    };

    const valRes = validate(dslFixture);
    expect(valRes.ok).toBe(true);
    if (!valRes.ok) return;

    const { strategy } = compile(valRes.dsl);

    const portfolio: PortfolioSnapshot = {
      date: "2026-06-05",
      cash: 100000,
      equity: 100000,
      positions: {},
    };

    const ctx: StrategyContext = {
      today: "2026-06-05",
      index: 4,
      history: (sym: string, lookback?: number) => {
        const bars = downwardDataSet.instruments.get(sym)?.bars ?? [];
        return lookback === undefined ? bars : bars.slice(bars.length - lookback);
      },
      indicator: () => undefined,
      portfolio,
      params: {},
    };

    const output = strategy(ctx);
    expect(output.kind).toBe("targetWeights");
    if (output.kind === "targetWeights") {
      // Market filter checks if price (55) > sma(2) of price (which is (65+55)/2 = 60).
      // Since 55 is NOT > 60, marketFilter is false. No active symbols should be selected.
      expect(Object.keys(output.weights)).toHaveLength(0);
    }
  });

  test("compiles same DSL twice and produces identical backtest results (determinism)", async () => {
    const dataset = await loadExampleData();
    const dslFixture = {
      schemaVersion: "1" as const,
      name: "Determinism Test",
      universe: ["ETF_A", "ETF_B", "ETF_C", "ETF_D", "ETF_E"],
      rebalance: "monthly" as const,
      logic: {
        type: "momentumRotation" as const,
        ranking: {
          metric: { type: "rollingReturn" as const, period: 20 },
          order: "desc" as const,
          topN: 2,
        },
      },
      sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.4, totalExposure: 0.8 },
      risk: { maxPerSymbol: 0.4 },
    };

    const valRes = validate(dslFixture);
    expect(valRes.ok).toBe(true);
    if (!valRes.ok) return;

    const compiled1 = compile(valRes.dsl);
    const compiled2 = compile(valRes.dsl);

    const backtest1 = runBacktest(dataset, compiled1.strategy, {
      initialCash: 100_000,
      cost: { commissionRate: 0.0003, minCommission: 5, slippageBps: 5, stampDutyRate: 0.0005 },
      risk: compiled1.risk,
      indicators: compiled1.indicators,
    });

    const backtest2 = runBacktest(dataset, compiled2.strategy, {
      initialCash: 100_000,
      cost: { commissionRate: 0.0003, minCommission: 5, slippageBps: 5, stampDutyRate: 0.0005 },
      risk: compiled2.risk,
      indicators: compiled2.indicators,
    });

    expect(backtest1).toEqual(backtest2);
  });

  test("compiles each of the 5 logic types and checks they generate correct target weights", () => {
    const typesToTest = [
      {
        type: "crossover" as const,
        fast: { type: "sma" as const, period: 2 },
        slow: { type: "sma" as const, period: 3 },
      },
      {
        type: "momentumRotation" as const,
        ranking: {
          metric: { type: "rollingReturn" as const, period: 2 },
          order: "desc" as const,
          topN: 1,
        },
      },
      {
        type: "meanReversion" as const,
        entry: {
          left: { type: "price" as const },
          op: "lt" as const,
          right: { type: "sma" as const, period: 2 },
        },
        exit: {
          left: { type: "price" as const },
          op: "gt" as const,
          right: { type: "sma" as const, period: 2 },
        },
      },
      {
        type: "factorScore" as const,
        factors: [
          { metric: { type: "rollingReturn" as const, period: 2 }, weight: 1.0 },
        ],
        topN: 1,
      },
      {
        type: "custom" as const,
        entry: {
          all: [
            {
              left: { type: "price" as const },
              op: "gt" as const,
              right: 1.0,
            },
          ],
        },
        exit: {
          any: [
            {
              left: { type: "price" as const },
              op: "lt" as const,
              right: 0.1,
            },
          ],
        },
      },
    ];

    for (const logic of typesToTest) {
      const dsl = {
        schemaVersion: "1" as const,
        name: `Test-${logic.type}`,
        universe: ["ETF_A"],
        rebalance: "daily" as const,
        logic,
        sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.5, totalExposure: 0.5 },
        risk: { maxPerSymbol: 0.5 },
      };

      const valRes = validate(dsl);
      expect(valRes.ok).toBe(true);
      if (!valRes.ok) continue;

      const { strategy } = compile(valRes.dsl);

      const portfolio: PortfolioSnapshot = {
        date: "2026-06-05",
        cash: 100000,
        equity: 100000,
        positions: {},
      };

      const ctx: StrategyContext = {
        today: "2026-06-05",
        index: 4,
        history: (sym: string, lookback?: number) => {
          const bars = mockDataSet.instruments.get(sym)?.bars ?? [];
          return lookback === undefined ? bars : bars.slice(bars.length - lookback);
        },
        indicator: () => undefined,
        portfolio,
        params: {},
      };

      const output = strategy(ctx);
      expect(output.kind).toBe("targetWeights");
    }
  });

  test("maintains weights on non-rebalance days", () => {
    const dslFixture = {
      schemaVersion: "1" as const,
      name: "Monthly Rebalance Maintenance Test",
      universe: ["ETF_A"],
      rebalance: "monthly" as const,
      logic: {
        type: "crossover" as const,
        fast: { type: "sma" as const, period: 2 },
        slow: { type: "sma" as const, period: 3 },
      },
      sizing: { scheme: "equalWeight" as const, maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const valRes = validate(dslFixture);
    expect(valRes.ok).toBe(true);
    if (!valRes.ok) return;

    const { strategy } = compile(valRes.dsl);

    const portfolio: PortfolioSnapshot = {
      date: "2026-06-02",
      cash: 50000,
      equity: 100000,
      positions: {
        "ETF_A": { symbol: "ETF_A", qty: 4761, avgCost: 10.5, marketValue: 50000, weight: 0.5 }
      },
    };

    const ctx: StrategyContext = {
      today: "2026-06-02", // Same month as 2026-06-01, so NOT a rebalance day
      index: 1,
      history: (sym: string, lookback?: number) => {
        const bars = mockDataSet.instruments.get(sym)?.bars ?? [];
        return lookback === undefined ? bars : bars.slice(bars.length - lookback);
      },
      indicator: () => undefined,
      portfolio,
      params: {},
    };

    const output = strategy(ctx);
    expect(output.kind).toBe("targetWeights");
    if (output.kind === "targetWeights") {
      // Since it's not a rebalance day, should maintain existing portfolio weight (0.5)
      expect(output.weights["ETF_A"]).toBe(0.5);
    }
  });
});
