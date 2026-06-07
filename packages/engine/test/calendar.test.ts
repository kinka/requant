import { describe, expect, it } from "bun:test";

import type { Instrument } from "../src/types";
import { buildCalendar, nextDay, prevDay, slice } from "../src/calendar";

describe("trading calendar utilities", () => {
  const instruments: Instrument[] = [
    {
      symbol: "ETF_A",
      bars: [
        { date: "2026-01-02", open: 1, high: 1, low: 1, close: 1, volume: 1 },
        { date: "2026-01-06", open: 1, high: 1, low: 1, close: 1, volume: 1 },
      ],
    },
    {
      symbol: "ETF_B",
      bars: [
        { date: "2026-01-05", open: 1, high: 1, low: 1, close: 1, volume: 1 },
        { date: "2026-01-06", open: 1, high: 1, low: 1, close: 1, volume: 1 },
      ],
    },
  ];

  it("builds a sorted unique union across instruments", () => {
    expect(buildCalendar(instruments)).toEqual(["2026-01-02", "2026-01-05", "2026-01-06"]);
    expect(buildCalendar(new Map(instruments.map((item) => [item.symbol, item])))).toEqual([
      "2026-01-02",
      "2026-01-05",
      "2026-01-06",
    ]);
  });

  it("finds previous and next days", () => {
    const calendar = ["2026-01-02", "2026-01-05", "2026-01-06"];

    expect(nextDay(calendar, "2026-01-02")).toBe("2026-01-05");
    expect(nextDay(calendar, "2026-01-06")).toBeUndefined();
    expect(prevDay(calendar, "2026-01-06")).toBe("2026-01-05");
    expect(prevDay(calendar, "2026-01-02")).toBeUndefined();
  });

  it("slices inclusive date ranges", () => {
    const calendar = ["2026-01-02", "2026-01-05", "2026-01-06"];

    expect(slice(calendar, "2026-01-05")).toEqual(["2026-01-05", "2026-01-06"]);
    expect(slice(calendar, undefined, "2026-01-05")).toEqual(["2026-01-02", "2026-01-05"]);
    expect(slice(calendar, "2026-01-03", "2026-01-05")).toEqual(["2026-01-05"]);
  });
});
