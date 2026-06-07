import type { RiskContext, BehaviorState } from "./types";
import type { PortfolioSnapshot, BacktestConfig, OrderIntent } from "../../engine/src/types";

export function clonePortfolio(portfolio: PortfolioSnapshot): PortfolioSnapshot {
  return {
    date: portfolio.date,
    cash: portfolio.cash,
    equity: portfolio.equity,
    positions: Object.fromEntries(
      Object.entries(portfolio.positions).map(([symbol, position]) => [symbol, { ...position }]),
    ),
  };
}

export function simulateProjected(intended: OrderIntent[], current: PortfolioSnapshot): PortfolioSnapshot {
  const projected = clonePortfolio(current);
  
  let totalPositionValue = 0;
  const targetWeights = new Map<string, number>();

  // Determine target weight for each asset
  for (const [symbol, pos] of Object.entries(projected.positions)) {
    targetWeights.set(symbol, pos.weight);
  }

  for (const order of intended) {
    const symbol = order.symbol;
    const curWeight = targetWeights.get(symbol) ?? 0;
    let nextWeight = curWeight;

    if (order.targetWeight !== undefined) {
      nextWeight = order.targetWeight;
    } else if (order.weightDelta !== undefined) {
      nextWeight = curWeight + order.weightDelta;
    } else if (order.qty !== undefined) {
      const curPos = current.positions[symbol];
      const price = curPos?.avgCost ?? 1.0;
      const deltaWeight = (order.qty * price) / (current.equity || 1.0);
      nextWeight = order.side === "buy" ? curWeight + deltaWeight : Math.max(0, curWeight - deltaWeight);
    }

    if (nextWeight <= 1e-10) {
      targetWeights.delete(symbol);
    } else {
      targetWeights.set(symbol, nextWeight);
    }
  }

  // Build projected positions
  projected.positions = {};
  for (const [symbol, weight] of targetWeights.entries()) {
    const curPos = current.positions[symbol];
    projected.positions[symbol] = {
      symbol,
      qty: curPos ? curPos.qty : 0,
      avgCost: curPos ? curPos.avgCost : 1.0,
      marketValue: current.equity * weight,
      weight,
    };
    totalPositionValue += current.equity * weight;
  }

  projected.cash = current.equity - totalPositionValue;
  return projected;
}

export function createRiskContext(
  state: PortfolioSnapshot,
  ctx: { date: string; config: BacktestConfig },
  equityHistory: { date: string; equity: number }[] = [],
  behaviorState?: BehaviorState
): RiskContext {
  const history = [...equityHistory];
  if (history.length === 0 || history[history.length - 1]?.date !== ctx.date) {
    history.push({ date: ctx.date, equity: state.equity });
  }

  return {
    date: ctx.date,
    config: ctx.config,
    equityHistory: history,
    behaviorState,
  };
}
