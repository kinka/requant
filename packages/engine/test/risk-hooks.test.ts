import { describe, expect, it } from "bun:test";

import type { DataSet, Instrument, RiskHook, StrategyFn } from "../src/types";
import { runBacktest } from "../src/engine";
import { basicRiskHook, defaultRiskHook } from "../src/risk-hooks";
import { createPortfolio } from "../src/portfolio";

const zeroCost = {
  commissionRate: 0,
  minCommission: 0,
  slippageBps: 0,
  stampDutyRate: 0,
};

function dataset(): DataSet {
  const instrument: Instrument = {
    symbol: "ETF_A",
    bars: [
      { date: "2026-01-01", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
      { date: "2026-01-02", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
    ],
  };
  return { instruments: new Map([[instrument.symbol, instrument]]), tradingDays: ["2026-01-01", "2026-01-02"] };
}

describe("risk hooks", () => {
  it("defaultRiskHook passes orders through", () => {
    const order = { symbol: "ETF_A", side: "buy" as const, targetWeight: 0.3 };
    const decision = defaultRiskHook.check([order], createPortfolio("2026-01-01", 1000), {
      date: "2026-01-01",
      config: { initialCash: 1000, cost: zeroCost },
    });

    expect(decision.approved).toEqual([order]);
    expect(decision.level).toBe("pass");
    expect(decision.card.verdict).toBe("allow");
  });

  it("basicRiskHook cuts a 30% target weight to 20% and emits a card", () => {
    const decision = basicRiskHook.check(
      [{ symbol: "ETF_A", side: "buy", targetWeight: 0.3 }],
      createPortfolio("2026-01-01", 1000),
      { date: "2026-01-01", config: { initialCash: 1000, cost: zeroCost } },
    );

    expect(decision.level).toBe("caution");
    expect(decision.approved).toEqual([{ symbol: "ETF_A", side: "buy", targetWeight: 0.2 }]);
    expect(decision.card).toMatchObject({
      date: "2026-01-01",
      symbol: "ETF_A",
      action: "reduce",
      intendedWeight: 0.3,
      resultingWeight: 0.2,
      verdict: "caution",
      violatedRules: ["maxPerSymbol"],
    });
  });

  it("runBacktest calls risk before converting target weights to fills", () => {
    const seen: string[] = [];
    const risk: RiskHook = {
      check(intended, _state, ctx) {
        seen.push(`${ctx.date}:${intended[0]?.targetWeight ?? 0}`);
        return {
          approved: intended.map((order) => ({ ...order, targetWeight: 0.5 })),
          rejected: [],
          level: "caution",
          card: {
            date: ctx.date,
            symbol: "ETF_A",
            action: "reduce",
            reason: "test",
            intendedWeight: 1,
            resultingWeight: 0.5,
            violatedRules: ["test"],
            verdict: "caution",
          },
        };
      },
    };
    const strategy: StrategyFn = () => ({ kind: "targetWeights", weights: { ETF_A: 1 } });

    const result = runBacktest(dataset(), strategy, { initialCash: 10_000, cost: zeroCost, risk });

    expect(seen).toEqual(["2026-01-01:1"]);
    expect(result.trades[0]?.qty).toBe(500);
    expect(result.decisionCards).toHaveLength(1);
  });
});
