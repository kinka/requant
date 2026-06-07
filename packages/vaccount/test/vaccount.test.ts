import { describe, expect, it } from "bun:test";
import type { DataSet, Bar, Instrument, StrategyContext, StrategyOutput } from "../../engine/src/types";
import type { RealFill } from "../src/types";
import { MemoryAccountStore } from "../src/store/memory";
import { createVirtualAccount, setAccountStatus } from "../src/account";
import { advanceOneDay, advanceTo } from "../src/advance";
import { buildOrderDraft } from "../src/draft";
import { confirmSuggestion, skipSuggestion } from "../src/execution";
import { computeDeviation } from "../src/deviation";
import { VAccountEngine } from "../src/engine";

// Mock synthetic dataset
const dataset: DataSet = {
  instruments: new Map<string, Instrument>([
    ["ETF_A", {
      symbol: "ETF_A",
      bars: [
        { date: "2025-08-01", open: 10, high: 10, low: 10, close: 10, volume: 1000 },
        { date: "2025-08-02", open: 11, high: 11, low: 11, close: 11, volume: 1000 },
        { date: "2025-08-03", open: 12, high: 12, low: 12, close: 12, volume: 1000 },
        { date: "2025-08-04", open: 13, high: 13, low: 13, close: 13, volume: 1000 },
      ]
    }],
    ["ETF_B", {
      symbol: "ETF_B",
      bars: [
        { date: "2025-08-01", open: 100, high: 100, low: 100, close: 100, volume: 500 },
        { date: "2025-08-02", open: 95, high: 100, low: 95, close: 95, volume: 500 },
        { date: "2025-08-03", open: 90, high: 100, low: 90, close: 90, volume: 500 },
        { date: "2025-08-04", open: 85, high: 100, low: 85, close: 85, volume: 500 },
      ]
    }]
  ]),
  tradingDays: ["2025-08-01", "2025-08-02", "2025-08-03", "2025-08-04"]
};

// Deterministic test strategy
function testStrategy(ctx: StrategyContext): StrategyOutput {
  if (ctx.today === "2025-08-02") {
    return { kind: "targetWeights", weights: { "ETF_A": 0.5, "ETF_B": 0.5 } };
  } else if (ctx.today === "2025-08-03") {
    return { kind: "targetWeights", weights: { "ETF_A": 0.8, "ETF_B": 0.2 } };
  }
  return { kind: "targetWeights", weights: {} };
}

// Simple bypass risk hook
const dummyRisk = {
  check: (intended: any) => ({
    approved: intended,
    rejected: [],
    level: "pass" as const,
    card: {
      date: "2025-08-01",
      symbol: "__ACCOUNT__",
      action: "allow",
      reason: "passed risk check",
      violatedRules: [],
      verdict: "allow" as const
    }
  })
};

describe("ReQuant Strategy Virtual Account Engine Tests", () => {

  describe("V2: AccountStore", () => {
    it("manages account states and prevents duplicate entries", async () => {
      const store = new MemoryAccountStore();
      const account = {
        id: "va_test_1",
        name: "测试账户",
        strategyId: "strat_1",
        strategySource: "self_built" as const,
        createdAt: "2025-08-01",
        initialCash: 100000,
        state: { date: "2025-08-01", cash: 100000, equity: 100000, positions: {} },
        equityCurve: [],
        lastAdvancedDate: "2025-08-01",
        status: "active" as const,
        executionChannel: "broker_confirm" as const,
      };

      await store.createAccount(account);
      const fetched = await store.getAccount("va_test_1");
      expect(fetched).not.toBeNull();
      expect(fetched!.name).toBe("测试账户");

      expect(store.createAccount(account)).rejects.toThrow("Account already exists");
    });
  });

  describe("V3: Account Lifecycles", () => {
    it("rejects non-self-built advisory strategy sources (PRD Redline)", () => {
      const store = new MemoryAccountStore();
      const input = {
        id: "va_redline",
        name: "合规拦截测试",
        strategyId: "strat_ext",
        strategySource: "advisory" as any, // Outer recommendation
        initialCash: 50000,
        createdAt: "2025-08-01",
      };

      expect(createVirtualAccount(input, store)).rejects.toThrow("合规红线");
    });

    it("verifies state machine transitions (pause -> active -> stop)", async () => {
      const store = new MemoryAccountStore();
      const input = {
        id: "va_lifecycle",
        name: "生命周期测试",
        strategyId: "strat_1",
        strategySource: "self_built" as const,
        initialCash: 100000,
        createdAt: "2025-08-01",
      };

      const account = await createVirtualAccount(input, store, dataset.tradingDays);
      expect(account.status).toBe("active");

      const paused = await setAccountStatus(account.id, "paused", store);
      expect(paused.status).toBe("paused");

      const stopped = await setAccountStatus(account.id, "stopped", store);
      expect(stopped.status).toBe("stopped");

      // Stopped is a terminal state, cannot move back
      expect(setAccountStatus(account.id, "active", store)).rejects.toThrow("stopped");
    });
  });

  describe("V4: Daily Stepping Progression", () => {
    it("enforces consecutive daily increments", async () => {
      const store = new MemoryAccountStore();
      const acc = await createVirtualAccount({
        id: "va_seq",
        name: "连续性测试",
        strategyId: "strat_1",
        strategySource: "self_built" as const,
        initialCash: 100000,
        createdAt: "2025-08-02",
      }, store, dataset.tradingDays);

      const deps = {
        store,
        dataset,
        strategy: testStrategy,
        risk: dummyRisk,
      };

      // lastAdvancedDate was 2025-08-01. We must step to 2025-08-02.
      // Trying to step straight to 2025-08-03 (skipping 2025-08-02) must throw!
      expect(advanceOneDay(acc.id, "2025-08-03", deps)).rejects.toThrow("Invalid date sequence");
    });
  });

  describe("V5: Order Draft Generation", () => {
    it("performs lot-alignment (A-shares) and computes transaction costs", async () => {
      const store = new MemoryAccountStore();
      const acc = await createVirtualAccount({
        id: "va_draft",
        name: "草稿测试",
        strategyId: "strat_1",
        strategySource: "self_built" as const,
        initialCash: 100000,
        createdAt: "2025-08-02",
      }, store, dataset.tradingDays);

      const deps = {
        store,
        dataset,
        strategy: testStrategy,
        risk: dummyRisk,
      };

      const sug = await advanceOneDay(acc.id, "2025-08-02", deps);
      // Est prices: ETF_A is 11, ETF_B is 95 on 2025-08-02
      const draft = buildOrderDraft(sug, acc, { dataset });

      expect(draft.passedRiskCheck).toBe(true);
      expect(draft.orders.length).toBeGreaterThan(0);

      // Verify A-shares lot alignment (qty should be multiples of 100)
      for (const order of draft.orders) {
        expect(order.qty % 100).toBe(0);
        expect(order.qty).toBeGreaterThanOrEqual(100);
        expect(order.estCost).toBeGreaterThan(5); // Minimum commission is 5
      }
    });

    it("prevents draft generation when a suggest fails risk checks (severity: block)", async () => {
      const store = new MemoryAccountStore();
      const acc = await createVirtualAccount({
        id: "va_risk_block",
        name: "风控拦截测试",
        strategyId: "strat_1",
        strategySource: "self_built" as const,
        initialCash: 100000,
        createdAt: "2025-08-02",
      }, store, dataset.tradingDays);

      const blockRisk = {
        check: (intended: any) => ({
          approved: [],
          rejected: intended.map((o: any) => ({ order: o, rule: "totalExposureLimit", reason: "blocked by risk" })),
          level: "block" as const,
          card: {
            date: "2025-08-02",
            symbol: "__ACCOUNT__",
            action: "block",
            reason: "blocked exposure",
            violatedRules: ["totalExposureLimit"],
            verdict: "block" as const
          }
        })
      };

      const deps = {
        store,
        dataset,
        strategy: testStrategy,
        risk: blockRisk,
      };

      const sug = await advanceOneDay(acc.id, "2025-08-02", deps);
      const draft = buildOrderDraft(sug, acc, { dataset });

      expect(draft.passedRiskCheck).toBe(false);
      expect(draft.orders.length).toBe(0);
      expect(draft.blockedReasons).not.toBeUndefined();
      expect(draft.blockedReasons![0]).toContain("风控等级为 block");
    });
  });

  describe("V6 & V7: Manual execution & Deviation Tracking", () => {
    it("accrues real trade fills and assesses exposure, return and weight deviations", async () => {
      const store = new MemoryAccountStore();
      const engine = new VAccountEngine({ store, dataset });
      engine.registerCompiledStrategy("strat_test", testStrategy, dummyRisk);

      const acc = await engine.create({
        id: "va_deviate",
        name: "偏离跟踪账户",
        strategyId: "strat_test",
        strategySource: "self_built",
        initialCash: 100000,
        createdAt: "2025-08-02"
      });

      // 1. Advance to day 2
      await engine.advanceTo(acc.id, "2025-08-02");
      
      // Confirm fully aligned fills for day 2:
      // Let's say user bought exactly 4500 shares of ETF_A at 11 and 500 shares of ETF_B at 95.
      // Total spent = 4500 * 11 + 500 * 95 = 49500 + 47500 = 97000. Cash remaining = 3000.
      const realFills: RealFill[] = [
        { accountId: acc.id, date: "2025-08-02", symbol: "ETF_A", side: "buy", qty: 4500, price: 11 },
        { accountId: acc.id, date: "2025-08-02", symbol: "ETF_B", side: "buy", qty: 500, price: 95 },
      ];

      await engine.confirm(acc.id, "2025-08-02", realFills);

      // On 2025-08-02 execution day (which engine.step moves to 2025-08-03), weights are extremely close, so deviation should be low (aligned)
      const d1 = await engine.deviation(acc.id, "2025-08-03");
      expect(d1.recommendation).toBe("aligned");
      expect(d1.weightDeviation).toBeLessThan(0.10);

      // 2. Advance to day 3
      // Strategy suggests changing weights to ETF_A: 0.8, ETF_B: 0.2.
      // Suppose the user completely SKIPS confirming this suggestion.
      await engine.advanceTo(acc.id, "2025-08-03");
      await engine.skip(acc.id, "2025-08-03");

      // Now, on 2025-08-03 execution day (rebalancing on 2025-08-04),
      // the shadow virtual account followed the strategy and rebalanced to ETF_A: 0.8, ETF_B: 0.2.
      // The real account remained at yesterday's positions.
      // This creates a weight mismatch of ~0.30 per asset, summing to a Weight Deviation >= 0.10.
      // Deviation recommendation should flag a rebalance!
      const d2 = await engine.deviation(acc.id, "2025-08-04");
      expect(d2.weightDeviation).toBeGreaterThanOrEqual(0.10);
      expect(d2.recommendation).toBe("rebalance");
      expect(d2.topContributors.length).toBeGreaterThan(0);
      expect(d2.topContributors[0].symbol).toBe("ETF_A");
    });
  });
});
