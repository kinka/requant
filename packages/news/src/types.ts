// ---- 原始资讯（adapter 产出，对照券商资讯页通用字段）----
export interface RawNewsItem {
  id: string;
  title: string;
  publishTime: string;          // ISO 'YYYY-MM-DDTHH:mm:ssZ'
  type: NewsType;
  symbols: string[];            // 关联股票/标的代码
  source: string;               // 来源（券商/机构/交易所）
  body?: string;                // 正文（LLM 摘要用，不产信号）
  // 可选结构化字段（adapter 能给就给）
  ratingChange?: 'up' | 'down' | 'maintain';
  targetPrice?: number;
  // 财报/预告类附带的数值（若 adapter 提供）
  reported?: ReportedFinancials;
  raw?: unknown;                // adapter 原始负载，便于排查
}

export type NewsType =
  | 'announcement'   // 公告（回购/减持/增持/并购/停复牌/问询）
  | 'earnings'       // 财报
  | 'guidance'       // 业绩预告
  | 'report'         // 研报/机构观点
  | 'rating'         // 评级变化
  | 'policy'         // 政策/行业
  | 'abnormal'       // 异动/龙虎榜/资金流
  | 'sentiment';     // 舆情/新闻

export interface ReportedFinancials {
  period: string;               // 报告期 'YYYYQn' 或 'YYYY'
  revenue?: number;
  netProfit?: number;
  eps?: number;
  // 同比/环比（若直接提供）
  yoyNetProfit?: number;
}

// ---- 结构化资讯（structure.ts 产出，规则驱动）----
export interface StructuredNews {
  raw: RawNewsItem;
  eventType: NewsType;
  symbols: string[];
  direction: 'positive' | 'negative' | 'neutral' | 'uncertain';
  importance: number;           // 0–1，规则打分
  sentiment: number;            // -1–1，规则/词典，非 LLM
  freshness: number;            // 0–1，越新越高
  triggersRiskRule?: string[];  // 命中的风控规则 id（如减持→过滤）
  eligibleForEventBacktest: boolean;
}

// ---- 预期差结果（analyzer 产出）----
export interface ExpectationGap {
  symbol: string;
  asOf: string;                 // 计算基准日（披露日）
  metric: 'revenue' | 'netProfit' | 'eps' | 'priceImplied';
  actual?: number;              // 实际值（L2/L3）
  expected?: number;            // 预期值
  gapAbs?: number;              // 实际 - 预期
  gapRel?: number;              // (实际 - 预期)/|预期|
  direction: 'bigBeat' | 'beat' | 'inline' | 'miss' | 'bigMiss';
  preRunup: number;             // 事件前 N 日涨幅（预期热度代理）
  preRunupRelative?: number;    // 相对行业/基准的超额涨幅
  realizationRisk: 'high' | 'medium' | 'low'; // 预期兑现风险
  tier: 'L1' | 'L2' | 'L3';
  confidence: number;           // 0–1
  explanation?: string;         // LLM 填，可空
}
