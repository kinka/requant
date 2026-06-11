import type { Bar } from "../../../engine/src/types";
import type { NewsSource, FinancialsSource, ExpectationSource, FundFlowData, AnalystData, NewsContext } from "./interfaces";
import type { RawNewsItem, ReportedFinancials } from "../types";

export interface MockSourceFixtures {
  news?: RawNewsItem[];
  bars?: Record<string, Bar[]>;
  fundFlow?: Record<string, FundFlowData>;
  analyst?: Record<string, AnalystData>;
  reported?: Record<string, ReportedFinancials>;
  guidance?: Record<string, { low?: number; high?: number; metric: 'netProfit' | 'revenue' }>;
  yearAgo?: Record<string, ReportedFinancials>;
  consensus?: Record<string, { value: number; analystCount: number }>;
  benchmark?: Record<string, number>;
}

export class MockSource implements NewsSource {
  private news: RawNewsItem[];
  private barsBySymbol: Record<string, Bar[]>;
  private fundFlowStore: Record<string, FundFlowData>;
  private analystStore: Record<string, AnalystData>;
  private benchmarkStore: Record<string, number>;
  readonly financials: MockFinancialsSource;
  readonly consensus: MockExpectationSource;

  constructor(fixtures?: MockSourceFixtures) {
    const useDefaults = fixtures === undefined;
    const data = fixtures ?? {};
    this.news = data.news ?? (useDefaults ? defaultMockNews() : []);
    this.barsBySymbol = data.bars ?? {};
    this.fundFlowStore = data.fundFlow ?? {};
    this.analystStore = data.analyst ?? {};
    this.benchmarkStore = data.benchmark ?? {};
    this.financials = new MockFinancialsSource({
      reported: data.reported,
      guidance: data.guidance,
      yearAgo: data.yearAgo,
    }, useDefaults);
    this.consensus = new MockExpectationSource(data.consensus, useDefaults);
  }

  async fetchNews(opts: { from: string; to: string; symbols?: string[] }): Promise<RawNewsItem[]> {
    return this.news.filter((item) => {
      const inTimeRange = item.publishTime >= opts.from && item.publishTime <= opts.to;
      if (!inTimeRange) return false;
      if (opts.symbols?.length) {
        return item.symbols.some((symbol) => opts.symbols!.includes(symbol));
      }
      return true;
    });
  }

  toContext(asOf: string): NewsContext {
    return {
      bars: (symbol: string, lookback?: number) => {
        const bars = (this.barsBySymbol[symbol] ?? []).filter((bar) => bar.date <= asOf);
        return lookback === undefined ? bars : bars.slice(Math.max(0, bars.length - lookback));
      },
      benchmark: (symbol: string, date: string) => this.benchmarkStore[`${symbol}:${date}`] ?? this.benchmarkStore[date],
      fundFlow: async (symbol: string, date: string) => this.fundFlowStore[`${symbol}:${date}`] ?? null,
      analystSnapshot: async (symbol: string, date: string) => this.analystStore[`${symbol}:${date}`] ?? null,
      financials: this.financials,
      consensus: this.consensus,
    };
  }
}

function defaultMockNews(): RawNewsItem[] {
  return [
    {
      id: "news_001",
      title: "ETF_A (600001): 2025年第二季度净利润同比增28%",
      publishTime: "2025-08-20T09:30:00Z",
      type: "earnings",
      symbols: ["ETF_A"],
      source: "交易所公告",
      reported: {
        period: "2025Q2",
        netProfit: 28000000,
      },
    },
    {
      id: "news_002",
      title: "ETF_B (600002): 控股股东拟减持不超过3%股份",
      publishTime: "2025-08-21T16:00:00Z",
      type: "announcement",
      symbols: ["ETF_B"],
      source: "交易所公告",
      body: "公司控股股东拟在未来6个月内通过集中竞价及大宗交易方式减持不超过3%的公司股份。",
    },
    {
      id: "news_003",
      title: "ETF_C (600003): 上修2025年上半年业绩预告",
      publishTime: "2025-07-15T08:00:00Z",
      type: "guidance",
      symbols: ["ETF_C"],
      source: "证券时报",
      reported: {
        period: "2025Q2",
        netProfit: 15000000,
      },
    },
    {
      id: "news_004",
      title: "ETF_D (600004): 收到监管问询函",
      publishTime: "2025-08-22T18:30:00Z",
      type: "announcement",
      symbols: ["ETF_D"],
      source: "交易所公告",
      body: "因公司涉嫌信息披露违法违规，收到交易所下发的问询函。",
    },
    {
      id: "news_005",
      title: "ETF_E (600005): 2025Q2净利润大跌 业绩不及预期",
      publishTime: "2025-08-20T17:00:00Z",
      type: "earnings",
      symbols: ["ETF_E"],
      source: "券报资讯",
      reported: {
        period: "2025Q2",
        netProfit: 8000000,
      },
    },
  ];
}

export class MockNewsSource implements NewsSource {
  private items: RawNewsItem[] = [];

  constructor(initialItems?: RawNewsItem[]) {
    if (initialItems) {
      this.items = initialItems;
    } else {
      // Default mock items for various scenarios
      this.items = [
        {
          id: "news_001",
          title: "ETF_A (600001): 2025年第二季度净利润同比增28%",
          publishTime: "2025-08-20T09:30:00Z",
          type: "earnings",
          symbols: ["ETF_A"],
          source: "交易所公告",
          reported: {
            period: "2025Q2",
            netProfit: 28000000, // actual value
          }
        },
        {
          id: "news_002",
          title: "ETF_B (600002): 控股股东拟减持不超过3%股份",
          publishTime: "2025-08-21T16:00:00Z",
          type: "announcement",
          symbols: ["ETF_B"],
          source: "交易所公告",
          body: "公司控股股东拟在未来6个月内通过集中竞价及大宗交易方式减持不超过3%的公司股份。"
        },
        {
          id: "news_003",
          title: "ETF_C (600003): 上修2025年上半年业绩预告",
          publishTime: "2025-07-15T08:00:00Z",
          type: "guidance",
          symbols: ["ETF_C"],
          source: "证券时报",
          reported: {
            period: "2025Q2",
            netProfit: 15000000,
          }
        },
        {
          id: "news_004",
          title: "ETF_D (600004): 收到监管问询函",
          publishTime: "2025-08-22T18:30:00Z",
          type: "announcement",
          symbols: ["ETF_D"],
          source: "交易所公告",
          body: "因公司涉嫌信息披露违法违规，收到交易所下发的问询函。"
        },
        {
          id: "news_005",
          title: "ETF_E (600005): 2025Q2净利润大跌 业绩不及预期",
          publishTime: "2025-08-20T17:00:00Z",
          type: "earnings",
          symbols: ["ETF_E"],
          source: "券报资讯",
          reported: {
            period: "2025Q2",
            netProfit: 8000000,
          }
        }
      ];
    }
  }

  async fetchNews(opts: { from: string; to: string; symbols?: string[] }): Promise<RawNewsItem[]> {
    return this.items.filter(item => {
      const time = item.publishTime;
      const inTimeRange = time >= opts.from && time <= opts.to;
      if (!inTimeRange) return false;
      if (opts.symbols && opts.symbols.length > 0) {
        return item.symbols.some(s => opts.symbols!.includes(s));
      }
      return true;
    });
  }
}

export class MockFinancialsSource implements FinancialsSource {
  private reportedStore = new Map<string, ReportedFinancials>();
  private guidanceStore = new Map<string, { low?: number; high?: number; metric: 'netProfit'|'revenue' }>();
  private yearAgoStore = new Map<string, ReportedFinancials>();

  constructor(fixtures?: {
    reported?: Record<string, ReportedFinancials>;
    guidance?: Record<string, { low?: number; high?: number; metric: 'netProfit' | 'revenue' }>;
    yearAgo?: Record<string, ReportedFinancials>;
  }, includeDefaults = true) {
    // PRD 6.6 setup: ETF_A (reported: 0.28 vs consensus 0.35)
    // In our mock, let's store reported growth ratios or absolute values.
    // L2 compares actual versus yearAgo (historical).
    // Let's set some default historical financials.
    if (includeDefaults) {
      this.reportedStore.set("ETF_A:2025Q2", { period: "2025Q2", netProfit: 28000000 });
      this.yearAgoStore.set("ETF_A:2025Q2", { period: "2024Q2", netProfit: 21875000 }); // YoY = (28000000 - 21875000)/21875000 = 28%
      
      // ETF_C: Q2 guidance上修
      this.guidanceStore.set("ETF_C:2025Q2", { low: 14000000, high: 16000000, metric: 'netProfit' });
      this.reportedStore.set("ETF_C:2025Q2", { period: "2025Q2", netProfit: 15000000 }); // Middle of guidance
      this.yearAgoStore.set("ETF_C:2025Q2", { period: "2024Q2", netProfit: 12000000 });

      // ETF_E: Earnings big miss
      this.reportedStore.set("ETF_E:2025Q2", { period: "2025Q2", netProfit: 8000000 });
      this.yearAgoStore.set("ETF_E:2025Q2", { period: "2024Q2", netProfit: 10000000 }); // -20% YoY
    }

    for (const [key, value] of Object.entries(fixtures?.reported ?? {})) {
      this.reportedStore.set(key, value);
    }
    for (const [key, value] of Object.entries(fixtures?.guidance ?? {})) {
      this.guidanceStore.set(key, value);
    }
    for (const [key, value] of Object.entries(fixtures?.yearAgo ?? {})) {
      this.yearAgoStore.set(key, value);
    }
  }

  async getReported(symbol: string, period: string): Promise<ReportedFinancials | null> {
    return this.reportedStore.get(`${symbol}:${period}`) || null;
  }

  async getGuidance(symbol: string, period: string): Promise<{ low?: number; high?: number; metric: 'netProfit'|'revenue' } | null> {
    return this.guidanceStore.get(`${symbol}:${period}`) || null;
  }

  async getYearAgo(symbol: string, period: string): Promise<ReportedFinancials | null> {
    return this.yearAgoStore.get(`${symbol}:${period}`) || null;
  }

  // Helper to add mock values in tests
  setReported(symbol: string, period: string, data: ReportedFinancials) {
    this.reportedStore.set(`${symbol}:${period}`, data);
  }

  setGuidance(symbol: string, period: string, data: { low?: number; high?: number; metric: 'netProfit'|'revenue' }) {
    this.guidanceStore.set(`${symbol}:${period}`, data);
  }

  setYearAgo(symbol: string, period: string, data: ReportedFinancials) {
    this.yearAgoStore.set(`${symbol}:${period}`, data);
  }
}

export class MockExpectationSource implements ExpectationSource {
  private consensusStore = new Map<string, { value: number; analystCount: number }>();

  constructor(fixtures?: Record<string, { value: number; analystCount: number }>, includeDefaults = true) {
    // ETF_A analyst consensus: YoY netProfit is expected to grow by 35%. 
    // In L3, consensus could be the absolute net profit consensus, or a ratio.
    // If consensus is absolute value, let's say 29,531,250 (which represents 35% growth over 21,875,000).
    // Let's store this absolute value for ETF_A
    if (includeDefaults) {
      this.consensusStore.set("ETF_A:netProfit:2025-08-20", { value: 29531250, analystCount: 15 });
      
      // ETF_C analyst consensus: expected value 14,500,000
      this.consensusStore.set("ETF_C:netProfit:2025-07-15", { value: 14500000, analystCount: 8 });

      // ETF_E analyst consensus: expected value 11,000,000 (analysts expected +10%, actual was 8,000,000)
      this.consensusStore.set("ETF_E:netProfit:2025-08-20", { value: 11000000, analystCount: 10 });
    }

    for (const [key, value] of Object.entries(fixtures ?? {})) {
      this.consensusStore.set(key, value);
    }
  }

  async getConsensus(symbol: string, metric: 'revenue'|'netProfit'|'eps', asOf: string): Promise<{ value: number; analystCount: number } | null> {
    return this.consensusStore.get(`${symbol}:${metric}:${asOf}`) || null;
  }

  setConsensus(symbol: string, metric: 'revenue'|'netProfit'|'eps', asOf: string, data: { value: number; analystCount: number }) {
    this.consensusStore.set(`${symbol}:${metric}:${asOf}`, data);
  }
}
