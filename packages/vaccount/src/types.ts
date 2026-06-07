import type { PortfolioSnapshot, OrderIntent, RiskDecision, DecisionCard } from "../../engine/src/types";

export interface VirtualAccount {
  id: string;
  name: string;
  strategyId: string;            // 用户自建策略 ID（DSL 来源）
  strategySource: 'self_built';  // PRD：唯一策略源，模板改造后也归 self_built
  createdAt: string;             // 创建日（交易日）
  initialCash: number;
  // 当前虚拟态
  state: PortfolioSnapshot;      // 复用 engine 类型
  equityCurve: { date: string; equity: number; drawdown: number }[];
  lastAdvancedDate: string;      // 已推进到的交易日
  status: 'active' | 'paused' | 'stopped';
  // 执行通道（MVP 固定）
  executionChannel: 'broker_confirm' | 'export';
}

// 某交易日的调仓建议（来自 advance）
export interface Suggestion {
  accountId: string;
  date: string;
  intendedOrders: OrderIntent[];      // 策略原始意图
  riskDecision: RiskDecision;          // 经风控（含改写/阻止）
  decisionCards: DecisionCard[];
  newsBasis?: NewsBasisRef[];          // 相关资讯/预期差依据（可选）
  status: 'pending' | 'confirmed' | 'skipped';
}

export interface NewsBasisRef {
  symbol: string;
  summary: string;                     // 来自 news 包的简述（已结构化，非新生成）
  expectationGap?: { direction: string; realizationRisk: string; tier: string };
}

// 订单草稿（一键确认下单的产物，绝不自动执行）
export interface OrderDraft {
  accountId: string;
  date: string;
  orders: {
    symbol: string;
    side: 'buy' | 'sell';
    qty: number;                       // 已按整手 A 股整百取整
    estPrice: number;                  // 价格估算（当日参考价）
    estCost: number;                   // 费用估算（佣金+滑点+印花税）
    weightBefore: number;
    weightAfter: number;
    reason: string;
  }[];
  passedRiskCheck: boolean;            // 必须 true 才允许导出/进券商确认
  blockedReasons?: string[];           // 若有被风控阻止的订单
}

// 真实成交录入
export interface RealFill {
  accountId: string;
  date: string;
  symbol: string;
  side: 'buy' | 'sell';
  qty: number;
  price: number;                       // 实际成交价
}

// 真实账户 vs 虚拟账户偏离（场景 6）
export interface Deviation {
  accountId: string;
  date: string;
  holdingOverlap: number;              // 持仓重合度 0–1
  weightDeviation: number;             // 单票权重偏离汇总（L1 距离）
  exposureDeviation: number;           // 总仓位偏离
  returnDeviation: number;             // 累计收益偏离
  drawdownDeviation: number;
  topContributors: { symbol: string; reason: string; magnitude: number }[];
  recommendation: 'aligned' | 'rebalance' | 'accept' | 'stop';
  rationale: string;
}
