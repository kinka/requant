import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { nlToDSL } from "../packages/dsl/src/nl-compiler";
import { validate } from "../packages/dsl/src/validate";
import { compile } from "../packages/dsl/src/compile";
import { loadCsv } from "../scripts/gen-sample-data";
import { runBacktest } from "../packages/engine/src/engine";
import { buildCalendar, align } from "../packages/engine/src";
import type { DataSet, Instrument } from "../packages/engine/src/types";

async function loadExampleData(universe: string[]): Promise<DataSet> {
  const instruments = new Map<string, Instrument>();
  for (const symbol of universe) {
    const instrument = await loadCsv(join(process.cwd(), "examples", "data", `${symbol}.csv`));
    instruments.set(symbol, instrument);
  }
  const tradingDays = buildCalendar(instruments);
  align(instruments, tradingDays);
  return { instruments, tradingDays };
}

async function runE2E() {
  console.log("=== Starting ReQuant Offline E2E Backtesting Pipeline ===");

  // 1. Natural Language input
  const prompt = "ETF 轮动，每月选过去3个月涨幅最好的两个，市场跌破200日均线空仓。标的池包含 ETF_A, ETF_B, ETF_C, ETF_D, ETF_E";
  console.log(`\n[Input Prompt]: "${prompt}"`);

  // 2. Load the gold-standard DSL JSON to mock the LLM response
  const strategyJsonPath = join(process.cwd(), "examples", "strategies", "momentum.json");
  const strategyJson = await readFile(strategyJsonPath, "utf8");

  // Mock LLM client that returns the JSON from file
  const mockClient = {
    complete: async (systemPrompt: string, userPrompt: string) => {
      return strategyJson;
    },
  };

  // 3. Translate NL to DSL
  console.log("\n[Pipeline Step 1]: Compiling NL to DSL...");
  const compilerResult = await nlToDSL(prompt, { client: mockClient });
  if (compilerResult.clarifications) {
    console.error("Compilation failed with clarifications:", compilerResult.clarifications);
    process.exit(1);
  }

  const dsl = compilerResult.dsl!;
  console.log(`Successfully compiled! Strategy Name: "${dsl.name}"`);

  // 4. Validate DSL
  console.log("\n[Pipeline Step 2]: Validating DSL schema & semantics...");
  const validationResult = validate(dsl);
  if (!validationResult.ok) {
    console.error("Validation failed:", validationResult.errors);
    process.exit(1);
  }
  console.log("Validation passed successfully!");

  // 5. Compile DSL to executable strategy + risk hooks
  console.log("\n[Pipeline Step 3]: Compiling DSL to StrategyFn and RiskHook...");
  const { strategy, risk, indicators } = compile(dsl);
  console.log(`Generated ${indicators.length} indicators for pre-computation.`);

  // 6. Load synthetic CSV data
  console.log("\n[Pipeline Step 4]: Loading instrument historical data from CSV...");
  const dataset = await loadExampleData(dsl.universe);
  console.log(`Loaded ${dataset.instruments.size} instruments. Total trading days: ${dataset.tradingDays.length}`);

  // 7. Run Backtest
  console.log("\n[Pipeline Step 5]: Executing backtest engine...");
  const backtestResult = runBacktest(dataset, strategy, {
    initialCash: 100_000,
    cost: dsl.cost,
    risk,
    indicators,
  });

  // 8. Output Results
  console.log("\n[Pipeline Step 6]: Backtest Execution Results:");
  console.log("--------------------------------------------------");
  console.log(`Starting Equity: $100,000.00`);
  const endingEquity = backtestResult.equityCurve.at(-1)?.equity ?? 100000;
  console.log(`Ending Equity:   $${endingEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  console.log(`Total Trades:    ${backtestResult.trades.length}`);
  console.log(`Decision Cards:  ${backtestResult.decisionCards.length}`);
  console.log("--------------------------------------------------");
  console.log("Performance Metrics:");
  console.log(JSON.stringify(backtestResult.metrics, null, 2));
  console.log("--------------------------------------------------");
  console.log("=== ReQuant Offline E2E Completed Successfully ===\n");
}

runE2E().catch((err) => {
  console.error("E2E Pipeline crashed:", err);
  process.exit(1);
});
