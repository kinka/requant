export type TradeAction = "BUY" | "SELL" | "HOLD";

export interface TimeWindow {
  startDate: string;
  endDate: string;
}

export interface StrategySignal {
  symbol: string;
  action: TradeAction;
  reason: string;
  confidence: number;
  score: number;
  timestamp: string;
}

export interface RiskDecision {
  ok: boolean;
  blocks: string[];
  warnings: string[];
  hardReject: boolean;
  summary: string;
}

export interface StrategyRule {
  type: "entry" | "exit";
  indicator: string;
  comparison: string;
  value: number;
  valueUnit?: string;
}

export interface StrategyCard {
  id: string;
  name: string;
  symbolUniverse: string[];
  side: TradeAction;
  entryRule: StrategyRule;
  exitRule: StrategyRule;
  position: {
    baseCash: number;
    maxPositionWeight: number;
  };
  risk: {
    stopLossPct: number;
    takeProfitPct: number;
    maxDailyDrawdownPct: number;
    maxSinglePositionWeight: number;
  };
  createdAt: string;
}

export interface BacktestConfig {
  from: string;
  to: string;
  initialCapital: number;
  commissionBps: number;
}

export interface BacktestTrade {
  date: string;
  action: TradeAction;
  symbol: string;
  price: number;
  quantity: number;
  pnl: number;
}

export interface BacktestMetrics {
  totalReturnPct: number;
  annualizedReturnPct: number;
  sharpe: number;
  maxDrawdownPct: number;
  winRatePct: number;
  tradeCount: number;
  finalEquity: number;
}

export interface BacktestResult {
  config: BacktestConfig;
  strategyId: string;
  metrics: BacktestMetrics;
  trades: BacktestTrade[];
  equityCurve: Array<{ date: string; equity: number }>; 
  confidence: {
    sampleSizeLabel: string;
    overfitRisk: "low" | "medium" | "high";
    notes: string[];
  };
}

export interface SymbolPoint {
  date: string;
  symbol: string;
  close: number;
  high?: number;
  low?: number;
  volume?: number;
}

export interface PortfolioState {
  cash: number;
  totalEquity: number;
  positionValue: number;
}

export interface OrderIntent {
  strategyId: string;
  symbol: string;
  action: TradeAction;
  quantity: number;
  price: number;
  notional: number;
  rationale: string;
  exitPlan: {
    stopLossPct: number;
    takeProfitPct: number;
  };
}
