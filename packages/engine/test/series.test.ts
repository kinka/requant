import { describe, expect, it } from "bun:test";

import type { Instrument } from "../src/types";
import { align, max, mean, min, pctChange, rollingReturn, std } from "../src/series";

describe("series utilities", () => {
  it("computes rolling return and returns NaN for invalid lookback", () => {
    const bars = [
      { date: "2026-01-01", open: 100, high: 101, low: 99, close: 100, volume: 1 },
      { date: "2026-01-02", open: 110, high: 111, low: 109, close: 110, volume: 1 },
      { date: "2026-01-05", open: 121, high: 122, low: 120, close: 121, volume: 1 },
    ];

    expect(rollingReturn(bars, 2)).toBeCloseTo(0.21);
    expect(Number.isNaN(rollingReturn(bars, 3))).toBe(true);
    expect(Number.isNaN(rollingReturn([], 1))).toBe(true);
  });

  it("computes pct changes with a leading NaN", () => {
    const changes = pctChange([100, 110, 99]);

    expect(Number.isNaN(changes[0]!)).toBe(true);
    expect(changes[1]).toBeCloseTo(0.1);
    expect(changes[2]).toBeCloseTo(-0.1);
    expect(pctChange([])).toEqual([]);
  });

  it("computes basic statistics with NaN for empty input", () => {
    expect(mean([1, 2, 3])).toBe(2);
    expect(std([1, 2, 3])).toBeCloseTo(0.81649658);
    expect(max([1, 3, 2])).toBe(3);
    expect(min([1, 3, 2])).toBe(1);
    expect(Number.isNaN(mean([]))).toBe(true);
    expect(Number.isNaN(std([]))).toBe(true);
    expect(Number.isNaN(max([]))).toBe(true);
    expect(Number.isNaN(min([]))).toBe(true);
  });

  it("forward fills missing dates after the first observed bar", () => {
    const instrument: Instrument = {
      symbol: "ETF_A",
      bars: [
        { date: "2026-01-02", open: 10, high: 11, low: 9, close: 10, volume: 100 },
        { date: "2026-01-06", open: 12, high: 13, low: 11, close: 12, volume: 120 },
      ],
    };

    align(new Map([[instrument.symbol, instrument]]), [
      "2026-01-01",
      "2026-01-02",
      "2026-01-05",
      "2026-01-06",
    ]);

    expect(instrument.bars.map((bar) => bar.date)).toEqual([
      "2026-01-02",
      "2026-01-05",
      "2026-01-06",
    ]);
    expect(instrument.bars[1]).toEqual({
      date: "2026-01-05",
      open: 10,
      high: 11,
      low: 9,
      close: 10,
      volume: 100,
      _filled: true,
    });
    expect(instrument.bars[2]!._filled).toBeUndefined();
  });
});
