import type { OrderIntent, RiskDecision, StrategyCard } from "../domain/models";

export interface PortfolioState {
  cash: number;
  totalEquity: number;
  positionValue: number;
}

export interface RiskEnvironment {
  defaultSingleOrderNotional: number;
  defaultDailyLossBudget: number;
}

export const DEFAULT_RISK: RiskEnvironment = {
  defaultSingleOrderNotional: 100000,
  defaultDailyLossBudget: 5000,
};

export function evaluateRisk(
  strategy: StrategyCard,
  intent: OrderIntent,
  portfolio: PortfolioState,
  env: RiskEnvironment = DEFAULT_RISK
): RiskDecision {
  const blocks: string[] = [];
  const warnings: string[] = [];

  if (intent.notional > env.defaultSingleOrderNotional) {
    blocks.push("单笔交易金额超过默认限额");
  }

  const positionRatio = intent.notional / portfolio.totalEquity;
  if (positionRatio > strategy.risk.maxSinglePositionWeight) {
    blocks.push("单标的仓位超过策略上限");
  }

  if (positionRatio > strategy.position.maxPositionWeight) {
    warnings.push("仓位占比接近策略目标上限，建议复核后再下单");
  }

  if (intent.quantity <= 0 || intent.notional <= 0) {
    blocks.push("委托数量无效");
  }

  if (portfolio.cash < intent.notional) {
    blocks.push("可用现金不足");
  }

  if (strategy.risk.maxDailyDrawdownPct > 0.15) {
    warnings.push("最大回撤阈值偏宽，执行时建议设置更严格保护线");
  }

  return {
    ok: blocks.length === 0,
    hardReject: blocks.length > 0,
    blocks,
    warnings,
    summary:
      blocks.length === 0
        ? "风控通过，订单可提交为 dry-run"
        : `风控拦截: ${blocks.join("；")}`,
  };
}
