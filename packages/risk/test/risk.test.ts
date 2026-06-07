import { expect, test, describe } from "bun:test";
import { RiskEngine, riskConfigFromDSL } from "../src/engine";
import { resolve } from "../src/resolve";
import { simulateProjected } from "../src/context";
import { riskScore } from "../src/score";
import { totalExposureRule, maxDrawdownStopRule } from "../src/rules/account";
import { maxWeightRule, stopLossRule } from "../src/rules/instrument";
import { cooldownActiveRule } from "../src/rules/behavior";
import type { PortfolioSnapshot, OrderIntent } from "../../engine/src/types";
import type { RiskConfig, RiskContext } from "../src/types";

describe("ReQuant Risk Engine Core Tests", () => {
  const currentSnapshot: PortfolioSnapshot = {
    date: "2025-06-01",
    cash: 100000,
    equity: 100000,
    positions: {}
  };

  test("simulateProjected correctly computes target weights", () => {
    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.3, reason: "momentum" },
      { symbol: "ETF_B", side: "buy", targetWeight: 0.2, reason: "momentum" }
    ];
    
    const projected = simulateProjected(intended, currentSnapshot);
    expect(projected.positions["ETF_A"]?.weight).toBe(0.3);
    expect(projected.positions["ETF_B"]?.weight).toBe(0.2);
    expect(projected.cash).toBe(50000);
  });

  test("totalExposureRule limits buying beyond threshold", () => {
    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.6 },
      { symbol: "ETF_B", side: "buy", targetWeight: 0.4 }
    ];
    const projected = simulateProjected(intended, currentSnapshot);

    const ctx: RiskContext = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 },
        risk: { account: { totalExposureLimit: 0.8 } }
      },
      equityHistory: [{ date: "2025-06-01", equity: 100000 }]
    };

    const res = totalExposureRule.evaluate({
      intended,
      projected,
      current: currentSnapshot,
      ctx
    });

    expect(res.triggered).toBe(true);
    expect(res.severity).toBe("caution");
    expect(res.amendments?.length).toBe(2);
    
    // Scale total exposure from 1.0 to 0.8: delta is 1.0 -> 0.8. Buy increase is 1.0. Scale should be 0.8
    const amendA = res.amendments?.find(a => a.symbol === "ETF_A");
    const amendB = res.amendments?.find(a => a.symbol === "ETF_B");
    expect(amendA?.newTargetWeight).toBeCloseTo(0.48, 4); // 0.6 * 0.8
    expect(amendB?.newTargetWeight).toBeCloseTo(0.32, 4); // 0.4 * 0.8
  });

  test("maxWeightRule trims individual assets to limit", () => {
    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.35 }
    ];
    const projected = simulateProjected(intended, currentSnapshot);

    const ctx: RiskContext = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 },
        risk: { instrument: { maxWeightLimit: 0.20 } }
      },
      equityHistory: [{ date: "2025-06-01", equity: 100000 }]
    };

    const res = maxWeightRule.evaluate({
      intended,
      projected,
      current: currentSnapshot,
      ctx
    });

    expect(res.triggered).toBe(true);
    expect(res.amendments?.[0]?.newTargetWeight).toBe(0.20);
  });

  test("stopLossRule warns on positions in deep loss", () => {
    const portfolioWithLoss: PortfolioSnapshot = {
      date: "2025-06-01",
      cash: 50000,
      equity: 100000,
      positions: {
        "ETF_A": {
          symbol: "ETF_A",
          qty: 5000,
          avgCost: 10.0,
          marketValue: 40000, // actual price is 8.0, 20% loss
          weight: 0.4
        }
      }
    };

    const ctx: RiskContext = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 },
        risk: { instrument: { stopLossPct: 0.10 } }
      },
      equityHistory: [{ date: "2025-06-01", equity: 100000 }]
    };

    const res = stopLossRule.evaluate({
      intended: [],
      projected: portfolioWithLoss,
      current: portfolioWithLoss,
      ctx
    });

    expect(res.triggered).toBe(true);
    expect(res.amendments?.[0]?.newTargetWeight).toBe(0);
    expect(res.amendments?.[0]?.reason).toContain("触发止损线");
  });

  test("maxDrawdownStopRule blocks all buy orders", () => {
    const ctx: RiskContext = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 },
        risk: { account: { maxDrawdownStop: 0.15 } }
      },
      equityHistory: [
        { date: "2025-05-01", equity: 100000 },
        { date: "2025-06-01", equity: 80000 } // 20% drawdown
      ]
    };

    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.2 },
      { symbol: "ETF_B", side: "sell", targetWeight: 0.0 }
    ];

    const res = maxDrawdownStopRule.evaluate({
      intended,
      projected: { ...currentSnapshot, equity: 80000 },
      current: { ...currentSnapshot, equity: 80000 },
      ctx
    });

    expect(res.triggered).toBe(true);
    expect(res.severity).toBe("block");
    expect(res.amendments?.length).toBe(1);
    expect(res.amendments?.[0]?.symbol).toBe("ETF_A");
    expect(res.amendments?.[0]?.drop).toBe(true);
  });

  test("cooldownActiveRule drops buy intents during cooldown", () => {
    const ctx: RiskContext = {
      date: "2025-06-05",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 }
      },
      equityHistory: [],
      behaviorState: {
        consecutiveLosses: 5,
        cooldownUntil: "2025-06-10",
        recentTrades: [],
        plannedTradeCount: 0,
        unplannedTradeCount: 0
      }
    };

    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.2 },
      { symbol: "ETF_B", side: "sell", targetWeight: 0.0 }
    ];

    const res = cooldownActiveRule.evaluate({
      intended,
      projected: currentSnapshot,
      current: currentSnapshot,
      ctx
    });

    expect(res.triggered).toBe(true);
    expect(res.severity).toBe("block");
    expect(res.amendments?.[0]?.symbol).toBe("ETF_A");
    expect(res.amendments?.[0]?.drop).toBe(true);
  });

  test("resolve combines amendments deterministically", () => {
    const results = [
      {
        ruleId: "r1",
        triggered: true,
        severity: "caution" as const,
        message: "limit max weight",
        amendments: [{ symbol: "ETF_A", newTargetWeight: 0.20, reason: "rule 1" }]
      },
      {
        ruleId: "r2",
        triggered: true,
        severity: "caution" as const,
        message: "industry limit",
        amendments: [{ symbol: "ETF_A", newTargetWeight: 0.15, reason: "rule 2" }]
      }
    ];

    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.3 }
    ];

    const resolved = resolve(results, intended, currentSnapshot);
    expect(resolved.level).toBe("caution");
    expect(resolved.approved[0]?.targetWeight).toBe(0.15); // most restrictive wins
  });

  test("riskScore computes expected score range", () => {
    const ctx: RiskContext = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 }
      },
      equityHistory: [{ date: "2025-06-01", equity: 100000 }]
    };

    const emptyScore = riskScore(currentSnapshot, ctx);
    expect(emptyScore.score).toBe(0);

    const highRiskPortfolio: PortfolioSnapshot = {
      date: "2025-06-01",
      cash: 0,
      equity: 100000,
      positions: {
        "ETF_A": { symbol: "ETF_A", qty: 5000, avgCost: 10, marketValue: 50000, weight: 0.5 },
        "ETF_B": { symbol: "ETF_B", qty: 5000, avgCost: 10, marketValue: 50000, weight: 0.5 }
      }
    };

    const ctxWithLoss: RiskContext = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 },
        risk: { account: { totalExposureLimit: 0.8, maxDrawdownStop: 0.15 } }
      },
      equityHistory: [
        { date: "2025-05-01", equity: 120000 },
        { date: "2025-06-01", equity: 100000 } // 16.6% drawdown
      ],
      behaviorState: {
        consecutiveLosses: 5,
        cooldownUntil: "2025-06-10",
        recentTrades: [],
        plannedTradeCount: 0,
        unplannedTradeCount: 0
      }
    };

    const highRisk = riskScore(highRiskPortfolio, ctxWithLoss);
    expect(highRisk.score).toBeGreaterThan(60);
  });

  test("RiskEngine correctly hooks into backtesting step", () => {
    const config: RiskConfig = {
      account: { totalExposureLimit: 0.8 },
      instrument: { maxWeightLimit: 0.20 }
    };
    const engine = new RiskEngine(config);

    const intended: OrderIntent[] = [
      { symbol: "ETF_A", side: "buy", targetWeight: 0.3 }
    ];

    const ctx = {
      date: "2025-06-01",
      config: {
        initialCash: 100000,
        cost: { commissionRate: 0.0002, minCommission: 5, slippageBps: 10 }
      }
    };

    const decision = engine.check(intended, currentSnapshot, ctx);
    expect(decision.level).toBe("caution");
    expect(decision.approved[0]?.targetWeight).toBe(0.20); // maxWeightRule should scale it to 20%
  });
});
