import { describe, it, expect } from "bun:test";
import { applyMovingAverageRule, buildDraftFromChat, ensureStrategyCompleteness } from "../src/domain/strategy";

describe("ReQuant 核心规则", () => {
  it("可以生成策略草稿", () => {
    const strategy = buildDraftFromChat({
      symbol: "600519.SH",
      intent: "消费复苏",
      direction: "BUY",
    });

    expect(strategy.symbolUniverse[0]).toBe("600519.SH");
    expect(strategy.side).toBe("BUY");

    const validity = ensureStrategyCompleteness(strategy);
    expect(validity.valid).toBe(true);
  });

  it("样本不足时返回 HOLD", () => {
    const signal = applyMovingAverageRule([
      { date: "2026-01-01", symbol: "600519.SH", close: 100 },
      { date: "2026-01-02", symbol: "600519.SH", close: 102 },
    ]);

    expect(signal.action).toBe("HOLD");
    expect(signal.confidence).toBe(0.5);
  });
});
