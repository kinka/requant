import { describe, expect, it } from "bun:test";

import type { Instrument } from "../src/types";
import { buildIndicatorStore, computeIndicatorSeries, indicatorKey } from "../src/indicators";

const bars = [
  { date: "2026-01-01", open: 1, high: 2, low: 0.5, close: 1, volume: 1 },
  { date: "2026-01-02", open: 2, high: 3, low: 1.5, close: 2, volume: 1 },
  { date: "2026-01-05", open: 3, high: 4, low: 2.5, close: 3, volume: 1 },
  { date: "2026-01-06", open: 4, high: 5, low: 3.5, close: 4, volume: 1, adjClose: 8 },
];

describe("indicator wrappers", () => {
  it("builds stable indicator keys", () => {
    expect(indicatorKey({ type: "sma", period: 3 })).toBe("sma:3");
    expect(indicatorKey({ type: "price" })).toBe("price");
    expect(indicatorKey({ type: "sma", period: 3, name: "fast" })).toBe("fast");
  });

  it("computes aligned SMA, price and rolling return series", () => {
    expect(computeIndicatorSeries(bars, { type: "sma", period: 3 })).toEqual([
      undefined,
      undefined,
      2,
      4.333333333333,
    ]);
    expect(computeIndicatorSeries(bars, { type: "price" })).toEqual([1, 2, 3, 8]);
    expect(computeIndicatorSeries(bars, { type: "rollingReturn", period: 2 })).toEqual([
      undefined,
      undefined,
      2,
      3,
    ]);
  });

  it("computes EMA, RSI and ATR with warmup alignment", () => {
    const ema = computeIndicatorSeries(bars, { type: "ema", period: 3 });
    expect(ema[0]).toBeUndefined();
    expect(ema[1]).toBeUndefined();
    expect(ema[2]).toBe(2);
    expect(ema[3]).toBe(5);

    const rsi = computeIndicatorSeries(bars, { type: "rsi", period: 2 });
    expect(rsi[0]).toBeUndefined();
    expect(rsi[1]).toBeUndefined();
    expect(rsi[2]).toBe(100);
    expect(rsi[3]).toBe(100);

    const atr = computeIndicatorSeries(bars, { type: "atr", period: 2 });
    expect(atr[0]).toBeUndefined();
    expect(atr[1]).toBe(1.75);
    expect(atr[2]).toBe(2);
    expect(atr[3]).toBe(2);
  });

  it("builds an indicator store by symbol and key", () => {
    const instrument: Instrument = { symbol: "ETF_A", bars };
    const store = buildIndicatorStore(new Map([[instrument.symbol, instrument]]), [
      { type: "sma", period: 2 },
      { type: "price", name: "spot" },
    ]);

    expect(store.get("ETF_A")?.get("sma:2")).toEqual([undefined, 1.5, 2.5, 5.5]);
    expect(store.get("ETF_A")?.get("spot")).toEqual([1, 2, 3, 8]);
  });
});
