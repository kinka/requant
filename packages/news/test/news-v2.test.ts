import { describe, expect, it } from "bun:test";
import { DIMENSION_IDS } from "../src/types";
import type { CompositeExpectationGap, DimensionGap } from "../src/types";
import { MockSource } from "../src/sources/mock";
import type { AnalystData, DimensionSource, FundFlowData, NewsContext } from "../src/sources/interfaces";
import { structure } from "../src/structure";
import { PriceImpliedDimensionSource } from "../src/dimensions/priceImplied";
import { FundFlowDimensionSource } from "../src/dimensions/fundFlow";
import { AnalystRevisionDimensionSource } from "../src/dimensions/analystRevision";
import { EarningsDimensionSource } from "../src/dimensions/earnings";
import { getDefaultDimensionRegistry } from "../src/dimensions/registry";
import { analyzeComposite } from "../src/analyzer";
import { buildCompositeExpectationGapProvider, buildCompositeRiskExpectationGap, withExpectationGapFilter } from "../src/signals";
import { GFNewsAdapter, mapGFItem } from "../src/sources/gf-adapter";
import { eventStudy } from "../src/eventBacktest";
import type { DataSet, Instrument } from "../../engine/src/types";
import { explainGap } from "../src/explain";

function makeBars(prices: number[], startDay = 1) {
  return prices.map((price, index) => {
    const day = String(startDay + index).padStart(2, "0");
    return { date: `2025-08-${day}`, open: price, high: price, low: price, close: price, volume: 100 + index };
  });
}

describe("ReQuant News v2 multi-dimensional expectation gap", () => {
  describe("N1: v2 type contract", () => {
    it("exposes all dimension ids and composite cadence fields", () => {
      expect(DIMENSION_IDS).toEqual([
        "priceImplied",
        "fundFlow",
        "analystRevision",
        "sectorRelative",
        "earnings",
        "guidanceVsActual",
        "macro",
        "researchIntensity",
        "policy",
        "contract",
        "ma",
      ]);

      const dimension: DimensionGap = {
        dimension: "priceImplied",
        symbol: "ETF_A",
        asOf: "2025-08-20",
        cadence: "companion",
        direction: "negative",
        magnitude: 0.6,
        realizationRisk: "high",
        confidence: 0.4,
        detail: { preRunup: 0.18 },
      };
      const composite: CompositeExpectationGap = {
        symbol: "ETF_A",
        asOf: "2025-08-20",
        score: -42,
        direction: "miss",
        realizationRisk: "high",
        dominantDimension: "priceImplied",
        cadence: "companion",
        contributing: [dimension],
        preRunup: 0.18,
      };

      expect(composite.cadence).toBe("companion");
      expect(composite.contributing[0]?.dimension).toBe("priceImplied");
    });
  });

  describe("N2: data source interfaces and mock source", () => {
    it("serves offline news and dimension data through injected getters only", async () => {
      const mock = new MockSource({
        news: [
          {
            id: "ff_1",
            title: "ETF_A 北向资金大幅流入但股价横盘",
            publishTime: "2025-08-20T09:30:00Z",
            type: "fundFlow",
            symbols: ["ETF_A"],
            source: "mock",
          },
          {
            id: "rating_1",
            title: "ETF_B 目标价下调",
            publishTime: "2025-08-21T09:30:00Z",
            type: "rating",
            symbols: ["ETF_B"],
            source: "mock",
            ratingChange: "down",
          },
        ],
        bars: {
          ETF_A: [
            { date: "2025-08-19", open: 10, high: 10, low: 10, close: 10, volume: 100 },
            { date: "2025-08-20", open: 10, high: 10, low: 10, close: 10, volume: 100 },
            { date: "2025-08-21", open: 12, high: 12, low: 12, close: 12, volume: 100 },
          ],
        },
        fundFlow: {
          "ETF_A:2025-08-20": { northbound: 100_000_000, bigOrderNet: 50_000_000, turnover: 200_000_000 },
        },
        analyst: {
          "ETF_B:2025-08-21": { ratingTrend: "down", targetPriceChange: -0.12, revisionCount30d: 3 },
        },
      });

      const news = await mock.fetchNews({ from: "2025-08-20T00:00:00Z", to: "2025-08-20T23:59:59Z", symbols: ["ETF_A"] });
      expect(news.map((item) => item.id)).toEqual(["ff_1"]);

      const ctx: NewsContext = mock.toContext("2025-08-20");
      expect(ctx.bars("ETF_A", 20).map((bar) => bar.date)).toEqual(["2025-08-19", "2025-08-20"]);
      expect(await ctx.fundFlow?.("ETF_A", "2025-08-20")).toEqual({ northbound: 100_000_000, bigOrderNet: 50_000_000, turnover: 200_000_000 });
      expect(await ctx.analystSnapshot?.("ETF_B", "2025-08-21")).toEqual({ ratingTrend: "down", targetPriceChange: -0.12, revisionCount30d: 3 });
    });

    it("allows dimension implementations to be injected via DimensionSource", async () => {
      const source: DimensionSource = {
        dimension: "fundFlow",
        cadence: "companion",
        compute: async (symbol, asOf, ctx) => {
          const flow: FundFlowData | null = await (ctx.fundFlow?.(symbol, asOf) ?? null);
          const analyst: AnalystData | null = await (ctx.analystSnapshot?.(symbol, asOf) ?? null);
          if (!flow && !analyst) return null;
          return {
            dimension: "fundFlow",
            symbol,
            asOf,
            cadence: "companion",
            direction: "positive",
            magnitude: 0.5,
            realizationRisk: "medium",
            confidence: 0.5,
            detail: { northbound: flow?.northbound ?? 0 },
          };
        },
      };
      const mock = new MockSource({ fundFlow: { "ETF_A:2025-08-20": { northbound: 1 } } });
      const gap = await source.compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap?.dimension).toBe("fundFlow");
    });
  });

  describe("N3: structure maps news to dimensions", () => {
    it("maps v2 news types and structured fields into dimension ids", () => {
      expect(structure({
        id: "ff",
        title: "北向资金连续净流入",
        publishTime: "2025-08-20T09:30:00Z",
        type: "fundFlow",
        symbols: ["ETF_A"],
        source: "mock",
      }).mapsToDimension).toBe("fundFlow");

      expect(structure({
        id: "rating",
        title: "机构下调目标价",
        publishTime: "2025-08-20T09:30:00Z",
        type: "rating",
        symbols: ["ETF_A"],
        source: "mock",
        ratingChange: "down",
      }).mapsToDimension).toBe("analystRevision");

      expect(structure({
        id: "earnings",
        title: "2025Q2 财报披露",
        publishTime: "2025-08-20T09:30:00Z",
        type: "earnings",
        symbols: ["ETF_A"],
        source: "mock",
        reported: { period: "2025Q2", netProfit: 100 },
      }).mapsToDimension).toBe("earnings");
    });

    it("keeps legacy risk triggers while marking event backtest eligibility", () => {
      const structured = structure({
        id: "reduce",
        title: "控股股东拟减持不超过3%股份",
        publishTime: "2025-08-20T09:30:00Z",
        type: "announcement",
        symbols: ["ETF_A"],
        source: "mock",
      });

      expect(structured.direction).toBe("negative");
      expect(structured.triggersRiskRule).toContain("behavior.planDeviation");
      expect(structured.eligibleForEventBacktest).toBe(false);
      expect(structured.mapsToDimension).toBeUndefined();
    });
  });

  describe("N4: priceImplied dimension", () => {
    it("flags high pre-runup with stalled price action as negative priced-in risk", async () => {
      const prices = [
        10, 10.1, 10.2, 10.3, 10.45, 10.6, 10.75, 10.9, 11.05, 11.2,
        11.35, 11.5, 11.65, 11.75, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8,
      ];
      const mock = new MockSource({ bars: { ETF_A: makeBars(prices) } });
      const source = new PriceImpliedDimensionSource();

      const gap = await source.compute("ETF_A", "2025-08-21", mock.toContext("2025-08-21"));

      expect(gap).not.toBeNull();
      expect(gap?.dimension).toBe("priceImplied");
      expect(gap?.cadence).toBe("companion");
      expect(gap?.direction).toBe("negative");
      expect(gap?.realizationRisk).toBe("high");
      expect(gap?.magnitude).toBeGreaterThan(0.55);
      expect(gap?.detail.preRunup).toBeCloseTo(0.18, 5);
    });

    it("filters bars after asOf inside the dimension to avoid lookahead", async () => {
      const source = new PriceImpliedDimensionSource();
      const ctx: NewsContext = {
        bars: () => [
          ...makeBars([10, 10, 10, 10], 17),
          { date: "2025-08-22", open: 20, high: 20, low: 20, close: 20, volume: 100 },
        ],
      };

      const gap = await source.compute("ETF_A", "2025-08-20", ctx);
      expect(gap?.detail.preRunup).toBe(0);
      expect(gap?.direction).toBe("neutral");
    });
  });

  describe("N5: fundFlow dimension", () => {
    it("detects capital inflow without price reaction as positive divergence", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([10, 10.02, 10.01, 10.02, 10.01, 10.02], 15) },
        fundFlow: {
          "ETF_A:2025-08-20": { northbound: 120_000_000, bigOrderNet: 80_000_000, turnover: 500_000_000 },
        },
      });
      const source = new FundFlowDimensionSource();

      const gap = await source.compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap).not.toBeNull();
      expect(gap?.direction).toBe("positive");
      expect(gap?.realizationRisk).toBe("medium");
      expect(gap?.magnitude).toBeGreaterThan(0.5);
      expect(gap?.detail.divergence).toBe("inflowNoPriceReaction");
    });

    it("detects price runup with capital outflow as high realization risk", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([10, 10.2, 10.4, 10.7, 11.0, 11.2], 15) },
        fundFlow: {
          "ETF_A:2025-08-20": { northbound: -80_000_000, bigOrderNet: -60_000_000, turnover: 500_000_000 },
        },
      });
      const gap = await new FundFlowDimensionSource().compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));

      expect(gap?.direction).toBe("negative");
      expect(gap?.realizationRisk).toBe("high");
      expect(gap?.detail.divergence).toBe("runupWithOutflow");
    });

    it("returns null when fund flow data is missing", async () => {
      const mock = new MockSource({ bars: { ETF_A: makeBars([10, 10.1], 19) } });
      await expect(new FundFlowDimensionSource().compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"))).resolves.toBeNull();
    });
  });

  describe("N6: analystRevision dimension", () => {
    it("flags analyst downgrades while price is elevated as negative high risk", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([10, 10.2, 10.4, 10.7, 11.0, 11.8], 15) },
        analyst: {
          "ETF_A:2025-08-20": { ratingTrend: "down", targetPriceChange: -0.15, revisionCount30d: 4 },
        },
      });

      const gap = await new AnalystRevisionDimensionSource().compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap).not.toBeNull();
      expect(gap?.direction).toBe("negative");
      expect(gap?.realizationRisk).toBe("high");
      expect(gap?.magnitude).toBeGreaterThan(0.45);
      expect(gap?.detail.ratingTrend).toBe("down");
    });

    it("marks repeated upward target revisions as positive companion signal", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([10, 10.05, 10.1, 10.15, 10.2, 10.25], 15) },
        analyst: {
          "ETF_A:2025-08-20": { ratingTrend: "up", targetPriceChange: 0.12, revisionCount30d: 3 },
        },
      });

      const gap = await new AnalystRevisionDimensionSource().compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap?.direction).toBe("positive");
      expect(gap?.cadence).toBe("companion");
      expect(gap?.realizationRisk).toBe("low");
    });

    it("returns null when analyst snapshot is unavailable", async () => {
      const mock = new MockSource({ bars: { ETF_A: makeBars([10, 10.1], 19) } });
      await expect(new AnalystRevisionDimensionSource().compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"))).resolves.toBeNull();
    });
  });

  describe("N7: earnings dimension", () => {
    it("uses L3 consensus and marks PRD 6.6 as a miss with high realization risk", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([
          10, 10.1, 10.2, 10.3, 10.45, 10.6, 10.75, 10.9, 11.05, 11.2,
          11.35, 11.5, 11.65, 11.75, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8,
        ]) },
        reported: { "ETF_A:2025Q2": { period: "2025Q2", netProfit: 28_000_000 } },
        yearAgo: { "ETF_A:2025Q2": { period: "2024Q2", netProfit: 21_875_000 } },
        consensus: { "ETF_A:netProfit:2025-08-20": { value: 29_531_250, analystCount: 15 } },
      });

      const gap = await new EarningsDimensionSource({ period: "2025Q2" }).compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap).not.toBeNull();
      expect(gap?.cadence).toBe("event");
      expect(gap?.direction).toBe("negative");
      expect(gap?.realizationRisk).toBe("high");
      expect(gap?.detail.tier).toBe("L3");
      expect(gap?.detail.gapDirection).toBe("miss");
      expect(gap?.detail.gapRel).toBeCloseTo(-0.05185, 4);
      expect(gap?.detail.preRunup).toBeCloseTo(0.18, 5);
    });

    it("falls back to L2 guidance midpoint or year-ago data when consensus is missing", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([10, 10, 10, 10, 10, 10], 15) },
        reported: { "ETF_A:2025Q2": { period: "2025Q2", netProfit: 130 } },
        guidance: { "ETF_A:2025Q2": { low: 110, high: 130, metric: "netProfit" } },
        yearAgo: { "ETF_A:2025Q2": { period: "2024Q2", netProfit: 100 } },
      });

      const gap = await new EarningsDimensionSource({ period: "2025Q2" }).compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap?.detail.tier).toBe("L2");
      expect(gap?.detail.expected).toBe(120);
      expect(gap?.detail.gapDirection).toBe("beat");
    });

    it("downgrades to deterministic L1 price-implied earnings gap when financials are missing", async () => {
      const mock = new MockSource({ bars: { ETF_A: makeBars([10, 10.5, 11.0], 18) } });
      const gap = await new EarningsDimensionSource({ period: "2025Q2" }).compute("ETF_A", "2025-08-20", mock.toContext("2025-08-20"));
      expect(gap?.dimension).toBe("earnings");
      expect(gap?.detail.tier).toBe("L1");
      expect(gap?.detail.preRunup).toBe(0.1);
    });
  });

  describe("N8: registry and multi-dimensional analyzer", () => {
    it("registers four MVP dimensions and seven null placeholder dimensions", async () => {
      const registry = getDefaultDimensionRegistry({ earnings: { period: "2025Q2" } });
      expect(registry.map((entry) => entry.source.dimension)).toEqual([...DIMENSION_IDS].sort());
      const placeholders = registry.filter((entry) => entry.placeholder);
      expect(placeholders.map((entry) => entry.source.dimension)).toEqual([
        "contract",
        "guidanceVsActual",
        "ma",
        "macro",
        "policy",
        "researchIntensity",
        "sectorRelative",
      ]);
      const placeholderGap = await placeholders[0]?.source.compute("ETF_A", "2025-08-20", new MockSource({}).toContext("2025-08-20"));
      expect(placeholderGap).toBeNull();
    });

    it("produces a companion composite from priceImplied when only market bars exist", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([
          10, 10.1, 10.2, 10.3, 10.45, 10.6, 10.75, 10.9, 11.05, 11.2,
          11.35, 11.5, 11.65, 11.75, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8,
        ]) },
      });

      const composite = await analyzeComposite("ETF_A", "2025-08-21", mock.toContext("2025-08-21"), {
        earnings: { period: "2025Q2" },
      });
      expect(composite.contributing.map((gap) => gap.dimension)).toEqual(["priceImplied"]);
      expect(composite.dominantDimension).toBe("priceImplied");
      expect(composite.cadence).toBe("companion");
      expect(composite.preRunup).toBeCloseTo(0.18, 5);
      expect(composite.score).toBeLessThan(0);
    });

    it("aggregates multi-dimensional inputs deterministically with earnings as event dominant", async () => {
      const mock = new MockSource({
        bars: { ETF_A: makeBars([
          10, 10.1, 10.2, 10.3, 10.45, 10.6, 10.75, 10.9, 11.05, 11.2,
          11.35, 11.5, 11.65, 11.75, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8,
        ]) },
        reported: { "ETF_A:2025Q2": { period: "2025Q2", netProfit: 28_000_000 } },
        consensus: { "ETF_A:netProfit:2025-08-20": { value: 29_531_250, analystCount: 15 } },
        fundFlow: { "ETF_A:2025-08-20": { northbound: -120_000_000, bigOrderNet: -40_000_000, turnover: 500_000_000 } },
        analyst: { "ETF_A:2025-08-20": { ratingTrend: "down", targetPriceChange: -0.12, revisionCount30d: 4 } },
      });

      const first = await analyzeComposite("ETF_A", "2025-08-20", mock.toContext("2025-08-20"), {
        earnings: { period: "2025Q2" },
      });
      const second = await analyzeComposite("ETF_A", "2025-08-20", mock.toContext("2025-08-20"), {
        earnings: { period: "2025Q2" },
      });

      expect(first).toEqual(second);
      expect(first.score).toBeLessThan(-50);
      expect(first.direction).toBe("miss");
      expect(first.realizationRisk).toBe("high");
      expect(first.dominantDimension).toBe("earnings");
      expect(first.cadence).toBe("event");
      expect(first.tier).toBe("L3");
      expect(first.contributing.map((gap) => gap.dimension)).toEqual(["analystRevision", "earnings", "fundFlow", "priceImplied"]);
    });
  });

  describe("N9: composite signals for strategy and risk", () => {
    it("provides latest composite signal with cadence and maps it to risk context", () => {
      const gaps: CompositeExpectationGap[] = [
        {
          symbol: "ETF_A",
          asOf: "2025-08-20",
          score: -68,
          direction: "bigMiss",
          realizationRisk: "high",
          dominantDimension: "earnings",
          cadence: "event",
          contributing: [],
          preRunup: 0.18,
          tier: "L3",
        },
      ];

      const provider = buildCompositeExpectationGapProvider(gaps);
      const signal = provider("ETF_A", "2025-08-21");
      expect(signal?.cadence).toBe("event");
      expect(signal?.score).toBe(-68);

      const riskGap = buildCompositeRiskExpectationGap(provider, "2025-08-21")("ETF_A");
      expect(riskGap).toEqual({ direction: "bigMiss", realizationRisk: "high", tier: "L3" });
    });

    it("filters high negative expectation-gap symbols before backtest orders", () => {
      const provider = buildCompositeExpectationGapProvider([
        {
          symbol: "ETF_A",
          asOf: "2025-08-20",
          score: -72,
          direction: "bigMiss",
          realizationRisk: "high",
          dominantDimension: "earnings",
          cadence: "event",
          contributing: [],
          preRunup: 0.18,
        },
        {
          symbol: "ETF_B",
          asOf: "2025-08-20",
          score: 20,
          direction: "beat",
          realizationRisk: "low",
          dominantDimension: "fundFlow",
          cadence: "companion",
          contributing: [],
          preRunup: 0.01,
        },
      ]);
      const strategy = withExpectationGapFilter(() => ({
        kind: "targetWeights",
        weights: { ETF_A: 0.5, ETF_B: 0.5 },
      }), provider, { blockBelowScore: -50 });

      const output = strategy({
        today: "2025-08-21",
        index: 0,
        history: () => [],
        indicator: () => undefined,
        portfolio: { date: "2025-08-21", cash: 100, equity: 100, positions: {} },
        params: {},
      });

      expect(output).toEqual({ kind: "targetWeights", weights: { ETF_B: 0.5 } });
    });
  });

  describe("N10: GF adapter v2 contract", () => {
    it("maps v2 GF categories and fetches only through injected httpGet", async () => {
      const fundFlow = mapGFItem({
        gf_id: "gf_fund",
        gf_title: "北向资金净流入",
        gf_publish_time: "2025-08-20T09:30:00Z",
        gf_category: "zjl",
        gf_symbols: ["ETF_A"],
        gf_source: "广发投研",
      });
      expect(fundFlow.type).toBe("fundFlow");

      const urls: string[] = [];
      const adapter = new GFNewsAdapter({
        httpGet: async (url) => {
          urls.push(url);
          return [{
            gf_id: "gf_research",
            gf_title: "机构调研密集",
            gf_publish_time: "2025-08-20T10:00:00Z",
            gf_category: "dy",
            gf_symbols: ["ETF_A"],
            gf_source: "广发投研",
          }];
        },
      });

      const news = await adapter.fetchNews({ from: "2025-08-20", to: "2025-08-21", symbols: ["ETF_A"] });
      expect(urls).toHaveLength(1);
      expect(news[0]?.type).toBe("research");
      expect(news[0]?.raw).toBeDefined();
    });
  });

  describe("N11: event backtest with preRunup strata and dimension slices", () => {
    it("groups composite events, reports drawdown, and slices by contributing dimension", () => {
      const dataset: DataSet = {
        tradingDays: ["2025-08-10", "2025-08-11", "2025-08-12"],
        instruments: new Map<string, Instrument>([
          ["ETF_A", { symbol: "ETF_A", bars: [
            { date: "2025-08-10", open: 10, high: 10, low: 10, close: 10, volume: 100 },
            { date: "2025-08-11", open: 9, high: 9, low: 9, close: 9, volume: 100 },
            { date: "2025-08-12", open: 8, high: 8, low: 8, close: 8, volume: 100 },
          ] }],
          ["ETF_B", { symbol: "ETF_B", bars: [
            { date: "2025-08-10", open: 10, high: 10, low: 10, close: 10, volume: 100 },
            { date: "2025-08-11", open: 11, high: 11, low: 11, close: 11, volume: 100 },
            { date: "2025-08-12", open: 12, high: 12, low: 12, close: 12, volume: 100 },
          ] }],
        ]),
      };
      const events = [
        {
          symbol: "ETF_A",
          date: "2025-08-10",
          composite: {
            symbol: "ETF_A",
            asOf: "2025-08-10",
            score: -70,
            direction: "bigMiss",
            realizationRisk: "high",
            dominantDimension: "earnings",
            cadence: "event",
            preRunup: 0.18,
            contributing: [{ dimension: "fundFlow", symbol: "ETF_A", asOf: "2025-08-10", cadence: "companion", direction: "negative", magnitude: 0.5, realizationRisk: "high", confidence: 0.5, detail: {} }],
          } satisfies CompositeExpectationGap,
        },
        {
          symbol: "ETF_B",
          date: "2025-08-10",
          composite: {
            symbol: "ETF_B",
            asOf: "2025-08-10",
            score: 55,
            direction: "beat",
            realizationRisk: "low",
            dominantDimension: "priceImplied",
            cadence: "companion",
            preRunup: 0.01,
            contributing: [{ dimension: "priceImplied", symbol: "ETF_B", asOf: "2025-08-10", cadence: "companion", direction: "positive", magnitude: 0.5, realizationRisk: "low", confidence: 0.5, detail: {} }],
          } satisfies CompositeExpectationGap,
        },
      ];

      const sliced = eventStudy(events, dataset, [1, 2], 1, 0.1, { dimension: "fundFlow" });
      expect(sliced.groups.bigMiss[1].sampleCount).toBe(1);
      expect(sliced.groups.bigMiss[1].avgReturn).toBeCloseTo(-0.1, 5);
      expect(sliced.groups.bigMiss[2].maxDrawdown).toBeCloseTo(-0.2, 5);
      expect(sliced.crossTab.highRunup.bigMiss[1].sampleCount).toBe(1);
      expect(sliced.crossTab.lowRunup.bigMiss).toBeUndefined();
      expect(sliced.groups.beat).toBeUndefined();
    });
  });

  describe("N12: LLM explanation boundary", () => {
    it("explains composite gaps with cadence and removes direct trading advice from client output", async () => {
      const composite: CompositeExpectationGap = {
        symbol: "ETF_A",
        asOf: "2025-08-20",
        score: -62,
        direction: "miss",
        realizationRisk: "high",
        dominantDimension: "earnings",
        cadence: "event",
        tier: "L3",
        preRunup: 0.18,
        contributing: [
          { dimension: "earnings", symbol: "ETF_A", asOf: "2025-08-20", cadence: "event", direction: "negative", magnitude: 0.7, realizationRisk: "high", confidence: 0.85, detail: { tier: "L3", gapRel: -0.05 } },
        ],
      };
      const raw = structure({
        id: "earnings",
        title: "ETF_A 2025Q2 净利润低于一致预期",
        publishTime: "2025-08-20T09:30:00Z",
        type: "earnings",
        symbols: ["ETF_A"],
        source: "mock",
        reported: { period: "2025Q2", netProfit: 28_000_000 },
      });
      const prompts: string[] = [];

      const explanation = await explainGap(composite, raw, {
        complete: async (_system, user) => {
          prompts.push(user);
          return "主导维度：earnings，cadence=event。建议买入 ETF_A。";
        },
      });

      expect(prompts[0]).toContain("主导维度: earnings");
      expect(prompts[0]).toContain("cadence: event");
      expect(explanation).toContain("earnings");
      expect(explanation).not.toMatch(/买入|卖出/);
    });
  });
});
