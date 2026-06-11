import type { Bar } from "../../../engine/src/types";
import type { DimensionGap } from "../types";
import type { DimensionSource, FundFlowData, NewsContext } from "../sources/interfaces";

function priceOf(bar: Bar): number {
  return bar.adjClose ?? bar.close;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

function netFlow(data: FundFlowData): number {
  return (data.northbound ?? 0) + (data.bigOrderNet ?? 0) + (data.lhbNet ?? 0);
}

export class FundFlowDimensionSource implements DimensionSource {
  readonly dimension = "fundFlow" as const;
  readonly cadence = "companion" as const;

  constructor(private opts: { lookback?: number } = {}) {}

  async compute(symbol: string, asOf: string, ctx: NewsContext): Promise<DimensionGap | null> {
    const data = await (ctx.fundFlow?.(symbol, asOf) ?? null);
    if (!data) return null;

    const lookback = this.opts.lookback ?? 5;
    const bars = ctx
      .bars(symbol, lookback + 1)
      .filter((bar) => bar.date <= asOf)
      .sort((left, right) => left.date.localeCompare(right.date));
    const start = bars[0] ? priceOf(bars[0]) : 0;
    const end = bars.at(-1) ? priceOf(bars.at(-1)!) : start;
    const priceReturn = start > 0 ? end / start - 1 : 0;
    const net = netFlow(data);
    const denominator = data.turnover && data.turnover > 0 ? data.turnover : 100_000_000;
    const netRatio = net / denominator;

    let direction: DimensionGap["direction"] = "neutral";
    let realizationRisk: DimensionGap["realizationRisk"] = "low";
    let divergence = "none";

    if (netRatio >= 0.15 && priceReturn < 0.02) {
      direction = "positive";
      realizationRisk = "medium";
      divergence = "inflowNoPriceReaction";
    } else if (netRatio < -0.05 && priceReturn >= 0.05) {
      direction = "negative";
      realizationRisk = "high";
      divergence = "runupWithOutflow";
    } else if (netRatio >= 0.08) {
      direction = "positive";
      realizationRisk = "low";
    } else if (netRatio <= -0.08) {
      direction = "negative";
      realizationRisk = "medium";
    }

    return {
      dimension: this.dimension,
      symbol,
      asOf,
      cadence: this.cadence,
      direction,
      magnitude: rounded(clamp01(Math.abs(netRatio) * 1.5 + Math.abs(priceReturn) * 0.5)),
      realizationRisk,
      confidence: data.turnover && data.turnover > 0 ? 0.6 : 0.45,
      detail: {
        northbound: data.northbound ?? 0,
        bigOrderNet: data.bigOrderNet ?? 0,
        lhbNet: data.lhbNet ?? 0,
        turnover: data.turnover ?? 0,
        netFlow: rounded(net),
        netRatio: rounded(netRatio),
        priceReturn: rounded(priceReturn),
        divergence,
      },
    };
  }
}
