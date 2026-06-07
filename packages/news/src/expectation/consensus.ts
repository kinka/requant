import type { ExpectationGap } from "../types";
import type { ExpectationSource } from "../sources/interfaces";

export async function consensusGap(
  symbol: string,
  metric: 'revenue' | 'netProfit' | 'eps',
  asOf: string,
  exp: ExpectationSource,
  actualValue: number
): Promise<ExpectationGap | null> {
  const consensus = await exp.getConsensus(symbol, metric, asOf);
  if (!consensus || consensus.value === undefined || consensus.value === 0) {
    return null; // Missing consensus expectation, fallback to L2
  }

  const expected = consensus.value;
  const gapAbs = actualValue - expected;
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

  // Confidence based on analyst count
  const confidence = Math.min(0.95, 0.80 + (consensus.analystCount ?? 0) * 0.01);

  return {
    symbol,
    asOf,
    metric,
    actual: actualValue,
    expected,
    gapAbs,
    gapRel,
    direction,
    preRunup: 0, // Filled in by analyzer
    realizationRisk: 'low', // Combined by analyzer
    tier: 'L3',
    confidence,
  };
}
