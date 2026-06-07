import { expect, test, describe } from "bun:test";
import { validate } from "../src/validate";

describe("Strategy DSL Schema & Validation", () => {
  test("accepts valid crossover strategy", () => {
    const crossoverFixture = {
      schemaVersion: "1",
      name: "SMA Crossover Strategy",
      description: "SMA 10 cross above SMA 30",
      universe: ["ETF_A", "ETF_B"],
      rebalance: "daily",
      logic: {
        type: "crossover",
        fast: { type: "sma", period: 10 },
        slow: { type: "sma", period: 30 },
      },
      sizing: {
        scheme: "equalWeight",
        maxPerSymbol: 0.5,
        totalExposure: 1.0,
      },
      risk: {
        maxPerSymbol: 0.5,
        maxDrawdownStop: 0.2,
      },
    };

    const res = validate(crossoverFixture);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.dsl.name).toBe("SMA Crossover Strategy");
    }
  });

  test("accepts valid momentumRotation strategy", () => {
    const momentumFixture = {
      schemaVersion: "1",
      name: "ETF 3-Month Momentum Rotation",
      universe: ["ETF_A", "ETF_B", "ETF_C", "ETF_D", "ETF_E"],
      rebalance: "monthly",
      logic: {
        type: "momentumRotation",
        ranking: {
          metric: { type: "rollingReturn", period: 63 },
          order: "desc",
          topN: 2,
        },
        marketFilter: {
          left: { type: "price" },
          op: "gt",
          right: { type: "sma", period: 200 },
        },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5, maxDrawdownStop: 0.2 },
    };

    const res = validate(momentumFixture);
    expect(res.ok).toBe(true);
  });

  test("accepts valid meanReversion strategy", () => {
    const meanReversionFixture = {
      schemaVersion: "1",
      name: "RSI Mean Reversion",
      universe: ["ETF_A"],
      rebalance: "daily",
      logic: {
        type: "meanReversion",
        entry: {
          left: { type: "rsi", period: 14 },
          op: "lt",
          right: 30,
        },
        exit: {
          left: { type: "rsi", period: 14 },
          op: "gt",
          right: 70,
        },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const res = validate(meanReversionFixture);
    expect(res.ok).toBe(true);
  });

  test("accepts valid factorScore strategy", () => {
    const factorScoreFixture = {
      schemaVersion: "1",
      name: "Multi-Factor Strategy",
      universe: ["ETF_A", "ETF_B", "ETF_C"],
      rebalance: "weekly",
      logic: {
        type: "factorScore",
        factors: [
          { metric: { type: "rsi", period: 14 }, weight: 0.4 },
          { metric: { type: "rollingReturn", period: 20 }, weight: 0.6 },
        ],
        topN: 1,
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const res = validate(factorScoreFixture);
    expect(res.ok).toBe(true);
  });

  test("accepts valid custom strategy", () => {
    const customFixture = {
      schemaVersion: "1",
      name: "Custom Condition Strategy",
      universe: ["ETF_A"],
      rebalance: "daily",
      logic: {
        type: "custom",
        entry: {
          all: [
            {
              left: { type: "rsi", period: 14 },
              op: "lt",
              right: 30,
            },
            {
              left: { type: "price" },
              op: "gt",
              right: { type: "sma", period: 50 },
            },
          ],
        },
        exit: {
          any: [
            {
              left: { type: "rsi", period: 14 },
              op: "gt",
              right: 70,
            },
          ],
        },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const res = validate(customFixture);
    expect(res.ok).toBe(true);
  });

  test("rejects invalid crossover fast >= slow period", () => {
    const crossoverFixture = {
      schemaVersion: "1",
      name: "Invalid SMA Crossover",
      universe: ["ETF_A"],
      rebalance: "daily",
      logic: {
        type: "crossover",
        fast: { type: "sma", period: 30 },
        slow: { type: "sma", period: 10 },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const res = validate(crossoverFixture);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toContain("快速均线周期 (fast.period: 30) 必须小于慢速均线周期");
    }
  });

  test("rejects empty universe", () => {
    const invalidFixture = {
      schemaVersion: "1",
      name: "Empty Universe",
      universe: [], // empty
      rebalance: "daily",
      logic: {
        type: "crossover",
        fast: { type: "sma", period: 5 },
        slow: { type: "sma", period: 20 },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const res = validate(invalidFixture);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toContain("字段 [universe]");
    }
  });

  test("rejects negative topN in momentumRotation", () => {
    const invalidFixture = {
      schemaVersion: "1",
      name: "Negative topN",
      universe: ["ETF_A"],
      rebalance: "daily",
      logic: {
        type: "momentumRotation",
        ranking: {
          metric: { type: "rollingReturn", period: 20 },
          order: "desc",
          topN: -1, // negative topN
        },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const res = validate(invalidFixture);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toContain("字段 [logic.ranking.topN]");
    }
  });
});
