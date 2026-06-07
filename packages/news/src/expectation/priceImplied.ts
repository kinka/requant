import type { ExpectationGap } from "../types";
import type { DataSet, Bar } from "../../../engine/src/types";

export function priceImpliedGap(
  symbol: string,
  asOf: string,
  ctx: { history(sym: string, lookback?: number): Bar[] },
  dataset?: DataSet
): ExpectationGap {
  const lookbackDays = 20;
  // Fetch lookbackDays + 1 bars so we can compute the return over the past lookbackDays
  const bars = ctx.history(symbol, lookbackDays + 1);
  
  let preRunup = 0;
  if (bars.length >= 2) {
    const startPrice = bars[0].adjClose ?? bars[0].close;
    const endPrice = bars[bars.length - 1].adjClose ?? bars[bars.length - 1].close;
    if (startPrice > 0) {
      preRunup = (endPrice - startPrice) / startPrice;
    }
  }

  // Calculate benchmark runup if dataset is provided
  let preRunupRelative = preRunup;
  if (dataset) {
    let sumBenchmarkRunup = 0;
    let count = 0;
    for (const otherSymbol of dataset.instruments.keys()) {
      // Create a mock mini-history or filter dataset directly to prevent infinite recursion
      const otherBars = dataset.instruments.get(otherSymbol)?.bars.filter(b => b.date <= asOf) ?? [];
      const sliced = otherBars.slice(Math.max(0, otherBars.length - (lookbackDays + 1)));
      if (sliced.length >= 2) {
        const otherStart = sliced[0].adjClose ?? sliced[0].close;
        const otherEnd = sliced[sliced.length - 1].adjClose ?? sliced[sliced.length - 1].close;
        if (otherStart > 0) {
          sumBenchmarkRunup += (otherEnd - otherStart) / otherStart;
          count++;
        }
      }
    }
    if (count > 0) {
      const benchmarkAvg = sumBenchmarkRunup / count;
      preRunupRelative = preRunup - benchmarkAvg;
    }
  }

  // Deduce implied direction and risk based on runup
  let direction: 'bigBeat' | 'beat' | 'inline' | 'miss' | 'bigMiss' = 'inline';
  let realizationRisk: 'high' | 'medium' | 'low' = 'low';

  if (preRunup >= 0.15) {
    direction = 'bigBeat';
    realizationRisk = 'high';
  } else if (preRunup >= 0.05) {
    direction = 'beat';
    realizationRisk = 'medium';
  } else if (preRunup <= -0.15) {
    direction = 'bigMiss';
    realizationRisk = 'low';
  } else if (preRunup <= -0.05) {
    direction = 'miss';
    realizationRisk = 'low';
  }

  return {
    symbol,
    asOf,
    metric: 'priceImplied',
    actual: undefined,
    expected: undefined,
    gapAbs: undefined,
    gapRel: undefined,
    direction,
    preRunup,
    preRunupRelative,
    realizationRisk,
    tier: 'L1',
    confidence: 0.4,
  };
}
