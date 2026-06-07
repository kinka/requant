import type { Bar, IndicatorSeries, IndicatorSpec, Instrument } from "./types";

function price(bar: Bar): number {
  return bar.adjClose ?? bar.close;
}

function requirePeriod(spec: IndicatorSpec): number {
  if (!spec.period || spec.period <= 0 || !Number.isInteger(spec.period)) {
    throw new Error(`${spec.type} requires a positive integer period`);
  }
  return spec.period;
}

function round(value: number): number {
  return Math.round((value + Number.EPSILON) * 1e12) / 1e12;
}

export function indicatorKey(spec: IndicatorSpec): string {
  if (spec.name) {
    return spec.name;
  }
  return spec.period ? `${spec.type}:${spec.period}` : spec.type;
}

function simpleMovingAverage(values: number[], period: number): IndicatorSeries {
  return values.map((_, index) => {
    if (index < period - 1) {
      return undefined;
    }
    const window = values.slice(index - period + 1, index + 1);
    return round(window.reduce((sum, value) => sum + value, 0) / period);
  });
}

function exponentialMovingAverage(values: number[], period: number): IndicatorSeries {
  const result: IndicatorSeries = Array.from({ length: values.length }, () => undefined);
  if (values.length < period) {
    return result;
  }
  const smoothing = 2 / (period + 1);
  let previous = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  result[period - 1] = round(previous);
  for (let index = period; index < values.length; index += 1) {
    previous = values[index]! * smoothing + previous * (1 - smoothing);
    result[index] = round(previous);
  }
  return result;
}

function relativeStrengthIndex(values: number[], period: number): IndicatorSeries {
  const result: IndicatorSeries = Array.from({ length: values.length }, () => undefined);
  if (values.length <= period) {
    return result;
  }

  let averageGain = 0;
  let averageLoss = 0;
  for (let index = 1; index <= period; index += 1) {
    const change = values[index]! - values[index - 1]!;
    averageGain += Math.max(change, 0);
    averageLoss += Math.max(-change, 0);
  }
  averageGain /= period;
  averageLoss /= period;
  result[period] = averageLoss === 0 ? 100 : round(100 - 100 / (1 + averageGain / averageLoss));

  for (let index = period + 1; index < values.length; index += 1) {
    const change = values[index]! - values[index - 1]!;
    averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
    result[index] = averageLoss === 0 ? 100 : round(100 - 100 / (1 + averageGain / averageLoss));
  }

  return result;
}

function trueRange(bars: Bar[], index: number): number {
  const bar = bars[index]!;
  if (index === 0) {
    return bar.high - bar.low;
  }
  const previousClose = bars[index - 1]!.close;
  return Math.max(bar.high - bar.low, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose));
}

function averageTrueRange(bars: Bar[], period: number): IndicatorSeries {
  const ranges = bars.map((_, index) => trueRange(bars, index));
  return simpleMovingAverage(ranges, period);
}

function rollingReturn(values: number[], period: number): IndicatorSeries {
  return values.map((value, index) => {
    if (index < period) {
      return undefined;
    }
    const base = values[index - period]!;
    if (base === 0) {
      return undefined;
    }
    return round(value / base - 1);
  });
}

export function computeIndicatorSeries(bars: Bar[], spec: IndicatorSpec): IndicatorSeries {
  const values = bars.map(price);
  switch (spec.type) {
    case "price":
      return values;
    case "sma":
      return simpleMovingAverage(values, requirePeriod(spec));
    case "ema":
      return exponentialMovingAverage(values, requirePeriod(spec));
    case "rsi":
      return relativeStrengthIndex(values, requirePeriod(spec));
    case "atr":
      return averageTrueRange(bars, requirePeriod(spec));
    case "rollingReturn":
      return rollingReturn(values, requirePeriod(spec));
  }
}

function instrumentValues(instruments: Iterable<Instrument> | Map<string, Instrument>): Iterable<Instrument> {
  return instruments instanceof Map ? instruments.values() : instruments;
}

export function buildIndicatorStore(
  instruments: Iterable<Instrument> | Map<string, Instrument>,
  specs: IndicatorSpec[],
): Map<string, Map<string, IndicatorSeries>> {
  const store = new Map<string, Map<string, IndicatorSeries>>();
  for (const instrument of instrumentValues(instruments)) {
    const symbolStore = new Map<string, IndicatorSeries>();
    for (const spec of specs) {
      symbolStore.set(indicatorKey(spec), computeIndicatorSeries(instrument.bars, spec));
    }
    store.set(instrument.symbol, symbolStore);
  }
  return store;
}
