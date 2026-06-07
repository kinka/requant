import type {
  DecisionCard,
  OrderIntent,
  PortfolioSnapshot,
  RiskDecision,
  RiskHook,
  BacktestConfig
} from "../../engine/src/types";

export type RuleLayer = 'account' | 'instrument' | 'portfolio' | 'strategy' | 'behavior';

export interface OrderAmendment {
  symbol: string;
  newTargetWeight?: number;      // 改写目标权重
  drop?: boolean;                // 直接撤销该订单
  reason: string;
}

export interface RuleInput {
  intended: OrderIntent[];       // 本次拟执行订单
  projected: PortfolioSnapshot;  // 假设订单成交后的组合
  current: PortfolioSnapshot;    // 当前组合
  ctx: RiskContext;
}

export interface RuleResult {
  ruleId: string;
  triggered: boolean;
  severity: 'none' | 'caution' | 'block';
  message: string;               // 中文，进决策卡
  amendments?: OrderAmendment[];
  metrics?: Record<string, number>; // 供评分/展示，如 {currentWeight:0.3, limit:0.2}
}

export interface Rule {
  id: string;                    // 唯一，如 'account.maxDrawdown'
  layer: RuleLayer;              // 'account'|'instrument'|'portfolio'|'strategy'|'behavior'
  evaluate(input: RuleInput): RuleResult;
}

export interface BehaviorState {
  consecutiveLosses: number;       // 连续亏损交易计数
  cooldownUntil?: string;          // 冷静期截止日（含），格式 'YYYY-MM-DD'
  recentTrades: { date: string; pnl: number; symbol: string }[]; // 滚动窗口
  lastLossDate?: string;
  plannedTradeCount: number;       // 计划内交易数
  unplannedTradeCount: number;     // 计划外交易数（用户偏离策略）
}

export interface NewsExpectationGap {
  direction: string;
  realizationRisk: string;
  tier: string;
}

export interface RichBacktestConfig extends Omit<BacktestConfig, 'risk'> {
  risk?: any;
}

export interface RiskContext {
  date: string;
  config: RichBacktestConfig;
  equityHistory: { date: string; equity: number }[];
  sectorOf?: (symbol: string) => string | undefined;
  behaviorState?: BehaviorState;
  expectationGap?: (symbol: string) => NewsExpectationGap | undefined;
  getHistoricalBars?: (symbol: string, days: number) => { close: number; high: number; low: number; date: string }[];
}

export interface RiskConfig {
  account?: {
    totalExposureLimit?: number;      // 默认 0.8
    cashFloorLimit?: number;          // 默认 0.2
    maxDrawdownWarn?: number;          // 默认 0.10
    maxDrawdownStop?: number;          // 默认 0.15
    monthlyLossLimit?: number;
  };
  instrument?: {
    maxWeightLimit?: number;          // 默认 0.20
    stopLossPct?: number;             // 止损线，从 DSL 或配置传入，如 0.08
    volatilityLimit?: number;
    liquidityLimit?: number;
  };
  portfolio?: {
    sectorExposureLimit?: number;     // 默认 0.40
    concentrationLimit?: number;
    highVolShareLimit?: number;
  };
  strategy?: {
    maxDrawdownLimit?: number;
    consecutiveLossThreshold?: number; // 默认 5
  };
  behavior?: {
    cooldownDays?: number;             // 默认 5
    consecutiveLossThreshold?: number; // 默认 5 (触发冷静期)
    overtradingThreshold?: number;     // 比如 20天内交易次数上限
    planDeviationThreshold?: number;   // 计划外占比上限
  };
  scoreWeights?: {
    exposure?: number;
    drawdown?: number;
    concentration?: number;
    behavior?: number;
    volatility?: number;
  };
  enabledRules?: string[];             // 不传则全启用
  allowOverride?: boolean;             // 是否允许用户覆盖 block (默认 false)
}
