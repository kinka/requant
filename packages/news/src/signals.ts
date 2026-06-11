import type { BacktestConfig, PortfolioSnapshot, StrategyContext, StrategyFn, StrategyOutput } from "../../engine/src/types";
import type { CompositeExpectationGap, ExpectationGap } from "./types";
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

export type CompositeExpectationGapProvider = (symbol: string, today: string) => CompositeExpectationGap | undefined;

export function buildCompositeExpectationGapProvider(gaps: CompositeExpectationGap[]): CompositeExpectationGapProvider {
  const sorted = [...gaps].sort((left, right) => {
    const symbolCmp = left.symbol.localeCompare(right.symbol);
    if (symbolCmp !== 0) return symbolCmp;
    return left.asOf.localeCompare(right.asOf);
  });

  return (symbol: string, today: string) => {
    let latest: CompositeExpectationGap | undefined;
    for (const gap of sorted) {
      if (gap.symbol === symbol && gap.asOf <= today) {
        latest = gap;
      }
    }
    return latest;
  };
}

export function buildCompositeRiskExpectationGap(
  provider: CompositeExpectationGapProvider,
  today: string,
): (symbol: string) => NewsExpectationGap | undefined {
  return (symbol: string) => {
    const gap = provider(symbol, today);
    if (!gap) return undefined;
    return {
      direction: gap.direction,
      realizationRisk: gap.realizationRisk,
      tier: gap.tier ?? "composite",
    };
  };
}

export interface ExpectationGapFilterOptions {
  blockBelowScore?: number;
}

type SignalContext = StrategyContext & {
  expectationGap?: (symbol: string) => CompositeExpectationGap | undefined;
};

function shouldBlock(symbol: string, ctx: StrategyContext, provider: CompositeExpectationGapProvider, threshold: number): boolean {
  const gap = provider(symbol, ctx.today);
  return !!gap && gap.score <= threshold;
}

export function withExpectationGapFilter(
  strategy: StrategyFn,
  provider: CompositeExpectationGapProvider,
  opts: ExpectationGapFilterOptions = {},
): StrategyFn {
  const threshold = opts.blockBelowScore ?? -50;

  return (ctx: StrategyContext): StrategyOutput => {
    const signalCtx: SignalContext = {
      ...ctx,
      expectationGap: (symbol: string) => provider(symbol, ctx.today),
    };
    const output = strategy(signalCtx);

    if (output.kind === "targetWeights") {
      return {
        kind: "targetWeights",
        weights: Object.fromEntries(
          Object.entries(output.weights).filter(([symbol]) => !shouldBlock(symbol, ctx, provider, threshold)),
        ),
      };
    }

    return {
      kind: "orders",
      orders: output.orders.filter((order) => {
        const increasesExposure = order.side === "buy" || (order.targetWeight ?? 0) > 0 || (order.weightDelta ?? 0) > 0;
        return !(increasesExposure && shouldBlock(order.symbol, ctx, provider, threshold));
      }),
    };
  };
}
