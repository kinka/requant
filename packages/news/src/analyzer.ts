import type { CompositeDirection, CompositeExpectationGap, DimensionGap, DimensionId, RealizationRisk } from "./types";
import type { NewsContext } from "./sources/interfaces";
import { getDefaultDimensionRegistry, type DimensionRegistryEntry, type RegistryOptions } from "./dimensions/registry";

export interface AnalyzerOptions extends RegistryOptions {
  registry?: DimensionRegistryEntry[];
}

function signedMagnitude(gap: DimensionGap): number {
  if (gap.direction === "positive") return gap.magnitude;
  if (gap.direction === "negative") return -gap.magnitude;
  return 0;
}

function directionFromScore(score: number): CompositeDirection {
  if (score >= 65) return "bigBeat";
  if (score >= 20) return "beat";
  if (score <= -65) return "bigMiss";
  if (score <= -20) return "miss";
  return "inline";
}

function riskRank(risk: RealizationRisk): number {
  return risk === "high" ? 3 : risk === "medium" ? 2 : 1;
}

function realizationRisk(score: number, dominant: DimensionGap): RealizationRisk {
  if (Math.abs(score) >= 50 || dominant.realizationRisk === "high") return "high";
  if (Math.abs(score) >= 20 || dominant.realizationRisk === "medium") return "medium";
  return "low";
}

function numericDetail(gap: DimensionGap, key: string): number | undefined {
  const value = gap.detail[key];
  return typeof value === "number" ? value : undefined;
}

function stringDetail(gap: DimensionGap, key: string): string | undefined {
  const value = gap.detail[key];
  return typeof value === "string" ? value : undefined;
}

export async function analyzeComposite(
  symbol: string,
  asOf: string,
  ctx: NewsContext,
  opts: AnalyzerOptions = {},
): Promise<CompositeExpectationGap> {
  const registry = opts.registry ?? getDefaultDimensionRegistry(opts);
  const contributing: DimensionGap[] = [];
  const contributionByDimension = new Map<DimensionId, number>();
  let numerator = 0;
  let denominator = 0;

  for (const entry of registry) {
    const gap = await entry.source.compute(symbol, asOf, ctx);
    if (!gap) continue;
    const effectiveWeight = entry.weight * gap.confidence;
    const contribution = signedMagnitude(gap) * effectiveWeight;
    contributionByDimension.set(gap.dimension, contribution);
    numerator += contribution;
    denominator += effectiveWeight;
    contributing.push(gap);
  }

  if (contributing.length === 0) {
    throw new Error(`No expectation-gap dimensions available for ${symbol} as of ${asOf}`);
  }

  contributing.sort((left, right) => left.dimension.localeCompare(right.dimension));
  const score = Number((denominator > 0 ? (numerator / denominator) * 100 : 0).toFixed(0));
  const dominant = [...contributing].sort((left, right) => {
    const contributionDiff = Math.abs(contributionByDimension.get(right.dimension) ?? 0) - Math.abs(contributionByDimension.get(left.dimension) ?? 0);
    if (Math.abs(contributionDiff) > 1e-12) return contributionDiff;
    const riskDiff = riskRank(right.realizationRisk) - riskRank(left.realizationRisk);
    if (riskDiff !== 0) return riskDiff;
    return left.dimension.localeCompare(right.dimension);
  })[0]!;
  const priceImplied = contributing.find((gap) => gap.dimension === "priceImplied");
  const preRunup = numericDetail(priceImplied ?? dominant, "preRunup") ?? 0;
  const earnings = contributing.find((gap) => gap.dimension === "earnings");
  const tier = stringDetail(earnings ?? dominant, "tier") as CompositeExpectationGap["tier"] | undefined;

  return {
    symbol,
    asOf,
    score,
    direction: directionFromScore(score),
    realizationRisk: realizationRisk(score, dominant),
    dominantDimension: dominant.dimension,
    cadence: dominant.cadence,
    contributing,
    preRunup,
    tier,
  };
}

export const analyze = analyzeComposite;
