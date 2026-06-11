import { runBacktest } from "../packages/engine/src/engine";
import type { BacktestConfig, DataSet, Instrument, OrderIntent, PortfolioSnapshot, RiskDecision, RiskHook, StrategyFn } from "../packages/engine/src/types";
import { RiskEngine } from "../packages/risk/src/engine";
import type { RiskContext } from "../packages/risk/src/types";
import { analyzeComposite } from "../packages/news/src/analyzer";
import { eventStudy } from "../packages/news/src/eventBacktest";
import { explainGap } from "../packages/news/src/explain";
import { buildCompositeExpectationGapProvider, buildCompositeRiskExpectationGap, withExpectationGapFilter } from "../packages/news/src/signals";
import { MockSource } from "../packages/news/src/sources/mock";
import { structure } from "../packages/news/src/structure";

function dates(): string[] {
  return Array.from({ length: 25 }, (_, index) => `2025-08-${String(index + 1).padStart(2, "0")}`);
}

function instrument(symbol: string, prices: number[]): Instrument {
  return {
    symbol,
    bars: prices.map((price, index) => ({
      date: dates()[index]!,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 100_000 + index * 1_000,
    })),
  };
}

function makeDataset(): DataSet {
  const tradingDays = dates();
  const etfA = instrument("ETF_A", [
    10, 10.1, 10.2, 10.3, 10.45, 10.6, 10.75, 10.9, 11.05, 11.2,
    11.35, 11.5, 11.65, 11.75, 11.8, 11.8, 11.8, 11.8, 11.8, 11.8,
    11.2, 11.0, 10.8, 10.7, 10.6,
  ]);
  const etfB = instrument("ETF_B", [
    10, 10.02, 10.04, 10.06, 10.08, 10.1, 10.12, 10.14, 10.16, 10.18,
    10.2, 10.22, 10.24, 10.26, 10.28, 10.3, 10.32, 10.34, 10.36, 10.38,
    10.42, 10.46, 10.5, 10.54, 10.58,
  ]);
  return {
    tradingDays,
    instruments: new Map([
      [etfA.symbol, etfA],
      [etfB.symbol, etfB],
    ]),
  };
}

function riskHookWithExpectation(provider: ReturnType<typeof buildCompositeExpectationGapProvider>, config: BacktestConfig): RiskHook {
  const riskEngine = new RiskEngine({
    enabledRules: ["instrument.expectationGap"],
    instrument: { maxWeightLimit: 0.8 },
  });

  return {
    check(intended: OrderIntent[], state: PortfolioSnapshot, ctx: { date: string; config: BacktestConfig }): RiskDecision {
      const riskCtx: RiskContext = {
        date: ctx.date,
        config: { ...config, risk: {} },
        equityHistory: [],
        expectationGap: buildCompositeRiskExpectationGap(provider, ctx.date),
      };
      const result = riskEngine.evaluate({ intended, current: state, ctx: riskCtx });
      const specificCard = result.cards.find((card) => card.verdict !== "allow") ?? result.decision.card;
      return { ...result.decision, card: specificCard };
    },
  };
}

async function main() {
  const dataset = makeDataset();
  const mock = new MockSource({
    news: [
      {
        id: "earnings_etf_a",
        title: "ETF_A 2025Q2 净利润低于一致预期",
        publishTime: "2025-08-20T09:30:00Z",
        type: "earnings",
        symbols: ["ETF_A"],
        source: "mock",
        reported: { period: "2025Q2", netProfit: 28_000_000 },
      },
      {
        id: "fund_etf_a",
        title: "ETF_A 北向资金净流出",
        publishTime: "2025-08-20T10:00:00Z",
        type: "fundFlow",
        symbols: ["ETF_A"],
        source: "mock",
      },
    ],
    bars: Object.fromEntries([...dataset.instruments].map(([symbol, item]) => [symbol, item.bars])),
    reported: { "ETF_A:2025Q2": { period: "2025Q2", netProfit: 28_000_000 } },
    consensus: { "ETF_A:netProfit:2025-08-20": { value: 29_531_250, analystCount: 15 } },
    fundFlow: { "ETF_A:2025-08-20": { northbound: -120_000_000, bigOrderNet: -40_000_000, turnover: 500_000_000 } },
    analyst: { "ETF_A:2025-08-20": { ratingTrend: "down", targetPriceChange: -0.12, revisionCount30d: 4 } },
  });

  const rawNews = await mock.fetchNews({ from: "2025-08-20T00:00:00Z", to: "2025-08-20T23:59:59Z" });
  const structured = rawNews.map(structure);
  const composites = [
    await analyzeComposite("ETF_A", "2025-08-20", mock.toContext("2025-08-20"), { earnings: { period: "2025Q2" } }),
    await analyzeComposite("ETF_B", "2025-08-20", mock.toContext("2025-08-20"), { earnings: { period: "2025Q2" } }),
  ];
  const explanation = await explainGap(composites[0]!, structured[0]!);
  const provider = buildCompositeExpectationGapProvider(composites);

  const baseStrategy: StrategyFn = () => ({
    kind: "targetWeights",
    weights: { ETF_A: 0.5, ETF_B: 0.5 },
  });
  const filteredStrategy = withExpectationGapFilter(baseStrategy, provider, { blockBelowScore: -50 });
  const demoCtx = {
    today: "2025-08-21",
    index: 20,
    history: () => [],
    indicator: () => undefined,
    portfolio: { date: "2025-08-21", cash: 100_000, equity: 100_000, positions: {} },
    params: {},
  };
  const filteredSignal = filteredStrategy(demoCtx);

  const config: BacktestConfig = {
    initialCash: 100_000,
    cost: { commissionRate: 0.0003, minCommission: 5, slippageBps: 2, stampDutyRate: 0.001 },
    startDate: "2025-08-19",
    endDate: "2025-08-24",
    executionPrice: "close",
  };
  const backtest = runBacktest(dataset, baseStrategy, {
    ...config,
    risk: riskHookWithExpectation(provider, config),
  });
  const study = eventStudy(
    composites.map((composite) => ({ symbol: composite.symbol, date: composite.asOf, composite })),
    dataset,
    [1, 3, 5],
    1,
    0.10,
  );
  const fundFlowStudy = eventStudy(
    composites.map((composite) => ({ symbol: composite.symbol, date: composite.asOf, composite })),
    dataset,
    [1, 3, 5],
    1,
    0.10,
    { dimension: "fundFlow" },
  );

  const summary = {
    news: {
      rawCount: rawNews.length,
      structured: structured.map((item) => ({
        id: item.raw.id,
        mapsToDimension: item.mapsToDimension,
        direction: item.direction,
        eligibleForEventBacktest: item.eligibleForEventBacktest,
      })),
    },
    composites: composites.map((gap) => ({
      symbol: gap.symbol,
      score: gap.score,
      direction: gap.direction,
      cadence: gap.cadence,
      dominantDimension: gap.dominantDimension,
      preRunup: gap.preRunup,
      contributing: gap.contributing.map((item) => item.dimension),
    })),
    filteredSignal,
    riskBacktest: {
      endingEquity: backtest.equityCurve.at(-1)?.equity,
      trades: backtest.trades.length,
      decisionCards: backtest.decisionCards.map((card) => ({
        date: card.date,
        verdict: card.verdict,
        violatedRules: card.violatedRules,
        reason: card.reason,
      })),
    },
    eventStudy: {
      groups: study.groups,
      preRunup: study.crossTab,
      fundFlowSlice: fundFlowStudy.groups,
    },
    explanation,
    disclaimer: "仅为离线可复现的结构化信号演示，不构成投资建议。",
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
