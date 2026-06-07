import { pctChange, std } from "./series";
import type { EquityPoint, Metrics, TradeRecord } from "./types";

const ZERO_METRICS: Metrics = {
  totalReturn: 0,
  annualReturn: 0,
  maxDrawdown: 0,
  volatility: 0,
  sharpe: 0,
  winRate: 0,
  profitFactor: 0,
  numTrades: 0,
  maxConsecutiveLosses: 0,
};

interface PositionCost {
  qty: number;
  avgCost: number;
}

function round(value: number, digits = 12): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function computeMaxDrawdown(equities: number[]): number {
  let peak = equities[0] ?? 0;
  let maxDrawdown = 0;
  for (const equity of equities) {
    peak = Math.max(peak, equity);
    const drawdown = peak === 0 ? 0 : equity / peak - 1;
    maxDrawdown = Math.min(maxDrawdown, drawdown);
  }
  return round(maxDrawdown);
}

function computeTradePnls(trades: TradeRecord[]): number[] {
  const positions = new Map<string, PositionCost>();
  const pnls: number[] = [];

  for (const trade of trades) {
    const current = positions.get(trade.symbol) ?? { qty: 0, avgCost: 0 };
    if (trade.side === "buy") {
      const buyCost = trade.gross + trade.totalCost;
      const nextQty = current.qty + trade.qty;
      const nextAvgCost = nextQty === 0 ? 0 : (current.avgCost * current.qty + buyCost) / nextQty;
      positions.set(trade.symbol, { qty: nextQty, avgCost: nextAvgCost });
    } else {
      const sellQty = trade.qty;
      const proceeds = trade.gross - trade.totalCost;
      const costBasis = current.avgCost * sellQty;
      pnls.push(round(proceeds - costBasis));
      const nextQty = Math.max(0, current.qty - sellQty);
      if (nextQty === 0) {
        positions.delete(trade.symbol);
      } else {
        positions.set(trade.symbol, { qty: nextQty, avgCost: current.avgCost });
      }
    }
  }

  return pnls;
}

function maxConsecutiveLosses(pnls: number[]): number {
  let current = 0;
  let maxLosses = 0;
  for (const pnl of pnls) {
    if (pnl < 0) {
      current += 1;
      maxLosses = Math.max(maxLosses, current);
    } else {
      current = 0;
    }
  }
  return maxLosses;
}

export function computeMetrics(
  equityCurve: EquityPoint[],
  trades: TradeRecord[] = [],
  tradingDaysPerYear = 252,
): Metrics {
  if (equityCurve.length === 0) {
    return { ...ZERO_METRICS };
  }

  const equities = equityCurve.map((point) => point.equity);
  const first = equities[0]!;
  const last = equities[equities.length - 1]!;
  const returns = pctChange(equities).slice(1).filter(Number.isFinite);
  const totalReturn = first === 0 ? 0 : last / first - 1;
  const annualReturn =
    first === 0 || returns.length === 0 ? 0 : (1 + totalReturn) ** (tradingDaysPerYear / returns.length) - 1;
  const volatility = returns.length === 0 ? 0 : std(returns) * Math.sqrt(tradingDaysPerYear);
  const sharpe = volatility === 0 ? 0 : annualReturn / volatility;

  const pnls = computeTradePnls(trades);
  const wins = pnls.filter((pnl) => pnl > 0);
  const losses = pnls.filter((pnl) => pnl < 0);
  const grossProfit = wins.reduce((sum, pnl) => sum + pnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, pnl) => sum + pnl, 0));
  const profitFactor = grossLoss === 0 ? (grossProfit > 0 ? Number.POSITIVE_INFINITY : 0) : grossProfit / grossLoss;

  return {
    totalReturn: round(totalReturn),
    annualReturn: round(annualReturn),
    maxDrawdown: computeMaxDrawdown(equities),
    volatility: round(volatility),
    sharpe: round(sharpe),
    winRate: pnls.length === 0 ? 0 : round(wins.length / pnls.length),
    profitFactor: round(profitFactor),
    numTrades: trades.length,
    maxConsecutiveLosses: maxConsecutiveLosses(pnls),
  };
}
