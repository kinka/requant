import type { DataSet, Bar } from "../../engine/src/types";

export interface GroupStudyMetrics {
  avgReturn: number;
  avgExcessReturn: number;
  winRate: number;
  sampleCount: number;
  insufficient: boolean;
}

export interface EventStudyReport {
  windows: number[];
  groups: Record<string, Record<number, GroupStudyMetrics>>; // groupName -> window -> metrics
  crossTab: Record<'highRunup' | 'lowRunup', Record<string, Record<number, GroupStudyMetrics>>>;
}

export function eventStudy(
  events: { symbol: string; date: string; group: string; preRunup: number }[],
  dataset: DataSet,
  windows: number[] = [1, 5, 20],
  minSamples: number = 5,
  runupThreshold: number = 0.05
): EventStudyReport {
  
  // Exclude events beyond dataset calendar range
  const validEvents = events.filter(ev => dataset.tradingDays.includes(ev.date));

  // Helper to calculate forward return for a single symbol over a window starting at event date index
  function getForwardReturn(symbol: string, date: string, window: number): { ret: number; benchmarkRet: number } | null {
    const calendar = dataset.tradingDays;
    const startIndex = calendar.indexOf(date);
    if (startIndex < 0) return null;

    const endIndex = Math.min(calendar.length - 1, startIndex + window);
    if (endIndex <= startIndex) return null;

    const startDate = calendar[startIndex];
    const endDate = calendar[endIndex];

    // Helper to get prices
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

    // Calculate benchmark (average of all other assets over the same index window)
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

    return { ret, benchmarkRet };
  }

  // Helper to compile metrics for a subset of events
  function compileMetricsForSet(subset: typeof events, window: number): GroupStudyMetrics {
    const count = subset.length;
    if (count < minSamples) {
      return {
        avgReturn: 0,
        avgExcessReturn: 0,
        winRate: 0,
        sampleCount: count,
        insufficient: true
      };
    }

    let totalRet = 0;
    let totalExcess = 0;
    let winCount = 0;
    let validCount = 0;

    for (const ev of subset) {
      const res = getForwardReturn(ev.symbol, ev.date, window);
      if (res !== null) {
        totalRet += res.ret;
        totalExcess += (res.ret - res.benchmarkRet);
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
        sampleCount: count,
        insufficient: true
      };
    }

    return {
      avgReturn: totalRet / validCount,
      avgExcessReturn: totalExcess / validCount,
      winRate: winCount / validCount,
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
    crossTab.highRunup[gName] = {};
    crossTab.lowRunup[gName] = {};

    const groupEvents = validEvents.filter(e => e.group === gName);
    const highRunupEvents = groupEvents.filter(e => e.preRunup >= runupThreshold);
    const lowRunupEvents = groupEvents.filter(e => e.preRunup < runupThreshold);

    for (const w of windows) {
      reportGroups[gName][w] = compileMetricsForSet(groupEvents, w);
      crossTab.highRunup[gName][w] = compileMetricsForSet(highRunupEvents, w);
      crossTab.lowRunup[gName][w] = compileMetricsForSet(lowRunupEvents, w);
    }
  }

  return {
    windows,
    groups: reportGroups,
    crossTab
  };
}
