import type { Bar, Instrument } from "./types";

function price(bar: Bar): number {
  return bar.adjClose ?? bar.close;
}

function finite(values: number[]): number[] {
  return values.filter(Number.isFinite);
}

export function rollingReturn(bars: Bar[], lookback: number): number {
  if (lookback <= 0 || bars.length <= lookback) {
    return Number.NaN;
  }
  const end = price(bars[bars.length - 1]!);
  const start = price(bars[bars.length - 1 - lookback]!);
  if (!Number.isFinite(end) || !Number.isFinite(start) || start === 0) {
    return Number.NaN;
  }
  return end / start - 1;
}

export function pctChange(values: number[]): number[] {
  if (values.length === 0) {
    return [];
  }
  return values.map((value, index) => {
    if (index === 0) {
      return Number.NaN;
    }
    const previous = values[index - 1]!;
    if (!Number.isFinite(value) || !Number.isFinite(previous) || previous === 0) {
      return Number.NaN;
    }
    return value / previous - 1;
  });
}

export function mean(values: number[]): number {
  const items = finite(values);
  if (items.length === 0) {
    return Number.NaN;
  }
  return items.reduce((sum, value) => sum + value, 0) / items.length;
}

export function std(values: number[]): number {
  const items = finite(values);
  if (items.length === 0) {
    return Number.NaN;
  }
  const avg = mean(items);
  const variance = items.reduce((sum, value) => sum + (value - avg) ** 2, 0) / items.length;
  return Math.sqrt(variance);
}

export function max(values: number[]): number {
  const items = finite(values);
  return items.length === 0 ? Number.NaN : Math.max(...items);
}

export function min(values: number[]): number {
  const items = finite(values);
  return items.length === 0 ? Number.NaN : Math.min(...items);
}

function instrumentValues(instruments: Iterable<Instrument> | Map<string, Instrument>): Iterable<Instrument> {
  return instruments instanceof Map ? instruments.values() : instruments;
}

export function align(instruments: Iterable<Instrument> | Map<string, Instrument>, tradingDays: string[]): void {
  for (const instrument of instrumentValues(instruments)) {
    const byDate = new Map(instrument.bars.map((bar) => [bar.date, bar]));
    const aligned: Bar[] = [];
    let previous: Bar | undefined;

    for (const date of tradingDays) {
      const actual = byDate.get(date);
      if (actual) {
        const clean = { ...actual };
        delete clean._filled;
        aligned.push(clean);
        previous = clean;
      } else if (previous) {
        aligned.push({
          ...previous,
          date,
          _filled: true,
        });
      }
    }

    instrument.bars = aligned;
  }
}
