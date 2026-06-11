import type { Bar } from "../../../engine/src/types";
import type { Cadence, DimensionGap, DimensionId, RawNewsItem, ReportedFinancials } from "../types";

export interface NewsSource {
  // 拉取某时间窗内、可选限定标的的资讯。拉取式，分页由实现内部处理。
  fetchNews(opts: { from: string; to: string; symbols?: string[] }): Promise<RawNewsItem[]>;
}

export interface DimensionSource {
  readonly dimension: DimensionId;
  readonly cadence: Cadence;
  compute(symbol: string, asOf: string, ctx: NewsContext): Promise<DimensionGap | null>;
}

export interface NewsContext {
  bars(symbol: string, lookback?: number): Bar[];
  benchmark?(symbol: string, asOf: string): number | undefined;
  fundFlow?(symbol: string, asOf: string): Promise<FundFlowData | null>;
  analystSnapshot?(symbol: string, asOf: string): Promise<AnalystData | null>;
  financials?: FinancialsSource;
  consensus?: ExpectationSource;
}

export interface FundFlowData {
  northbound?: number;
  bigOrderNet?: number;
  lhbNet?: number;
  turnover?: number;
}

export interface AnalystData {
  ratingTrend?: 'up' | 'down' | 'flat';
  targetPriceChange?: number;
  revisionCount30d?: number;
}

export interface FinancialsSource {
  // 某标的某报告期的实际财报 + 业绩预告区间（L2 用）
  getReported(symbol: string, period: string): Promise<ReportedFinancials | null>;
  getGuidance(symbol: string, period: string):
    Promise<{ low?: number; high?: number; metric: 'netProfit'|'revenue' } | null>;
  getYearAgo(symbol: string, period: string): Promise<ReportedFinancials | null>;
}

export interface ExpectationSource {
  // 分析师一致预期（L3）。无则返回 null → 引擎降级。
  getConsensus(symbol: string, metric: 'revenue'|'netProfit'|'eps', asOf: string):
    Promise<{ value: number; analystCount: number } | null>;
}
