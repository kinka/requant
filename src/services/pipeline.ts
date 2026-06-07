import type {
  OrderIntent,
  PortfolioState,
  StrategyCard,
  StrategySignal,
  RiskDecision,
} from "../domain/models";
import { evaluateRisk, DEFAULT_RISK, type RiskEnvironment } from "./risk";

export interface PipelineInput {
  strategy: StrategyCard;
  signal: StrategySignal;
  portfolio: PortfolioState;
  env?: RiskEnvironment;
}

export interface PipelineOutput {
  signalAction: StrategySignal;
  orderIntent: OrderIntent;
  risk: RiskDecision;
  proceed: boolean;
}

export function mapSignalToIntent(
  strategy: StrategyCard,
  signal: StrategySignal,
  portfolio: PortfolioState
): OrderIntent {
  const latestPrice = 1000;
  const notional = strategy.position.baseCash * strategy.risk.maxSinglePositionWeight;
  const quantity = Math.max(0, Math.floor(notional / latestPrice));

  return {
    strategyId: strategy.id,
    symbol: signal.symbol,
    action: signal.action,
    quantity,
    price: latestPrice,
    notional: Number((quantity * latestPrice).toFixed(2)),
    rationale: signal.reason,
    exitPlan: {
      stopLossPct: strategy.risk.stopLossPct,
      takeProfitPct: strategy.risk.takeProfitPct,
    },
  };
}

export function buildDecisionCard(input: PipelineInput): PipelineOutput {
  const orderIntent = mapSignalToIntent(input.strategy, input.signal, input.portfolio);
  const risk = evaluateRisk(input.strategy, orderIntent, input.portfolio, input.env || DEFAULT_RISK);

  return {
    signalAction: input.signal,
    orderIntent,
    risk,
    proceed: risk.ok,
  };
}
