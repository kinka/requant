import type { DataSet, Bar } from "../../engine/src/types";
import type { CompositeExpectationGap, DimensionId } from "./types";

export interface GroupStudyMetrics {
  avgReturn: number;
  avgExcessReturn: number;
  winRate: number;
  maxDrawdown: number;
  sampleCount: number;
  insufficient: boolean;
}

export interface EventStudyReport {
  windows: number[];
  groups: Record<string, Record<number, GroupStudyMetrics>>; // groupName -> window -> metrics
  crossTab: Record<'highRunup' | 'lowRunup', Record<string, Record<number, GroupStudyMetrics>>>;
}

export type LegacyEventStudyEvent = { symbol: string; date: string; group: string; preRunup: number; dimension?: DimensionId };
export type CompositeEventStudyEvent = { symbol: string; date: string; composite: CompositeExpectationGap };
export type EventStudyEvent = LegacyEventStudyEvent | CompositeEventStudyEvent;

export interface EventStudyOptions {
  dimension?: DimensionId;
}

export interface ForwardReturnResult {
  ret: number;
  benchmarkRet: number;
  drawdown: number;
}

// Forward return from event-date close to event-date+window close, with
// equal-weight benchmark across all dataset instruments and path drawdown.
export function computeForwardReturn(
  dataset: DataSet,
  symbol: string,
  date: string,
  window: number,
): ForwardReturnResult | null {
  const calendar = dataset.tradingDays;
  const startIndex = calendar.indexOf(date);
  if (startIndex < 0) return null;

  const endIndex = Math.min(calendar.length - 1, startIndex + window);
  if (endIndex <= startIndex) return null;

  const startDate = calendar[startIndex]!;
  const endDate = calendar[endIndex]!;

  function getPriceAtDate(sym: string, dt: string): number | null {
    const bars = dataset.instruments.get(sym)?.bars;
    if (!bars) return null;
    const bar = bars.find(b => b.date === dt);
    if (!bar) return null;
    return bar.adjClose ?? bar.close;
  }

  const startPrice = getPriceAtDate(symbol, startDate);
  const endPrice = getPriceAtDate(symbol, endDate);
  if (startPrice === null || endPrice === null || startPrice <= 0) return null;

  const ret = (endPrice - startPrice) / startPrice;
  let drawdown = 0;
  for (let i = startIndex + 1; i <= endIndex; i++) {
    const pathDate = calendar[i]!;
    const pathPrice = getPriceAtDate(symbol, pathDate);
    if (pathPrice !== null) {
      drawdown = Math.min(drawdown, (pathPrice - startPrice) / startPrice);
    }
  }

  let bSum = 0;
  let bCount = 0;
  for (const otherSym of dataset.instruments.keys()) {
    const oStart = getPriceAtDate(otherSym, startDate);
    const oEnd = getPriceAtDate(otherSym, endDate);
    if (oStart !== null && oEnd !== null && oStart > 0) {
      bSum += (oEnd - oStart) / oStart;
      bCount++;
    }
  }
  const benchmarkRet = bCount > 0 ? bSum / bCount : 0;

  return { ret, benchmarkRet, drawdown };
}

interface NormalizedEvent {
  symbol: string;
  date: string;
  group: string;
  preRunup: number;
  dimensions: Set<DimensionId>;
}

function normalizeEvent(event: EventStudyEvent): NormalizedEvent {
  if ("composite" in event) {
    return {
      symbol: event.symbol,
      date: event.date,
      group: event.composite.direction,
      preRunup: event.composite.preRunup,
      dimensions: new Set([
        event.composite.dominantDimension,
        ...event.composite.contributing.map((gap) => gap.dimension),
      ]),
    };
  }
  return {
    symbol: event.symbol,
    date: event.date,
    group: event.group,
    preRunup: event.preRunup,
    dimensions: new Set(event.dimension ? [event.dimension] : []),
  };
}

export function eventStudy(
  events: EventStudyEvent[],
  dataset: DataSet,
  windows: number[] = [1, 5, 20],
  minSamples: number = 5,
  runupThreshold: number = 0.05,
  opts: EventStudyOptions = {},
): EventStudyReport {
  
  // Exclude events beyond dataset calendar range
  const validEvents = events
    .map(normalizeEvent)
    .filter((ev) => dataset.tradingDays.includes(ev.date))
    .filter((ev) => !opts.dimension || ev.dimensions.has(opts.dimension));

  // Helper to compile metrics for a subset of events
  function compileMetricsForSet(subset: NormalizedEvent[], window: number): GroupStudyMetrics {
    const count = subset.length;
    if (count < minSamples) {
      return {
        avgReturn: 0,
        avgExcessReturn: 0,
        winRate: 0,
        maxDrawdown: 0,
        sampleCount: count,
        insufficient: true
      };
    }

    let totalRet = 0;
    let totalExcess = 0;
    let totalDrawdown = 0;
    let winCount = 0;
    let validCount = 0;

    for (const ev of subset) {
      const res = computeForwardReturn(dataset, ev.symbol, ev.date, window);
      if (res !== null) {
        totalRet += res.ret;
        totalExcess += (res.ret - res.benchmarkRet);
        totalDrawdown += res.drawdown;
        if (res.ret > 0) {
          winCount++;
        }
        validCount++;
      }
    }

    if (validCount === 0) {
      return {
        avgReturn: 0,
        avgExcessReturn: 0,
        winRate: 0,
        maxDrawdown: 0,
        sampleCount: count,
        insufficient: true
      };
    }

    return {
      avgReturn: totalRet / validCount,
      avgExcessReturn: totalExcess / validCount,
      winRate: winCount / validCount,
      maxDrawdown: totalDrawdown / validCount,
      sampleCount: count,
      insufficient: false
    };
  }

  const reportGroups: Record<string, Record<number, GroupStudyMetrics>> = {};
  const crossTab: Record<'highRunup' | 'lowRunup', Record<string, Record<number, GroupStudyMetrics>>> = {
    highRunup: {},
    lowRunup: {}
  };

  // Find all unique group names (e.g. bigBeat, beat, inline, miss, bigMiss)
  const allGroupNames = Array.from(new Set(validEvents.map(e => e.group)));

  for (const gName of allGroupNames) {
    reportGroups[gName] = {};

    const groupEvents = validEvents.filter(e => e.group === gName);
    const highRunupEvents = groupEvents.filter(e => e.preRunup >= runupThreshold);
    const lowRunupEvents = groupEvents.filter(e => e.preRunup < runupThreshold);
    if (highRunupEvents.length > 0) crossTab.highRunup[gName] = {};
    if (lowRunupEvents.length > 0) crossTab.lowRunup[gName] = {};

    for (const w of windows) {
      reportGroups[gName][w] = compileMetricsForSet(groupEvents, w);
      if (crossTab.highRunup[gName]) crossTab.highRunup[gName][w] = compileMetricsForSet(highRunupEvents, w);
      if (crossTab.lowRunup[gName]) crossTab.lowRunup[gName][w] = compileMetricsForSet(lowRunupEvents, w);
    }
  }

  return {
    windows,
    groups: reportGroups,
    crossTab
  };
}
