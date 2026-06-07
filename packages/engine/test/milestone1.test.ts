import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { loadCsv } from "../../../scripts/gen-sample-data";
import { align, buildCalendar, runBacktest } from "../src";
import type { DataSet, Instrument, StrategyFn } from "../src/types";

async function loadExampleData(): Promise<DataSet> {
  const symbols = ["ETF_A", "ETF_B", "ETF_C", "ETF_D", "ETF_E"];
  const instruments = new Map<string, Instrument>();
  for (const symbol of symbols) {
    const instrument = await loadCsv(join(process.cwd(), "examples", "data", `${symbol}.csv`));
    instruments.set(symbol, instrument);
  }
  const tradingDays = buildCalendar(instruments);
  align(instruments, tradingDays);
  return { instruments, tradingDays };
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

describe("Milestone 1 acceptance", () => {
  it("runs a handwritten SMA strategy on synthetic data deterministically", async () => {
    const data = await loadExampleData();
    const strategy: StrategyFn = (ctx) => {
      const history = ctx.history("ETF_C", 20);
      if (history.length < 20) {
        return { kind: "targetWeights", weights: { ETF_C: 0 } };
      }
      const closes = history.map((bar) => bar.close);
      const sma = average(closes);
      const latest = closes.at(-1)!;
      return { kind: "targetWeights", weights: { ETF_C: latest > sma ? 0.8 : 0 } };
    };
    const config = {
      initialCash: 100_000,
      cost: { commissionRate: 0.0003, minCommission: 5, slippageBps: 5, stampDutyRate: 0.0005 },
    };

    const first = runBacktest(data, strategy, config);
    const second = runBacktest(data, strategy, config);

    expect(first).toEqual(second);
    expect(first.equityCurve.length).toBeGreaterThan(700);
    expect(first.trades.length).toBeGreaterThan(0);
    expect(first.metrics.numTrades).toBe(first.trades.length);
    expect(Number.isFinite(first.metrics.totalReturn)).toBe(true);
  });
});
