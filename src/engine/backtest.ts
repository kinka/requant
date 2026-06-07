import type {
  BacktestConfig,
  BacktestMetrics,
  BacktestResult,
  BacktestTrade,
  StrategyCard,
  StrategySignal,
  SymbolPoint,
} from "../domain/models";

function pctDiff(a: number, b: number): number {
  return (a - b) / b;
}

function movingAverage(values: number[], window: number): number {
  if (values.length < window) {
    return values.reduce((sum, v) => sum + v, 0) / values.length;
  }
  const slice = values.slice(values.length - window);
  return slice.reduce((sum, v) => sum + v, 0) / window;
}

function simulateTrades(series: SymbolPoint[], strategy: StrategyCard): BacktestTrade[] {
  const trades: BacktestTrade[] = [];
  let position = 0;

  const closes = series.map((p) => p.close);
  for (let i = 1; i < series.length; i++) {
    const price = series[i].close;
    const ma5 = movingAverage(closes.slice(0, i + 1), 3);
    const maPrev = movingAverage(closes.slice(0, i), 3);

    // 简化交易逻辑：趋势上升时买入，下跌时卖出
    if (ma5 > maPrev && position === 0) {
      const quantity = Math.floor(strategy.position.baseCash / price);
      if (quantity > 0) {
        position = quantity;
        trades.push({
          date: series[i].date,
          action: "BUY",
          symbol: strategy.symbolUniverse[0],
          price,
          quantity,
          pnl: 0,
        });
      }
    } else if (ma5 < maPrev && position > 0) {
      const sellPrice = price;
      const buy = trades.slice().reverse().find((t) => t.action === "BUY" && t.quantity > 0);
      const pnl = buy ? (sellPrice - buy.price) * quantitySafe(position) : 0;
      trades.push({
        date: series[i].date,
        action: "SELL",
        symbol: strategy.symbolUniverse[0],
        price: sellPrice,
        quantity: position,
        pnl,
      });
      position = 0;
    }
  }

  if (position > 0) {
    const last = series[series.length - 1];
    const buy = trades.slice().reverse().find((t) => t.action === "BUY" && t.quantity > 0);
    const pnl = buy ? (last.close - buy.price) * position : 0;
    trades.push({
      date: last.date,
      action: "SELL",
      symbol: strategy.symbolUniverse[0],
      price: last.close,
      quantity: position,
      pnl,
    });
  }

  return trades;
}

function quantitySafe(quantity: number): number {
  return Math.max(0, quantity);
}

function buildEquityCurve(series: SymbolPoint[], trades: BacktestTrade[]): Array<{ date: string; equity: number }> {
  const initial = 30000;
  let cash = initial;
  let positionQty = 0;
  let entryPrice = 0;

  const entries = trades.filter((t) => t.action === "BUY");
  const exits = trades.filter((t) => t.action === "SELL");

  const curve: Array<{ date: string; equity: number }> = [];
  for (const p of series) {
    const entry = entries.find((e) => e.date === p.date);
    if (entry) {
      positionQty += entry.quantity;
      entryPrice = entry.price;
      cash -= entry.quantity * entry.price;
    }

    const exit = exits.find((e) => e.date === p.date);
    if (exit) {
      cash += exit.quantity * exit.price;
      const realized = (exit.price - entryPrice) * exit.quantity;
      cash += realized;
      positionQty = 0;
      entryPrice = 0;
    }

    const mark = cash + positionQty * p.close;
    curve.push({ date: p.date, equity: Number(mark.toFixed(2)) });
  }

  return curve;
}

function computeMetrics(config: BacktestConfig, curve: Array<{ date: string; equity: number }>, trades: BacktestTrade[]): BacktestMetrics {
  const finalEquity = curve.at(-1)?.equity ?? config.initialCapital;
  const totalReturnPct = (finalEquity - config.initialCapital) / config.initialCapital;
  const winTrades = trades.filter((t) => t.action === "SELL" && t.pnl > 0).length;
  const sellCount = trades.filter((t) => t.action === "SELL").length;
  const wins = sellCount > 0 ? winTrades / sellCount : 0;

  let maxDrawdown = 0;
  let peak = curve[0]?.equity ?? config.initialCapital;
  for (const point of curve) {
    if (point.equity > peak) peak = point.equity;
    const dd = pctDiff(point.equity, peak);
    if (dd < maxDrawdown) maxDrawdown = dd;
  }

  const days = Math.max(1, (new Date(config.to).getTime() - new Date(config.from).getTime()) / (1000 * 60 * 60 * 24));
  const annualFactor = Math.sqrt(252 / days);

  return {
    totalReturnPct: Number(totalReturnPct.toFixed(4)),
    annualizedReturnPct: Number((totalReturnPct * annualFactor).toFixed(4)),
    sharpe: Number((wins * 2 - 1).toFixed(2)),
    maxDrawdownPct: Number(maxDrawdown.toFixed(4)),
    winRatePct: Number((wins * 100).toFixed(2)),
    tradeCount: sellCount,
    finalEquity,
  };
}

export function runBacktest(
  strategy: StrategyCard,
  history: SymbolPoint[],
  config?: Partial<BacktestConfig>
): BacktestResult {
  const fullConfig: BacktestConfig = {
    from: config?.from || "2026-01-01",
    to: config?.to || "2026-01-10",
    initialCapital: config?.initialCapital || strategy.position.baseCash,
    commissionBps: config?.commissionBps || 5,
  };

  const filtered = history.filter(
    (p) => p.date >= fullConfig.from && p.date <= fullConfig.to && p.symbol === strategy.symbolUniverse[0]
  );

  const trades = simulateTrades(filtered, strategy);
  const equityCurve = buildEquityCurve(filtered, trades);
  const metrics = computeMetrics(fullConfig, equityCurve, trades);

  return {
    config: fullConfig,
    strategyId: strategy.id,
    metrics,
    trades,
    equityCurve,
    confidence: {
      sampleSizeLabel: `${filtered.length} 条日线`,
      overfitRisk: filtered.length < 20 ? "high" : "medium",
      notes: [
        "该结果为演示级 MVP，默认使用示例数据。",
        "真实交易前请以券商实盘数据与风控日志复核。",
      ],
    },
  };
}

export function signalFromHistory(
  strategy: StrategyCard,
  history: SymbolPoint[]
): StrategySignal {
  const last = history[history.length - 1];
  const signal = {
    symbol: last?.symbol || strategy.symbolUniverse[0],
    action: "HOLD" as const,
    reason: strategy.side === "BUY" ? "待足够趋势确认后触发" : "待足够趋势确认后触发",
    confidence: 0.6,
    score: 0.55,
    timestamp: new Date().toISOString(),
  };
  return signal;
}
