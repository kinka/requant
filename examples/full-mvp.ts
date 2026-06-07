import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { nlToDSL } from "../packages/dsl/src/nl-compiler";
import { validate } from "../packages/dsl/src/validate";
import { compile } from "../packages/dsl/src/compile";
import { loadCsv } from "../scripts/gen-sample-data";
import { runBacktest } from "../packages/engine/src/engine";
import { buildCalendar, align } from "../packages/engine/src";
import type { DataSet, Instrument } from "../packages/engine/src/types";

// Import risk, news, and vaccount MVP modules
import { RiskEngine } from "../packages/risk/src/engine";
import { MemoryAccountStore } from "../packages/vaccount/src/store/memory";
import { VAccountEngine } from "../packages/vaccount/src/engine";
import type { RealFill } from "../packages/vaccount/src/types";
import type { ExpectationGap } from "../packages/news/src/types";
import { buildExpectationGapProvider, buildRiskExpectationGap } from "../packages/news/src/signals";

async function loadExampleData(universe: string[]): Promise<DataSet> {
  const instruments = new Map<string, Instrument>();
  for (const symbol of universe) {
    const csvPath = join(process.cwd(), "examples", "data", `${symbol}.csv`);
    const instrument = await loadCsv(csvPath);
    instruments.set(symbol, instrument);
  }
  const tradingDays = buildCalendar(instruments);
  align(instruments, tradingDays);
  return { instruments, tradingDays };
}

async function runFullMVPPipeline() {
  console.log("==================================================================");
  console.log("=== ReQuant Complete MVP E2E Assembly Pipeline (Closed Loop) ===");
  console.log("==================================================================");

  // 1. Natural Language to DSL Compilation
  const prompt = "ETF 轮动策略，包含 ETF_A 和 ETF_B。当大盘风控良好时做多。";
  console.log(`\n[NL Input]: "${prompt}"`);

  // Load sample gold-standard DSL configuration (momentum) to mock LLM translation
  const strategyJsonPath = join(process.cwd(), "examples", "strategies", "momentum.json");
  const strategyJson = await readFile(strategyJsonPath, "utf8");
  const mockClient = {
    complete: async () => strategyJson,
  };

  console.log("[Assembly Step 1]: Compiling Natural Language into Structured DSL...");
  const compilerResult = await nlToDSL(prompt, { client: mockClient });
  const dsl = compilerResult.dsl!;
  console.log(`- Successfully compiled! Strategy Name: "${dsl.name}"`);
  console.log(`- Universe: [${dsl.universe.join(", ")}]`);

  // Force universe to match ETF_A and ETF_B for this precise deterministic run
  dsl.universe = ["ETF_A", "ETF_B"];

  // 2. Load Historical Market Data
  console.log("\n[Assembly Step 2]: Loading offline CSV historical prices...");
  const dataset = await loadExampleData(dsl.universe);
  console.log(`- Loaded historical data for ${dataset.instruments.size} symbols across ${dataset.tradingDays.length} trading days.`);

  // Dynamically resolve valid consecutive trading days from the dataset
  const calendar = dataset.tradingDays;
  const day1 = calendar[10]!; // Initial virtual state reference
  const day2 = calendar[11]!; // First signal day (suggestion created here)
  const day3 = calendar[12]!; // First execution day (fills applied) and second signal day (skip applied)
  const day4 = calendar[13]!; // Second execution day (deviation evaluated)

  console.log(`- Selected valid trading days from calendar:`);
  console.log(`  * Day 1 (Init):      ${day1}`);
  console.log(`  * Day 2 (Signal 1):  ${day2}`);
  console.log(`  * Day 3 (Signal 2):  ${day3}`);
  console.log(`  * Day 4 (Evaluation):${day4}`);

  // 3. Compile DSL to Strategy Function
  console.log("\n[Assembly Step 3]: Compiling DSL to StrategyFn and baseline Risk Rules...");
  const { strategy, indicators } = compile(dsl);

  // 4. Setup Expectation Gap (News Engine Mock)
  console.log("\n[Assembly Step 4]: Constructing News Engine Expectation Gaps...");
  const mockExpectationGaps: ExpectationGap[] = [
    {
      symbol: "ETF_A",
      asOf: day2,
      metric: "priceImplied",
      direction: "beat",
      preRunup: 0.15,
      realizationRisk: "high", // Priced-in: will trigger 50% weight cut in risk hook
      tier: "L1",
      confidence: 0.9,
      explanation: `ETF_A 业绩披露超预期，但由于在 ${day2} 披露前已有 15% 涨幅，存在利好出尽、股价高位估值过高风险。`
    },
    {
      symbol: "ETF_B",
      asOf: day2,
      metric: "netProfit",
      direction: "miss",
      preRunup: 0.05,
      realizationRisk: "high", // Miss & Priced-in: will trigger order dropping
      tier: "L2",
      confidence: 0.85,
      explanation: `ETF_B 净利润不及预期且近期估值维持高位，预期差显著为负，在 ${day2} 触发高风险拦截。`
    }
  ];

  // Build the adapter providers
  const gapProvider = buildExpectationGapProvider(mockExpectationGaps);
  console.log("- Expectation gaps constructed for ETF_A (beat, high-risk) and ETF_B (miss, high-risk).");

  // 5. Instantiate Risk Engine and Inject expectationGap helper
  console.log("\n[Assembly Step 5]: Initializing Risk Decision Engine with multi-layer discipline rules...");
  const riskEngine = new RiskEngine({
    account: { totalExposureLimit: 0.95 },
    instrument: { maxWeightLimit: 0.40 } // Limit individual weight to 40%
  });

  // 6. Run expectation-aware Backtesting
  console.log("\n[Assembly Step 6]: Running backtest with full News Expectation + Risk Engine overlay...");
  const expectationGapHook = {
    check: (intended: any, state: any, ctx: any) => {
      // Inject expectation gap helper into RiskContext for current date
      const richCtx = {
        ...ctx,
        expectationGap: buildRiskExpectationGap(gapProvider, ctx.date)
      };
      return riskEngine.check(intended, state, richCtx);
    }
  };

  const backtestResult = runBacktest(dataset, strategy, {
    initialCash: 100_000,
    cost: dsl.cost,
    risk: expectationGapHook,
    indicators,
  });

  console.log("- Backtest Execution Completed!");
  console.log(`  - Ending Equity: $${backtestResult.equityCurve.at(-1)?.equity.toFixed(2)}`);
  console.log(`  - Total Trades: ${backtestResult.trades.length}`);
  console.log(`  - Generated Risk Decision Cards: ${backtestResult.decisionCards.length}`);

  // Display top risk decision cards from backtest to show the intervention
  const criticalCards = backtestResult.decisionCards.filter(c => c.verdict !== "allow");
  console.log(`  - Critical Interventions (${criticalCards.length}):`);
  const topCriticalCards = criticalCards.slice(0, 10);
  for (const card of topCriticalCards) {
    console.log(`    * [${card.date}] [${card.symbol}] Verdict: ${card.verdict.toUpperCase()} | Reason: ${card.reason}`);
  }

  // 7. Virtual Account Execution Tracking & Drift Monitoring
  console.log("\n[Assembly Step 7]: Initializing Virtual Account Engine & Simulating Executions...");
  const store = new MemoryAccountStore();
  const vacEngine = new VAccountEngine({
    store,
    dataset,
    newsProvider: (symbol: string, date: string) => {
      const gap = gapProvider(symbol, date);
      return gap ? { direction: gap.direction, realizationRisk: gap.realizationRisk, tier: gap.tier } : undefined;
    }
  });

  // Register strategy and custom risk hook
  vacEngine.registerCompiledStrategy("strat_assembly", strategy, expectationGapHook);

  // Create Virtual Account starting on Day 2
  const acc = await vacEngine.create({
    id: "va_assembly",
    name: "总装演示虚拟账户",
    strategyId: "strat_assembly",
    strategySource: "self_built", // Must be self-built (PRD redline check)
    initialCash: 100_000,
    createdAt: day2
  });
  console.log(`- Created strategy virtual account "${acc.name}" with $${acc.initialCash} initial cash.`);

  // Step 7.1: Advance to Day 2 (Generates daily Suggestion)
  console.log(`\n[Simulation Step 7.1]: Advancing virtual account to signal date '${day2}'...`);
  const suggestions = await vacEngine.advanceTo(acc.id, day2);
  const suggest = suggestions[0];
  console.log(`- Suggestion generated with ${suggest.intendedOrders.length} intended orders.`);
  console.log(`  - Decision verdict: ${suggest.riskDecision.level.toUpperCase()}`);
  for (const card of suggest.decisionCards) {
    console.log(`    * Card: [${card.symbol}] Action: ${card.action} | Reason: ${card.reason}`);
  }

  // Step 7.2: Generate OrderDraft with Round Lot Alignment for A-shares
  console.log(`\n[Simulation Step 7.2]: Compiling Suggestion to OrderDraft (A-Share 100-Share Lot alignment)...`);
  const draft = await vacEngine.getDraft(acc.id, day2);
  console.log(`- Passed Risk Check: ${draft.passedRiskCheck}`);
  console.log(`- Generated Draft Orders (${draft.orders.length}):`);
  for (const order of draft.orders) {
    console.log(`    * [Draft] ${order.side.toUpperCase()} ${order.symbol} | Qty: ${order.qty} shares | Price: ${order.estPrice} | Est Cost: $${order.estCost.toFixed(2)}`);
  }

  // Step 7.3: Confirm partial manual fill (causing deviation)
  console.log(`\n[Simulation Step 7.3]: Confirming manual fills with real execution slippage...`);
  // Let's fetch the actual price on day 3 open for ETF_A to be extremely realistic
  const etfABarOnDay3 = dataset.instruments.get("ETF_A")?.bars.find(b => b.date === day3);
  const fillPrice = etfABarOnDay3?.open ?? 10.0;
  
  // Suggestion wanted buy of ETF_A. Let's execute only 3000 shares instead of the full drafted amount to simulate partial execution.
  const realFills: RealFill[] = [
    { accountId: acc.id, date: day2, symbol: "ETF_A", side: "buy", qty: 3000, price: fillPrice },
  ];
  await vacEngine.confirm(acc.id, day2, realFills);
  console.log("- Fills confirmed in real portfolio.");

  // Check deviation immediately on next open (day 3)
  const dev1 = await vacEngine.deviation(acc.id, day3);
  console.log(`- Deviation checked on ${day3}: Recommendation: ${dev1.recommendation.toUpperCase()} | Weight Deviation: ${(dev1.weightDeviation * 100).toFixed(2)}%`);

  // Step 7.4: Advance to Day 3 and SKIP suggestion (creating major mismatch)
  console.log(`\n[Simulation Step 7.4]: Advancing to '${day3}' and skipping suggestion...`);
  await vacEngine.advanceTo(acc.id, day3);
  await vacEngine.skip(acc.id, day3);
  console.log("- Suggestion skipped by user. Shadow account auto-rebalanced, while real account remained stagnant.");

  // Step 7.5: Measure severe deviation on Day 4
  console.log(`\n[Simulation Step 7.5]: Measuring multi-dimensional deviation on '${day4}'...`);
  const dev2 = await vacEngine.deviation(acc.id, day4);
  console.log(`- Results:`);
  console.log(`  - Weight Deviation:   ${(dev2.weightDeviation * 100).toFixed(2)}%`);
  console.log(`  - Exposure Deviation: ${(dev2.exposureDeviation * 100).toFixed(2)}%`);
  console.log(`  - Return Deviation:   ${(dev2.returnDeviation * 100).toFixed(2)}%`);
  console.log(`  - Recommendation:     ${dev2.recommendation.toUpperCase()}`);
  console.log(`  - Rationale:          "${dev2.rationale}"`);
  console.log(`  - Top Contributors:`);
  for (const contrib of dev2.topContributors) {
    console.log(`    * [${contrib.symbol}] Magnitude: ${(contrib.magnitude * 100).toFixed(2)}% | Reason: ${contrib.reason}`);
  }

  // 8. Generate E2E JSON Summary
  console.log("\n[Assembly Step 8]: Packaging pipeline metadata into repeatable offline JSON summary...");
  const summary = {
    timestamp: new Date().toISOString(),
    prompt,
    strategy: {
      name: dsl.name,
      universe: dsl.universe,
    },
    expectationGaps: mockExpectationGaps,
    backtest: {
      initialCash: 100000,
      endingEquity: backtestResult.equityCurve.at(-1)?.equity,
      totalTrades: backtestResult.trades.length,
      metrics: backtestResult.metrics,
      decisionCardsCount: backtestResult.decisionCards.length,
      criticalInterventions: criticalCards.slice(0, 5),
    },
    vaccount: {
      accountId: acc.id,
      name: acc.name,
      initialCash: acc.initialCash,
      currentStatus: acc.status,
      deviationAfterConfirm: {
        date: day3,
        weightDeviation: dev1.weightDeviation,
        recommendation: dev1.recommendation,
      },
      deviationAfterSkip: {
        date: day4,
        weightDeviation: dev2.weightDeviation,
        recommendation: dev2.recommendation,
        rationale: dev2.rationale,
        topContributors: dev2.topContributors,
      }
    }
  };

  const outputPath = join(process.cwd(), "examples", "full-mvp-summary.json");
  await writeFile(outputPath, JSON.stringify(summary, null, 2), "utf8");
  console.log(`- JSON summary written successfully to: ${outputPath}`);
  console.log("\n==================================================================");
  console.log("=== ReQuant Complete Closed Loop MVP Completed Successfully ===");
  console.log("==================================================================");
}

runFullMVPPipeline().catch(err => {
  console.error("Assembly pipeline failed:", err);
  process.exit(1);
});
