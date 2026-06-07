import { fill as brokerFill } from "./broker";
import { buildIndicatorStore } from "./indicators";
import { computeMetrics } from "./metrics";
import { applyFill, createPortfolio, markToMarket } from "./portfolio";
import { defaultRiskHook } from "./risk-hooks";
import { slice as sliceCalendar } from "./calendar";
import type {
  BacktestConfig,
  BacktestResult,
  Bar,
  DataSet,
  DecisionCard,
  EquityPoint,
  IndicatorStore,
  OrderIntent,
  PortfolioSnapshot,
  StrategyFn,
  StrategyOutput,
  TradeRecord,
  RiskHook,
  RiskDecision,
} from "./types";

export interface BacktestStepInput {
  dataset: DataSet;
  strategy: StrategyFn;
  config: BacktestConfig;
  portfolio: PortfolioSnapshot;
  today: string;
  todayIndex: number;
  execDay: string;
  indicatorStore: IndicatorStore;
  peakEquity: number;
}

export interface BacktestStepOutput {
  portfolio: PortfolioSnapshot;
  trades: TradeRecord[];
  decisionCards: DecisionCard[];
  equityPoint: EquityPoint;
  peakEquity: number;
}

function clonePortfolio(portfolio: PortfolioSnapshot): PortfolioSnapshot {
  return {
    date: portfolio.date,
    cash: portfolio.cash,
    equity: portfolio.equity,
    positions: Object.fromEntries(
      Object.entries(portfolio.positions).map(([symbol, position]) => [symbol, { ...position }]),
    ),
  };
}

function valuationPrice(bar: Bar): number {
  return bar.adjClose ?? bar.close;
}

function findBar(dataset: DataSet, symbol: string, date: string): Bar | undefined {
  return dataset.instruments.get(symbol)?.bars.find((bar) => bar.date === date);
}

function executionBar(bar: Bar, executionPrice: BacktestConfig["executionPrice"]): Bar {
  if (executionPrice === "close") {
    const close = valuationPrice(bar);
    return { ...bar, open: close };
  }
  return bar;
}

function history(dataset: DataSet, symbol: string, today: string, lookback?: number): Bar[] {
  const bars = dataset.instruments.get(symbol)?.bars.filter((bar) => bar.date <= today) ?? [];
  return lookback === undefined ? bars : bars.slice(Math.max(0, bars.length - lookback));
}

function indicatorValue(
  dataset: DataSet,
  indicatorStore: IndicatorStore,
  symbol: string,
  name: string,
  today: string,
): number | undefined {
  const bars = dataset.instruments.get(symbol)?.bars;
  if (!bars) {
    return undefined;
  }
  const index = bars.findIndex((bar) => bar.date === today);
  if (index < 0) {
    return undefined;
  }
  return indicatorStore.get(symbol)?.get(name)?.[index];
}

function targetWeightIntents(output: Extract<StrategyOutput, { kind: "targetWeights" }>, state: PortfolioSnapshot): OrderIntent[] {
  const symbols = new Set([...Object.keys(state.positions), ...Object.keys(output.weights)]);
  return [...symbols]
    .sort((left, right) => left.localeCompare(right))
    .flatMap((symbol) => {
      const currentWeight = state.positions[symbol]?.weight ?? 0;
      const targetWeight = output.weights[symbol] ?? 0;
      if (Math.abs(targetWeight - currentWeight) < 1e-10) {
        return [];
      }
      return [
        {
          symbol,
          side: targetWeight > currentWeight ? "buy" : "sell",
          targetWeight,
          reason: "target weight rebalance",
        } satisfies OrderIntent,
      ];
    });
}

function toIntents(output: StrategyOutput, state: PortfolioSnapshot): OrderIntent[] {
  if (output.kind === "orders") {
    return [...output.orders].sort((left, right) => left.symbol.localeCompare(right.symbol));
  }
  return targetWeightIntents(output, state);
}

function orderToAbsoluteQty(
  order: OrderIntent,
  state: PortfolioSnapshot,
  execBars: Map<string, Bar>,
): OrderIntent | undefined {
  if (order.qty !== undefined) {
    return order.qty > 0 ? { ...order } : undefined;
  }
  const bar = execBars.get(order.symbol);
  if (!bar || bar.open <= 0) {
    return undefined;
  }
  const currentQty = state.positions[order.symbol]?.qty ?? 0;
  const currentValueAtExecution = currentQty * bar.open;
  const currentWeightAtExecution = state.equity === 0 ? 0 : currentValueAtExecution / state.equity;
  const targetWeight = order.targetWeight ?? currentWeightAtExecution + (order.weightDelta ?? 0);
  const desiredValue = state.equity * targetWeight;
  const deltaValue = desiredValue - currentValueAtExecution;
  if (Math.abs(deltaValue) < 1e-8) {
    return undefined;
  }
  return {
    ...order,
    side: deltaValue > 0 ? "buy" : "sell",
    qty: Math.abs(deltaValue) / bar.open,
  };
}

function executionSort(left: OrderIntent, right: OrderIntent): number {
  if (left.side !== right.side) {
    return left.side === "sell" ? -1 : 1;
  }
  return left.symbol.localeCompare(right.symbol);
}

function markPrices(dataset: DataSet, execDay: string): Record<string, number> {
  const prices: Record<string, number> = {};
  for (const [symbol, instrument] of dataset.instruments) {
    const bar = instrument.bars.find((item) => item.date === execDay);
    if (bar) {
      prices[symbol] = valuationPrice(bar);
    }
  }
  return prices;
}

export interface DayStepInput {
  date: string;
  index: number;
  dataset: DataSet;
  state: PortfolioSnapshot;       // 当日开始时的组合
  strategy: StrategyFn;
  risk: RiskHook;
  config: BacktestConfig;
}

export interface DayStepOutput {
  intendedOrders: OrderIntent[];
  riskDecision: RiskDecision;
  fills: TradeRecord[];
  nextState: PortfolioSnapshot;   // 推进后组合（执行价按 config，回测 t+1 open）
  decisionCards: DecisionCard[];
  equityPoint: { date: string; equity: number; drawdown: number };
  peakEquity: number;
}

export function step(input: DayStepInput, indicatorStore?: IndicatorStore, peakEquity?: number): DayStepOutput {
  const { dataset, strategy, config, state, date, index, risk } = input;
  
  const executionPrice = config.executionPrice ?? "nextOpen";
  const execDay = executionPrice === "close"
    ? date
    : dataset.tradingDays[index + 1];
    
  if (!execDay) {
    throw new Error(`Execution day not found for date ${date} at index ${index}`);
  }

  const execBars = new Map<string, Bar>();
  for (const [symbol] of dataset.instruments) {
    const bar = findBar(dataset, symbol, execDay);
    if (bar) {
      execBars.set(symbol, executionBar(bar, executionPrice));
    }
  }

  const indStore = indicatorStore ?? buildIndicatorStore(dataset.instruments, config.indicators ?? []);

  const context = {
    today: date,
    index,
    history: (symbol: string, lookback?: number) => history(dataset, symbol, date, lookback),
    indicator: (symbol: string, name: string) => indicatorValue(dataset, indStore, symbol, name, date),
    portfolio: clonePortfolio(state),
    params: config.params ?? {},
  };
  
  const intended = toIntents(strategy(context), state);
  const activeRisk = risk ?? config.risk ?? defaultRiskHook;
  const riskDecision = activeRisk.check(intended, clonePortfolio(state), { date, config });
  const approved = riskDecision.approved
    .map((order: OrderIntent) => orderToAbsoluteQty(order, state, execBars))
    .filter((order: any): order is OrderIntent => !!order)
    .sort(executionSort);

  let nextPortfolio = state;
  const trades: TradeRecord[] = [];
  for (const order of approved) {
    const bar = execBars.get(order.symbol);
    if (!bar) {
      continue;
    }
    const trade = brokerFill(order, bar, config.cost);
    if (trade.qty === 0) {
      continue;
    }
    trades.push(trade);
    nextPortfolio = applyFill(nextPortfolio, trade);
  }

  nextPortfolio = markToMarket(nextPortfolio, execDay, markPrices(dataset, execDay));
  const currentPeakEquity = Math.max(peakEquity ?? state.equity, nextPortfolio.equity);
  const equityPoint = {
    date: execDay,
    equity: nextPortfolio.equity,
    drawdown: currentPeakEquity === 0 ? 0 : nextPortfolio.equity / currentPeakEquity - 1,
  };

  return {
    intendedOrders: intended,
    riskDecision,
    fills: trades,
    nextState: nextPortfolio,
    decisionCards:
      riskDecision.level === "pass" && riskDecision.rejected.length === 0 ? [] : [riskDecision.card],
    equityPoint,
    peakEquity: currentPeakEquity,
  };
}

export function runBacktest(dataset: DataSet, strategy: StrategyFn, config: BacktestConfig): BacktestResult {
  const tradingDays = sliceCalendar(dataset.tradingDays, config.startDate, config.endDate);
  if (tradingDays.length === 0) {
    return { equityCurve: [], trades: [], metrics: computeMetrics([]), decisionCards: [] };
  }

  const indicatorStore = buildIndicatorStore(dataset.instruments, config.indicators ?? []);
  const executionPrice = config.executionPrice ?? "nextOpen";
  let portfolio = createPortfolio(tradingDays[0]!, config.initialCash);
  let peakEquity = portfolio.equity;
  const equityCurve: EquityPoint[] = [];
  const trades: TradeRecord[] = [];
  const decisionCards: DecisionCard[] = [];
  const lastSignalIndex = executionPrice === "close" ? tradingDays.length - 1 : tradingDays.length - 2;

  for (let index = 0; index <= lastSignalIndex; index += 1) {
    const today = tradingDays[index]!;
    const result = step({
      date: today,
      index,
      dataset,
      state: portfolio,
      strategy,
      risk: config.risk ?? defaultRiskHook,
      config: { ...config, executionPrice },
    }, indicatorStore, peakEquity);
    portfolio = result.nextState;
    peakEquity = result.peakEquity;
    equityCurve.push(result.equityPoint);
    trades.push(...result.fills);
    decisionCards.push(...result.decisionCards);
  }

  return {
    equityCurve,
    trades,
    metrics: computeMetrics(equityCurve, trades),
    decisionCards,
  };
}
