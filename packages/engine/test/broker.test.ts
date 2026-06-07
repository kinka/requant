import { describe, expect, it } from "bun:test";

import type { Bar, CostModel } from "../src/types";
import { fill, roundLot } from "../src/broker";

const execBar: Bar = {
  date: "2026-01-05",
  open: 10,
  high: 11,
  low: 9,
  close: 10.5,
  volume: 1_000_000,
};

const cost: CostModel = {
  commissionRate: 0.0003,
  minCommission: 5,
  slippageBps: 5,
  stampDutyRate: 0.0005,
};

describe("broker fill simulation", () => {
  it("rounds quantities down to A-share lots", () => {
    expect(roundLot(123)).toBe(100);
    expect(roundLot(99)).toBe(0);
  });

  it("fills buy orders with positive slippage and minimum commission", () => {
    const trade = fill({ symbol: "ETF_A", side: "buy", qty: 123, reason: "entry" }, execBar, cost);

    expect(trade).toEqual({
      date: "2026-01-05",
      symbol: "ETF_A",
      side: "buy",
      qty: 100,
      price: 10.005,
      gross: 1000.5,
      commission: 5,
      stampDuty: 0,
      slippage: 0.5,
      totalCost: 5,
      cashDelta: -1005.5,
      reason: "entry",
      intended: { symbol: "ETF_A", side: "buy", qty: 123, reason: "entry" },
    });
  });

  it("fills sell orders with negative slippage, commission and stamp duty", () => {
    const trade = fill({ symbol: "ETF_A", side: "sell", qty: 200 }, execBar, cost);

    expect(trade.price).toBe(9.995);
    expect(trade.gross).toBe(1999);
    expect(trade.commission).toBe(5);
    expect(trade.stampDuty).toBeCloseTo(0.9995);
    expect(trade.totalCost).toBeCloseTo(5.9995);
    expect(trade.cashDelta).toBeCloseTo(1993.0005);
    expect(trade.slippage).toBe(1);
  });

  it("rejects orders without an absolute quantity", () => {
    expect(() => fill({ symbol: "ETF_A", side: "buy", targetWeight: 0.2 }, execBar, cost)).toThrow(
      "absolute qty",
    );
  });
});
