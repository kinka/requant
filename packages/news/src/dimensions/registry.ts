import type { Cadence, DimensionId } from "../types";
import { DIMENSION_IDS } from "../types";
import type { DimensionSource, NewsContext } from "../sources/interfaces";
import { AnalystRevisionDimensionSource } from "./analystRevision";
import { EarningsDimensionSource } from "./earnings";
import { FundFlowDimensionSource } from "./fundFlow";
import { PriceImpliedDimensionSource } from "./priceImplied";

export interface DimensionRegistryEntry {
  source: DimensionSource;
  weight: number;
  cadence: Cadence;
  placeholder?: boolean;
}

class PlaceholderDimensionSource implements DimensionSource {
  constructor(readonly dimension: DimensionId, readonly cadence: Cadence) {}

  async compute(_symbol: string, _asOf: string, _ctx: NewsContext) {
    // TODO: dimension not in MVP
    return null;
  }
}

const DEFAULT_CADENCE: Record<DimensionId, Cadence> = {
  analystRevision: "companion",
  contract: "event",
  earnings: "event",
  fundFlow: "companion",
  guidanceVsActual: "event",
  ma: "event",
  macro: "companion",
  policy: "event",
  priceImplied: "companion",
  researchIntensity: "companion",
  sectorRelative: "companion",
};

const DEFAULT_WEIGHTS: Record<DimensionId, number> = {
  analystRevision: 1.2,
  contract: 1.6,
  earnings: 2.5,
  fundFlow: 1.0,
  guidanceVsActual: 1.8,
  ma: 1.8,
  macro: 1.4,
  policy: 1.6,
  priceImplied: 1.0,
  researchIntensity: 1.0,
  sectorRelative: 1.0,
};

export interface RegistryOptions {
  earnings?: { period?: string; metric?: "revenue" | "netProfit" | "eps"; allowL1Fallback?: boolean };
}

export function getDefaultDimensionRegistry(opts: RegistryOptions = {}): DimensionRegistryEntry[] {
  const realSources = new Map<DimensionId, DimensionSource>([
    ["analystRevision", new AnalystRevisionDimensionSource()],
    ["earnings", new EarningsDimensionSource({
      period: opts.earnings?.period ?? "2025Q2",
      metric: opts.earnings?.metric,
      allowL1Fallback: opts.earnings?.allowL1Fallback ?? false,
    })],
    ["fundFlow", new FundFlowDimensionSource()],
    ["priceImplied", new PriceImpliedDimensionSource()],
  ]);

  return [...DIMENSION_IDS]
    .sort((left, right) => left.localeCompare(right))
    .map((dimension) => {
      const source = realSources.get(dimension) ?? new PlaceholderDimensionSource(dimension, DEFAULT_CADENCE[dimension]);
      return {
        source,
        cadence: DEFAULT_CADENCE[dimension],
        weight: DEFAULT_WEIGHTS[dimension],
        placeholder: !realSources.has(dimension) || undefined,
      };
    });
}
