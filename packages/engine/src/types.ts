export interface Bar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  adjClose?: number;
  _filled?: boolean;
}

export interface Instrument {
  symbol: string;
  bars: Bar[];
}

export interface DataSet {
  instruments: Map<string, Instrument>;
  tradingDays: string[];
}

export interface StrategyContext {
  today: string;
  index: number;
  history(symbol: string, lookback?: number): Bar[];
  indicator(symbol: string, name: string): number | undefined;
  expectationGap?: (symbol: string) => unknown;
  portfolio: PortfolioSnapshot;
  params: Record<string, unknown>;
}

export type StrategyOutput =
  | { kind: "targetWeights"; weights: Record<string, number> }
  | { kind: "orders"; orders: OrderIntent[] };

export interface OrderIntent {
  symbol: string;
  side: "buy" | "sell";
  qty?: number;
  weightDelta?: number;
  targetWeight?: number;
  reason?: string;
}

export type StrategyFn = (ctx: StrategyContext) => StrategyOutput;

export interface PortfolioSnapshot {
  date: string;
  cash: number;
  equity: number;
  positions: Record<string, Position>;
}

export interface Position {
  symbol: string;
  qty: number;
  avgCost: number;
  marketValue: number;
  weight: number;
}

export interface CostModel {
  commissionRate: number;
  minCommission: number;
  slippageBps: number;
  stampDutyRate?: number;
}

export interface BacktestConfig {
  initialCash: number;
  cost: CostModel;
  risk?: RiskHook;
  executionPrice?: "nextOpen" | "close";
  startDate?: string;
  endDate?: string;
  params?: Record<string, unknown>;
  indicators?: IndicatorSpec[];
}

export interface BacktestResult {
  equityCurve: EquityPoint[];
  trades: TradeRecord[];
  metrics: Metrics;
  decisionCards: DecisionCard[];
}

export interface EquityPoint {
  date: string;
  equity: number;
  drawdown: number;
}

export interface Metrics {
  totalReturn: number;
  annualReturn: number;
  maxDrawdown: number;
  volatility: number;
  sharpe: number;
  winRate: number;
  profitFactor: number;
  numTrades: number;
  maxConsecutiveLosses: number;
}

export interface TradeRecord {
  date: string;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  gross: number;
  commission: number;
  stampDuty: number;
  slippage: number;
  totalCost: number;
  cashDelta: number;
  reason?: string;
  intended?: OrderIntent;
}

export interface RiskHook {
  check(
    intended: OrderIntent[],
    state: PortfolioSnapshot,
    ctx: { date: string; config: BacktestConfig },
  ): RiskDecision;
}

export interface RiskDecision {
  approved: OrderIntent[];
  rejected: { order: OrderIntent; rule: string; reason: string }[];
  level: "pass" | "caution" | "block";
  card: DecisionCard;
}

export interface DecisionCard {
  date: string;
  symbol: string;
  action: string;
  reason: string;
  intendedWeight?: number;
  resultingWeight?: number;
  worstCaseLoss?: number;
  violatedRules: string[];
  verdict: "allow" | "caution" | "block";
}

export type IndicatorType = "sma" | "ema" | "rsi" | "atr" | "rollingReturn" | "price";

export interface IndicatorSpec {
  type: IndicatorType;
  period?: number;
  name?: string;
}

export type IndicatorSeries = Array<number | undefined>;
export type IndicatorStore = Map<string, Map<string, IndicatorSeries>>;
