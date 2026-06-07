import type { ExpectationGap } from "../types";
import type { FinancialsSource } from "../sources/interfaces";

export async function historicalGap(
  symbol: string,
  period: string,
  asOf: string,
  fin: FinancialsSource
): Promise<ExpectationGap | null> {
  // 1. Fetch actuals
  const reported = await fin.getReported(symbol, period);
  if (!reported || reported.netProfit === undefined) {
    return null; // Missing actuals, fallback to L1
  }
  const actual = reported.netProfit;

  // 2. Determine expected value (Guidance midpoint has priority over Year-Ago)
  let expected: number | undefined = undefined;
  let metric: 'netProfit' | 'revenue' = 'netProfit';

  const guidance = await fin.getGuidance(symbol, period);
  if (guidance && guidance.metric === 'netProfit' && (guidance.low !== undefined || guidance.high !== undefined)) {
    const low = guidance.low ?? guidance.high ?? 0;
    const high = guidance.high ?? guidance.low ?? 0;
    expected = (low + high) / 2;
  } else {
    const yearAgo = await fin.getYearAgo(symbol, period);
    if (yearAgo && yearAgo.netProfit !== undefined) {
      expected = yearAgo.netProfit;
    }
  }

  if (expected === undefined || expected === 0) {
    return null; // No expectation can be determined, fallback to L1
  }

  const gapAbs = actual - expected;
  const gapRel = gapAbs / Math.abs(expected);

  // Default direction classifications
  let direction: 'bigBeat' | 'beat' | 'inline' | 'miss' | 'bigMiss' = 'inline';
  if (gapRel >= 0.10) {
    direction = 'bigBeat';
  } else if (gapRel >= 0.03) {
    direction = 'beat';
  } else if (gapRel <= -0.10) {
    direction = 'bigMiss';
  } else if (gapRel <= -0.03) {
    direction = 'miss';
  }

  return {
    symbol,
    asOf,
    metric: 'netProfit',
    actual,
    expected,
    gapAbs,
    gapRel,
    direction,
    preRunup: 0, // Filled in by analyzer
    realizationRisk: 'low', // Combined by analyzer
    tier: 'L2',
    confidence: 0.65,
  };
}
