import type { StrategyCard, StrategyRule, StrategySignal, SymbolPoint } from "../domain/models";

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface StrategyDraftInput {
  symbol?: string;
  intent?: string;
  direction?: "BUY" | "SELL";
}

export function buildDraftFromChat(input: StrategyDraftInput): StrategyCard {
  const symbol = input.symbol || "600519.SH";
  const side = input.direction || "BUY";

  return {
    id: makeId("strategy"),
    name: `MVP策略：${input.intent || "我的交易想法"}`,
    symbolUniverse: [symbol],
    side,
    entryRule: {
      type: "entry",
      indicator: "MA5",
      comparison: "crossesAbove",
      value: 100,
    },
    exitRule: {
      type: "exit",
      indicator: "MA10",
      comparison: "crossesBelow",
      value: 100,
    },
    position: {
      baseCash: 30000,
      maxPositionWeight: 0.35,
    },
    risk: {
      stopLossPct: 0.08,
      takeProfitPct: 0.2,
      maxDailyDrawdownPct: 0.04,
      maxSinglePositionWeight: 0.25,
    },
    createdAt: new Date().toISOString(),
  };
}

export function applyMovingAverageRule(history: SymbolPoint[]): StrategySignal {
  if (history.length < 3) {
    return {
      symbol: history[0]?.symbol || "",
      action: "HOLD",
      reason: "样本不足，无法形成可靠信号",
      confidence: 0.5,
      score: 0.5,
      timestamp: new Date().toISOString(),
    };
  }

  const last = history[history.length - 1];
  const prev = history[history.length - 2];
  const prev2 = history[history.length - 3];

  const trendUp = prev2.close < prev.close && prev.close < last.close;
  const trendDown = prev2.close > prev.close && prev.close > last.close;

  if (trendUp) {
    return {
      symbol: last.symbol,
      action: "BUY",
      reason: "短线出现连续上升走势，触发趋势买入信号",
      confidence: 0.76,
      score: 0.81,
      timestamp: last.date,
    };
  }

  if (trendDown) {
    return {
      symbol: last.symbol,
      action: "SELL",
      reason: "短线出现连续下跌走势，触发趋势减仓信号",
      confidence: 0.71,
      score: 0.74,
      timestamp: last.date,
    };
  }

  return {
    symbol: last.symbol,
    action: "HOLD",
    reason: "价格区间震荡，未形成一致趋势",
    confidence: 0.45,
    score: 0.4,
    timestamp: last.date,
  };
}

export function ensureStrategyCompleteness(strategy: StrategyCard): { valid: boolean; missing: string[] } {
  const missing: string[] = [];

  if (!strategy.symbolUniverse.length) missing.push("symbolUniverse");
  if (!strategy.entryRule?.indicator) missing.push("entryRule.indicator");
  if (!strategy.exitRule?.indicator) missing.push("exitRule.indicator");
  if (!strategy.risk?.stopLossPct || strategy.risk.stopLossPct <= 0) {
    missing.push("risk.stopLossPct");
  }

  return {
    valid: missing.length === 0,
    missing,
  };
}

export function ruleSummary(rule: StrategyRule): string {
  return `${rule.type} | ${rule.indicator} ${rule.comparison} ${rule.value}`;
}
