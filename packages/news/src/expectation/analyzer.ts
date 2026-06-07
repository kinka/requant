import type { StructuredNews, ExpectationGap } from "../types";
import type { FinancialsSource, ExpectationSource } from "../sources/interfaces";
import type { DataSet, Bar } from "../../../engine/src/types";
import { priceImpliedGap } from "./priceImplied";
import { historicalGap } from "./historical";
import { consensusGap } from "./consensus";

export async function analyze(
  symbol: string,
  event: StructuredNews,
  ctx: { history(sym: string, lookback?: number): Bar[] },
  sources: { fin: FinancialsSource; exp: ExpectationSource },
  dataset?: DataSet,
  config?: {
    beatThreshold?: number;     // e.g. 0.03
    bigBeatThreshold?: number;  // e.g. 0.10
    runupThreshold?: number;    // e.g. 0.12
  }
): Promise<ExpectationGap> {
  const asOf = event.raw.publishTime.split("T")[0]!;
  const rawReported = event.raw.reported;
  
  const beatVal = config?.beatThreshold ?? 0.03;
  const bigBeatVal = config?.bigBeatThreshold ?? 0.10;
  const runupVal = config?.runupThreshold ?? 0.12;

  let gap: ExpectationGap | null = null;

  // Compute L1 price-implied parameters first (preRunup is always needed!)
  const l1Gap = priceImpliedGap(symbol, asOf, ctx, dataset);

  // Determine period to look up (if available)
  const period = rawReported?.period;

  if (period && rawReported?.netProfit !== undefined) {
    const actualVal = rawReported.netProfit;

    // 1. Try L3 Consensus
    gap = await consensusGap(symbol, 'netProfit', asOf, sources.exp, actualVal);

    // 2. If L3 fails, try L2 Historical
    if (!gap) {
      gap = await historicalGap(symbol, period, asOf, sources.fin);
    }
  }

  // 3. If L3 and L2 are not available, use L1 Price Implied
  if (!gap) {
    gap = l1Gap;
  } else {
    // Enrich L3/L2 gap with L1 preRunup values
    gap.preRunup = l1Gap.preRunup;
    gap.preRunupRelative = l1Gap.preRunupRelative;

    // Recompute direction for L3/L2 gaps using standard or custom thresholds
    if (gap.gapRel !== undefined) {
      const rel = gap.gapRel;
      if (rel >= bigBeatVal) {
        gap.direction = 'bigBeat';
      } else if (rel >= beatVal) {
        gap.direction = 'beat';
      } else if (rel <= -bigBeatVal) {
        gap.direction = 'bigMiss';
      } else if (rel <= -beatVal) {
        gap.direction = 'miss';
      } else {
        gap.direction = 'inline';
      }
    }
  }

  // 4. Calculate realizationRisk combined with preRunup
  // - High runup preceding any event is risky
  if (gap.preRunup >= runupVal) {
    if (gap.direction === 'bigBeat' || gap.direction === 'beat') {
      gap.realizationRisk = 'high'; // Priced in / Sell the news
    } else {
      gap.realizationRisk = 'high'; // Bubble burst / Severe disappointment
    }
  } else if (gap.direction === 'bigMiss' || gap.direction === 'miss') {
    if (gap.preRunup >= 0.05) {
      gap.realizationRisk = 'high';
    } else {
      gap.realizationRisk = 'medium';
    }
  } else {
    gap.realizationRisk = 'low';
  }

  // 5. Overwrite StructuredNews direction based on gap outcome
  if (gap.direction === 'bigBeat' || gap.direction === 'beat') {
    event.direction = 'positive';
  } else if (gap.direction === 'bigMiss' || gap.direction === 'miss') {
    event.direction = 'negative';
  } else if (gap.direction === 'inline') {
    event.direction = 'neutral';
  }

  return gap;
}
