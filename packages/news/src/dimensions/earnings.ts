import type { DimensionGap, ReportedFinancials } from "../types";
import type { DimensionSource, FinancialsSource, NewsContext } from "../sources/interfaces";
import { PriceImpliedDimensionSource } from "./priceImplied";

type EarningsMetric = "revenue" | "netProfit" | "eps";
type GapDirection = "bigBeat" | "beat" | "inline" | "miss" | "bigMiss";

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

function valueOf(financials: ReportedFinancials | null, metric: EarningsMetric): number | undefined {
  if (!financials) return undefined;
  return financials[metric];
}

function classify(gapRel: number): GapDirection {
  if (gapRel >= 0.10) return "bigBeat";
  if (gapRel >= 0.03) return "beat";
  if (gapRel <= -0.10) return "bigMiss";
  if (gapRel <= -0.03) return "miss";
  return "inline";
}

function dimensionDirection(gapDirection: GapDirection): DimensionGap["direction"] {
  if (gapDirection === "bigBeat" || gapDirection === "beat") return "positive";
  if (gapDirection === "bigMiss" || gapDirection === "miss") return "negative";
  return "neutral";
}

async function l2Expected(
  financials: FinancialsSource | undefined,
  symbol: string,
  period: string,
  metric: EarningsMetric,
): Promise<number | null> {
  if (!financials) return null;
  const guidance = await financials.getGuidance(symbol, period);
  if (guidance?.metric === metric && guidance.low !== undefined && guidance.high !== undefined) {
    return (guidance.low + guidance.high) / 2;
  }
  const yearAgo = await financials.getYearAgo(symbol, period);
  return valueOf(yearAgo, metric) ?? null;
}

export class EarningsDimensionSource implements DimensionSource {
  readonly dimension = "earnings" as const;
  readonly cadence = "event" as const;
  private priceImplied = new PriceImpliedDimensionSource();

  constructor(private opts: { period: string; metric?: EarningsMetric; allowL1Fallback?: boolean } = { period: "2025Q2", allowL1Fallback: true }) {}

  async compute(symbol: string, asOf: string, ctx: NewsContext): Promise<DimensionGap | null> {
    const metric = this.opts.metric ?? "netProfit";
    const period = this.opts.period;
    const priceGap = await this.priceImplied.compute(symbol, asOf, ctx);
    const preRunup = Number(priceGap?.detail.preRunup ?? 0);
    const reported = await (ctx.financials?.getReported(symbol, period) ?? null);
    const actual = valueOf(reported, metric);

    if (actual === undefined) {
      if (this.opts.allowL1Fallback === false) return null;
      if (!priceGap) return null;
      return {
        ...priceGap,
        dimension: this.dimension,
        cadence: this.cadence,
        confidence: Math.min(priceGap.confidence, 0.35),
        detail: {
          ...priceGap.detail,
          tier: "L1",
          metric,
          period,
          gapDirection: priceGap.direction === "negative" ? "miss" : priceGap.direction === "positive" ? "beat" : "inline",
        },
      };
    }

    const consensus = await (ctx.consensus?.getConsensus(symbol, metric, asOf) ?? null);
    let expected = consensus?.value ?? null;
    let tier: "L2" | "L3" = "L3";
    let confidence = consensus ? clamp01(0.8 + consensus.analystCount * 0.01) : 0;

    if (expected === null) {
      expected = await l2Expected(ctx.financials, symbol, period, metric);
      tier = "L2";
      confidence = 0.62;
    }

    if (expected === null || expected === 0) {
      if (this.opts.allowL1Fallback === false) return null;
      if (!priceGap) return null;
      return {
        ...priceGap,
        dimension: this.dimension,
        cadence: this.cadence,
        confidence: Math.min(priceGap.confidence, 0.35),
        detail: {
          ...priceGap.detail,
          tier: "L1",
          metric,
          period,
          actual,
          gapDirection: priceGap.direction === "negative" ? "miss" : priceGap.direction === "positive" ? "beat" : "inline",
        },
      };
    }

    const gapAbs = actual - expected;
    const gapRel = gapAbs / Math.abs(expected);
    const gapDirection = classify(gapRel);
    const direction = dimensionDirection(gapDirection);
    const magnitude = clamp01(Math.abs(gapRel) / 0.10);
    const miss = direction === "negative";
    const beat = direction === "positive";
    let realizationRisk: DimensionGap["realizationRisk"] = "low";
    if (preRunup >= 0.12 && (miss || beat)) {
      realizationRisk = "high";
    } else if (miss) {
      realizationRisk = preRunup >= 0.05 ? "high" : "medium";
    } else if (preRunup >= 0.12) {
      realizationRisk = "medium";
    }

    return {
      dimension: this.dimension,
      symbol,
      asOf,
      cadence: this.cadence,
      direction,
      magnitude: rounded(magnitude),
      realizationRisk,
      confidence: rounded(confidence),
      detail: {
        tier,
        metric,
        period,
        actual: rounded(actual),
        expected: rounded(expected),
        gapAbs: rounded(gapAbs),
        gapRel: rounded(gapRel),
        gapDirection,
        preRunup: rounded(preRunup),
      },
    };
  }
}
