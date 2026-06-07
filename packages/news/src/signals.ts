import type { ExpectationGap } from "./types";
import type { NewsExpectationGap } from "../../risk/src/types";

/**
 * Builds a provider that queries the latest expectation gap for a symbol up to a specific date.
 */
export function buildExpectationGapProvider(gaps: ExpectationGap[]): (symbol: string, today: string) => ExpectationGap | undefined {
  return (symbol: string, today: string) => {
    // Find gaps for symbol where asOf <= today
    const matches = gaps.filter(g => g.symbol === symbol && g.asOf <= today);
    if (matches.length === 0) return undefined;
    
    // Sort descending by asOf to get the most recent one
    matches.sort((a, b) => b.asOf.localeCompare(a.asOf));
    return matches[0];
  };
}

/**
 * Builds the expectationGap helper for RiskContext at a specific date.
 */
export function buildRiskExpectationGap(
  provider: (symbol: string, today: string) => ExpectationGap | undefined,
  today: string
): (symbol: string) => NewsExpectationGap | undefined {
  return (symbol: string) => {
    const gap = provider(symbol, today);
    if (!gap) return undefined;
    return {
      direction: gap.direction,
      realizationRisk: gap.realizationRisk,
      tier: gap.tier,
    };
  };
}
