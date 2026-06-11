import type { Bar } from "../../../engine/src/types";
import type { DimensionGap } from "../types";
import type { DimensionSource, NewsContext } from "../sources/interfaces";

function priceOf(bar: Bar): number {
  return bar.adjClose ?? bar.close;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rounded(value: number): number {
  return Number(value.toFixed(6));
}

export class PriceImpliedDimensionSource implements DimensionSource {
  readonly dimension = "priceImplied" as const;
  readonly cadence = "companion" as const;

  constructor(private opts: { lookback?: number; highRunupThreshold?: number } = {}) {}

  async compute(symbol: string, asOf: string, ctx: NewsContext): Promise<DimensionGap | null> {
    const lookback = this.opts.lookback ?? 20;
    const highRunupThreshold = this.opts.highRunupThreshold ?? 0.12;
    const history = ctx
      .bars(symbol, lookback + 5)
      .filter((bar) => bar.date <= asOf)
      .sort((left, right) => left.date.localeCompare(right.date));

    if (history.length < 2) {
      return {
        dimension: this.dimension,
        symbol,
        asOf,
        cadence: this.cadence,
        direction: "neutral",
        magnitude: 0,
        realizationRisk: "low",
        confidence: 0.2,
        detail: { preRunup: 0, preRunupRelative: 0, shortReturn: 0 },
      };
    }

    const window = history.slice(Math.max(0, history.length - (lookback + 1)));
    const start = priceOf(window[0]!);
    const end = priceOf(window[window.length - 1]!);
    const preRunup = start > 0 ? end / start - 1 : 0;
    const benchmarkReturn = ctx.benchmark?.(symbol, asOf) ?? 0;
    const preRunupRelative = preRunup - benchmarkReturn;
    const shortAnchor = window[Math.max(0, window.length - 4)]!;
    const shortStart = priceOf(shortAnchor);
    const shortReturn = shortStart > 0 ? end / shortStart - 1 : 0;
    const volumeWindow = window.slice(Math.max(0, window.length - 5));
    const avgVolume = volumeWindow.reduce((sum, bar) => sum + bar.volume, 0) / volumeWindow.length;
    const latestVolume = window[window.length - 1]!.volume;
    const volumeExpansion = avgVolume > 0 ? latestVolume / avgVolume : 1;

    let direction: DimensionGap["direction"] = "neutral";
    let realizationRisk: DimensionGap["realizationRisk"] = "low";
    const magnitude = clamp01(Math.abs(preRunupRelative) / 0.30);

    if (preRunupRelative >= highRunupThreshold) {
      if (shortReturn <= 0.02) {
        direction = "negative";
        realizationRisk = "high";
      } else {
        direction = "positive";
        realizationRisk = volumeExpansion >= 1.2 ? "medium" : "high";
      }
    } else if (preRunupRelative >= 0.05) {
      direction = shortReturn <= 0.01 ? "negative" : "positive";
      realizationRisk = "medium";
    } else if (preRunupRelative <= -0.12) {
      direction = "positive";
      realizationRisk = "low";
    }

    return {
      dimension: this.dimension,
      symbol,
      asOf,
      cadence: this.cadence,
      direction,
      magnitude: rounded(magnitude),
      realizationRisk,
      confidence: history.length >= lookback + 1 ? 0.45 : 0.3,
      detail: {
        preRunup: rounded(preRunup),
        preRunupRelative: rounded(preRunupRelative),
        shortReturn: rounded(shortReturn),
        volumeExpansion: rounded(volumeExpansion),
      },
    };
  }
}
