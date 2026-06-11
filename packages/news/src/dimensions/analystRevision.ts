import type { Bar } from "../../../engine/src/types";
import type { DimensionGap } from "../types";
import type { AnalystData, DimensionSource, NewsContext } from "../sources/interfaces";

function priceOf(bar: Bar): number {
  return bar.adjClose ?? bar.close;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

function revisionSign(data: AnalystData): number {
  const trendScore = data.ratingTrend === "up" ? 1 : data.ratingTrend === "down" ? -1 : 0;
  const targetScore = Math.sign(data.targetPriceChange ?? 0);
  return trendScore !== 0 ? trendScore : targetScore;
}

export class AnalystRevisionDimensionSource implements DimensionSource {
  readonly dimension = "analystRevision" as const;
  readonly cadence = "companion" as const;

  constructor(private opts: { lookback?: number } = {}) {}

  async compute(symbol: string, asOf: string, ctx: NewsContext): Promise<DimensionGap | null> {
    const data = await (ctx.analystSnapshot?.(symbol, asOf) ?? null);
    if (!data) return null;

    const lookback = this.opts.lookback ?? 5;
    const bars = ctx
      .bars(symbol, lookback + 1)
      .filter((bar) => bar.date <= asOf)
      .sort((left, right) => left.date.localeCompare(right.date));
    const start = bars[0] ? priceOf(bars[0]) : 0;
    const end = bars.at(-1) ? priceOf(bars.at(-1)!) : start;
    const priceReturn = start > 0 ? end / start - 1 : 0;

    const sign = revisionSign(data);
    const revisionCount = data.revisionCount30d ?? 0;
    const targetChangeAbs = Math.abs(data.targetPriceChange ?? 0);
    const magnitude = clamp01(targetChangeAbs * 2.2 + Math.min(revisionCount, 5) * 0.08);

    let direction: DimensionGap["direction"] = "neutral";
    let realizationRisk: DimensionGap["realizationRisk"] = "low";
    if (sign > 0) {
      direction = "positive";
      realizationRisk = priceReturn >= 0.15 ? "medium" : "low";
    } else if (sign < 0) {
      direction = "negative";
      realizationRisk = priceReturn >= 0.10 ? "high" : "medium";
    }

    return {
      dimension: this.dimension,
      symbol,
      asOf,
      cadence: this.cadence,
      direction,
      magnitude: rounded(magnitude),
      realizationRisk,
      confidence: rounded(clamp01(0.45 + Math.min(revisionCount, 5) * 0.06)),
      detail: {
        ratingTrend: data.ratingTrend ?? "flat",
        targetPriceChange: rounded(data.targetPriceChange ?? 0),
        revisionCount30d: revisionCount,
        priceReturn: rounded(priceReturn),
      },
    };
  }
}
