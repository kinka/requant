import { describe, expect, it } from "bun:test";
import type { RawNewsItem, StructuredNews, ExpectationGap } from "../src/types";
import { structure } from "../src/structure";
import { priceImpliedGap } from "../src/expectation/priceImplied";
import { historicalGap } from "../src/expectation/historical";
import { consensusGap } from "../src/expectation/consensus";
import { analyze } from "../src/expectation/analyzer";
import { buildExpectationGapProvider, buildRiskExpectationGap } from "../src/signals";
import { eventStudy } from "../src/eventBacktest";
import { explainGap } from "../src/explain";
import { GFNewsAdapter, mapGFItem } from "../src/sources/gf-adapter";
import { MockNewsSource, MockFinancialsSource, MockExpectationSource } from "../src/sources/mock";
import type { DataSet, Bar, Instrument } from "../../engine/src/types";

// Helper to create synthetic bars
function makeBars(symbol: string, prices: number[], startDate: string = "2025-08-01"): Bar[] {
  return prices.map((price, i) => {
    const day = String(i + 1).padStart(2, "0");
    return {
      date: `2025-08-${day}`,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 1000,
    };
  });
}

describe("ReQuant News & Expectation Gap Engine Tests", () => {
  
  describe("N3: News Structuring", () => {
    it("correctly identifies share reduction (减持) as negative and triggers behavior rules", () => {
      const raw: RawNewsItem = {
        id: "n_test_1",
        title: "大股东拟大举减持3%股份",
        publishTime: "2025-08-20T10:00:00Z",
        type: "announcement",
        symbols: ["600001"],
        source: "公告",
      };
      const structured = structure(raw);
      expect(structured.direction).toBe("negative");
      expect(structured.triggersRiskRule).toContain("behavior.planDeviation");
    });

    it("correctly identifies question letters (问询函) as negative and triggers instrument liquidity", () => {
      const raw: RawNewsItem = {
        id: "n_test_2",
        title: "收到深交所关于重组事项的问询函",
        publishTime: "2025-08-20T10:00:00Z",
        type: "announcement",
        symbols: ["600001"],
        source: "公告",
      };
      const structured = structure(raw);
      expect(structured.direction).toBe("negative");
      expect(structured.triggersRiskRule).toContain("instrument.liquidityLimit");
    });

    it("identifies repurchases (回购) as positive and has high sentiment", () => {
      const raw: RawNewsItem = {
        id: "n_test_3",
        title: "拟1亿元至2亿元回购股份",
        publishTime: "2025-08-20T10:00:00Z",
        type: "announcement",
        symbols: ["600001"],
        source: "公告",
      };
      const structured = structure(raw);
      expect(structured.direction).toBe("positive");
      expect(structured.sentiment).toBeGreaterThan(0);
    });

    it("marks earnings and guidance as uncertain initially", () => {
      const raw: RawNewsItem = {
        id: "n_test_4",
        title: "2025Q2季报大赚",
        publishTime: "2025-08-20T10:00:00Z",
        type: "earnings",
        symbols: ["600001"],
        source: "公告",
        reported: { period: "2025Q2", netProfit: 100 }
      };
      const structured = structure(raw);
      expect(structured.direction).toBe("uncertain");
      expect(structured.eligibleForEventBacktest).toBe(true);
    });
  });

  describe("N4: L1 Price Implied Gap", () => {
    it("computes 20-day preRunup and preRunupRelative accurately", () => {
      const symbol = "ETF_A";
      // 21 prices: starting at 10.0 and ending at 12.0 (+20% runup)
      const prices = Array.from({ length: 21 }, (_, i) => 10.0 + i * 0.1); // ending at 12.0
      const sBars = makeBars(symbol, prices);
      
      const ctx = {
        history: (sym: string, lookback?: number) => sBars.slice(- (lookback ?? sBars.length))
      };

      const gap = priceImpliedGap(symbol, "2025-08-21", ctx);
      expect(gap.preRunup).toBeCloseTo(0.20, 5);
      expect(gap.tier).toBe("L1");
      expect(gap.realizationRisk).toBe("high");
      expect(gap.direction).toBe("bigBeat");
    });
  });

  describe("N5: L2 Historical Gap", () => {
    it("computes historical gap using yearAgo or guidance midpoint", async () => {
      const finSource = new MockFinancialsSource();
      finSource.setReported("600001", "2025Q2", { period: "2025Q2", netProfit: 150 });
      finSource.setYearAgo("600001", "2025Q2", { period: "2024Q2", netProfit: 100 });

      const gap = await historicalGap("600001", "2025Q2", "2025-08-20", finSource);
      expect(gap).not.toBeNull();
      expect(gap!.actual).toBe(150);
      expect(gap!.expected).toBe(100);
      expect(gap!.gapRel).toBeCloseTo(0.50, 5);
      expect(gap!.direction).toBe("bigBeat");
      expect(gap!.tier).toBe("L2");
    });

    it("prefers guidance midpoint over yearAgo if available", async () => {
      const finSource = new MockFinancialsSource();
      finSource.setReported("600001", "2025Q2", { period: "2025Q2", netProfit: 130 });
      finSource.setGuidance("600001", "2025Q2", { low: 110, high: 130, metric: "netProfit" }); // Midpoint = 120
      finSource.setYearAgo("600001", "2025Q2", { period: "2024Q2", netProfit: 100 });

      const gap = await historicalGap("600001", "2025Q2", "2025-08-20", finSource);
      expect(gap).not.toBeNull();
      expect(gap!.expected).toBe(120);
      expect(gap!.gapRel).toBeCloseTo(0.0833, 3); // (130 - 120)/120 = 8.33%
      expect(gap!.direction).toBe("beat");
    });

    it("returns null if reported financials are missing", async () => {
      const finSource = new MockFinancialsSource();
      const gap = await historicalGap("600002", "2025Q2", "2025-08-20", finSource);
      expect(gap).toBeNull();
    });
  });

  describe("N6: L3 Analyst Consensus Gap", () => {
    it("computes consensus gap", async () => {
      const expSource = new MockExpectationSource();
      expSource.setConsensus("600001", "netProfit", "2025-08-20", { value: 120, analystCount: 10 });

      const gap = await consensusGap("600001", "netProfit", "2025-08-20", expSource, 150);
      expect(gap).not.toBeNull();
      expect(gap!.actual).toBe(150);
      expect(gap!.expected).toBe(120);
      expect(gap!.gapRel).toBeCloseTo(0.25, 5);
      expect(gap!.direction).toBe("bigBeat");
      expect(gap!.tier).toBe("L3");
      expect(gap!.confidence).toBeCloseTo(0.90, 5); // 0.80 + 10 * 0.01 = 0.90
    });
  });

  describe("N7: Orchestrating Analyzer & PRD 6.6 surprise case", () => {
    it("analyzes a massive beat but already priced in scenario (PRD 6.6)", async () => {
      const symbol = "ETF_A";
      const raw: RawNewsItem = {
        id: "news_surprise",
        title: "ETF_A 2025Q2 净利润大增",
        publishTime: "2025-08-20T10:00:00Z",
        type: "earnings",
        symbols: [symbol],
        source: "公告",
        reported: { period: "2025Q2", netProfit: 28000000 }
      };

      const event = structure(raw);

      // 21 prices, with +18% preRunup
      const prices = Array.from({ length: 21 }, (_, i) => 10.0 + i * 0.09); // starts at 10.0, ends at 11.8 (+18% runup)
      const sBars = makeBars(symbol, prices);

      const ctx = {
        history: (sym: string, lookback?: number) => sBars.slice(- (lookback ?? sBars.length))
      };

      const finSource = new MockFinancialsSource();
      // Year-ago: 21.875M, Reported actual: 28M -> Actual YoY = +28%
      finSource.setReported(symbol, "2025Q2", { period: "2025Q2", netProfit: 28000000 });
      finSource.setYearAgo(symbol, "2025Q2", { period: "2024Q2", netProfit: 21875000 });

      const expSource = new MockExpectationSource();
      // Consensus expected YoY = +35%, which translates to 21.875M * 1.35 = 29.531250M
      expSource.setConsensus(symbol, "netProfit", "2025-08-20", { value: 29531250, analystCount: 15 });

      const sources = { fin: finSource, exp: expSource };
      const gap = await analyze(symbol, event, ctx, sources);

      // Verify PRD 6.6 example values
      expect(gap.direction).toBe("miss"); // actual 28M vs expected consensus 29.53M (lower!)
      expect(gap.preRunup).toBeCloseTo(0.18, 5);
      expect(gap.realizationRisk).toBe("high"); // missed expectation + high preRunup = extremely high risk!
      expect(gap.tier).toBe("L3");

      // Verify that StructuredNews direction was updated to negative because it is a miss
      expect(event.direction).toBe("negative");
    });

    it("falls back to L2 when L3 consensus is missing", async () => {
      const symbol = "ETF_A";
      const raw: RawNewsItem = {
        id: "news_l2_fallback",
        title: "ETF_A Q2 财报发布",
        publishTime: "2025-08-20T10:00:00Z",
        type: "earnings",
        symbols: [symbol],
        source: "公告",
        reported: { period: "2025Q2", netProfit: 28000000 }
      };

      const event = structure(raw);
      const prices = Array.from({ length: 21 }, () => 10.0); // No runup (flat 10.0)
      const sBars = makeBars(symbol, prices);

      const ctx = {
        history: (sym: string, lookback?: number) => sBars.slice(- (lookback ?? sBars.length))
      };

      const finSource = new MockFinancialsSource();
      finSource.setReported(symbol, "2025Q2", { period: "2025Q2", netProfit: 28000000 });
      finSource.setYearAgo(symbol, "2025Q2", { period: "2024Q2", netProfit: 21875000 }); // YoY actual +28%

      const expSource = {
        getConsensus: async () => null
      };

      const gap = await analyze(symbol, event, ctx, { fin: finSource, exp: expSource });
      expect(gap.tier).toBe("L2"); // Correct fallback to L2
      expect(gap.direction).toBe("bigBeat"); // actual 28M vs expected 21.875M (+28% beat)
      expect(event.direction).toBe("positive");
    });

    it("falls back to L1 when both L3 and L2 are missing", async () => {
      const symbol = "ETF_A";
      const raw: RawNewsItem = {
        id: "news_l1_fallback",
        title: "ETF_A 行业利好异动",
        publishTime: "2025-08-20T10:00:00Z",
        type: "earnings",
        symbols: [symbol],
        source: "网易财经",
        // missing reported
      };

      const event = structure(raw);
      const prices = Array.from({ length: 21 }, () => 10.0);
      const sBars = makeBars(symbol, prices);

      const ctx = {
        history: (sym: string, lookback?: number) => sBars.slice(- (lookback ?? sBars.length))
      };

      const gap = await analyze(symbol, event, ctx, { fin: new MockFinancialsSource(), exp: new MockExpectationSource() });
      expect(gap.tier).toBe("L1"); // Correct fallback to L1
      expect(gap.metric).toBe("priceImplied");
    });
  });

  describe("N8: Signals Adapter to Risk Rules", () => {
    it("creates robust risk expectation gap adapter", () => {
      const gaps: ExpectationGap[] = [
        {
          symbol: "600001",
          asOf: "2025-08-10",
          metric: "netProfit",
          direction: "bigBeat",
          preRunup: 0.02,
          realizationRisk: "low",
          tier: "L3",
          confidence: 0.90,
        },
        {
          symbol: "600001",
          asOf: "2025-08-20",
          metric: "netProfit",
          direction: "miss",
          preRunup: 0.18,
          realizationRisk: "high",
          tier: "L3",
          confidence: 0.90,
        }
      ];

      const provider = buildExpectationGapProvider(gaps);

      // On 2025-08-15, we should see the first gap
      const gapOn15 = provider("600001", "2025-08-15");
      expect(gapOn15).not.toBeUndefined();
      expect(gapOn15!.direction).toBe("bigBeat");

      // On 2025-08-21, we should see the latest (miss) gap
      const gapOn21 = provider("600001", "2025-08-21");
      expect(gapOn21).not.toBeUndefined();
      expect(gapOn21!.direction).toBe("miss");

      // Adapt to RiskContext's expectationGap
      const riskAdapter = buildRiskExpectationGap(provider, "2025-08-22");
      const riskGap = riskAdapter("600001");
      expect(riskGap).not.toBeUndefined();
      expect(riskGap!.realizationRisk).toBe("high");
      expect(riskGap!.direction).toBe("miss");
    });
  });

  describe("N10: Event Study Backtest", () => {
    it("groups events and calculates windows performance without lookahead", () => {
      // Setup dataset
      const dataset: DataSet = {
        instruments: new Map<string, Instrument>([
          ["600001", {
            symbol: "600001",
            bars: [
              { date: "2025-08-10", open: 10, high: 10, low: 10, close: 10, volume: 100 },
              { date: "2025-08-11", open: 11, high: 11, low: 11, close: 11, volume: 100 }, // +10% (1 day window)
              { date: "2025-08-15", open: 12, high: 12, low: 12, close: 12, volume: 100 }, // +20% (5 days window)
            ]
          }],
          ["600002", {
            symbol: "600002",
            bars: [
              { date: "2025-08-10", open: 10, high: 10, low: 10, close: 10, volume: 100 },
              { date: "2025-08-11", open: 9.5, high: 10, low: 9.5, close: 9.5, volume: 100 }, // -5%
              { date: "2025-08-15", open: 9.0, high: 10, low: 9.0, close: 9.0, volume: 100 }, // -10%
            ]
          }]
        ]),
        tradingDays: ["2025-08-10", "2025-08-11", "2025-08-15"]
      };

      const events = [
        { symbol: "600001", date: "2025-08-10", group: "bigBeat", preRunup: 0.08 },
        { symbol: "600002", date: "2025-08-10", group: "bigBeat", preRunup: 0.01 },
      ];

      // If we use minSamples = 1, it will compile results instead of returning insufficient
      const study = eventStudy(events, dataset, [1, 2], 1, 0.05);

      expect(study.windows).toEqual([1, 2]);
      const beatMetrics = study.groups["bigBeat"];
      expect(beatMetrics).not.toBeUndefined();
      
      // Window 1: 
      // 600001 return: (11 - 10)/10 = +10%
      // 600002 return: (9.5 - 10)/10 = -5%
      // Avg return: (0.10 - 0.05)/2 = 2.5%
      expect(beatMetrics[1]).not.toBeUndefined();
      expect(beatMetrics[1].sampleCount).toBe(2);
      expect(beatMetrics[1].avgReturn).toBeCloseTo(0.025, 5);
      expect(beatMetrics[1].insufficient).toBe(false);

      // Stratification test:
      // highRunup has 600001 (preRunup 0.08 >= 0.05)
      // lowRunup has 600002 (preRunup 0.01 < 0.05)
      expect(study.crossTab.highRunup["bigBeat"][1].avgReturn).toBeCloseTo(0.10, 5);
      expect(study.crossTab.lowRunup["bigBeat"][1].avgReturn).toBeCloseTo(-0.05, 5);
    });

    it("correctly flags insufficient groups when sample count is low", () => {
      const dataset: DataSet = {
        instruments: new Map(),
        tradingDays: ["2025-08-10", "2025-08-11"]
      };
      const events = [
        { symbol: "600001", date: "2025-08-10", group: "miss", preRunup: 0.0 },
      ];
      const study = eventStudy(events, dataset, [1], 5);
      expect(study.groups["miss"][1].insufficient).toBe(true);
    });
  });

  describe("N11: LLM explanation", () => {
    it("generates structured explanation from deterministic fallback", async () => {
      const gap: ExpectationGap = {
        symbol: "600001",
        asOf: "2025-08-20",
        metric: "netProfit",
        direction: "bigBeat",
        preRunup: 0.18,
        realizationRisk: "high",
        tier: "L3",
        confidence: 0.90,
      };
      const raw: RawNewsItem = {
        id: "news_test",
        title: "拟1亿回购",
        publishTime: "2025-08-20T10:00:00Z",
        type: "announcement",
        symbols: ["600001"],
        source: "公告",
      };
      const explanation = await explainGap(gap, structure(raw));
      expect(explanation).toContain("L3 一致预期数据");
      expect(explanation).toContain("利好信息很可能已经充分反映在价格中");
    });
  });

  describe("N9: GF Adapter contract tests", () => {
    it("throws clear error when httpGet is missing", async () => {
      const adapter = new GFNewsAdapter();
      expect(adapter.fetchNews({ from: "2025-08-10", to: "2025-08-20" })).rejects.toThrow("广发适配器尚未配置数据通道");
    });

    it("correctly maps simulated GF fields to RawNewsItem", () => {
      const rawGF = {
        gf_id: "gf_12345",
        gf_title: "中科创达2025业绩上修",
        gf_publish_time: "2025-08-15T09:00:00Z",
        gf_category: "yg",
        gf_symbols: ["300496"],
        gf_source: "广发投研",
        gf_reported: {
          period: "2025Q2",
          netProfit: 45000000,
        }
      };

      const mapped = mapGFItem(rawGF);
      expect(mapped.id).toBe("gf_12345");
      expect(mapped.title).toBe("中科创达2025业绩上修");
      expect(mapped.type).toBe("guidance");
      expect(mapped.symbols).toEqual(["300496"]);
      expect(mapped.reported?.period).toBe("2025Q2");
      expect(mapped.reported?.netProfit).toBe(45000000);
    });
  });
});
