import { describe, expect, it } from "bun:test";

import type { DataSet } from "../../engine/src/types";
import { eventStudy } from "../src/eventBacktest";
import {
  alignJudgmentDate,
  computePreRunup,
  judgmentsToEvents,
  parseJudgmentsJsonl,
  serializeJudgmentsJsonl,
  type UserJudgment,
} from "../src/judgments";
import { reviewJudgments } from "../src/judgmentReview";

function makeDataset(): DataSet {
  const days = Array.from({ length: 10 }, (_, i) => `2025-08-${String(i + 1).padStart(2, "0")}`);
  const instrument = (symbol: string, prices: number[]) =>
    [
      symbol,
      {
        symbol,
        bars: prices.map((price, index) => ({
          date: days[index]!,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: 100,
        })),
      },
    ] as const;
  return {
    tradingDays: days,
    instruments: new Map([
      instrument("AAA", [100, 101, 102, 103, 104, 105, 106, 107, 108, 109]),
      instrument("BBB", [100, 99, 98, 97, 96, 95, 94, 93, 92, 91]),
      instrument("CCC", Array(10).fill(100)),
    ]),
  };
}

function fixtureJudgments(): UserJudgment[] {
  return [
    {
      id: "j1",
      newsId: "n1",
      symbol: "AAA",
      judgedAt: "2025-08-05T03:00:00Z", // 收盘前（07:00 UTC 截止）→ 对齐当日
      direction: "bullish",
      conviction: 3,
      newsType: "policy",
    },
    {
      id: "j2",
      newsId: "n2",
      symbol: "BBB",
      judgedAt: "2025-08-05T09:00:00Z", // 收盘后 → 对齐下一交易日
      direction: "bearish",
      conviction: 1,
      newsType: "earnings",
    },
    {
      id: "j3",
      newsId: "n3",
      symbol: "CCC",
      judgedAt: "2025-08-05T03:00:00Z",
      direction: "neutral",
    },
  ];
}

describe("user judgment records", () => {
  it("round-trips JSONL and reports invalid lines with line numbers", () => {
    const judgments = fixtureJudgments();
    const text = serializeJudgmentsJsonl(judgments);

    const ok = parseJudgmentsJsonl(text);
    expect(ok.errors).toEqual([]);
    expect(ok.judgments).toEqual(judgments);

    const mixed = parseJudgmentsJsonl(
      [
        JSON.stringify(judgments[0]),
        "{ not json",
        JSON.stringify({ ...judgments[1], direction: "sideways" }),
        JSON.stringify({ ...judgments[2], judgedAt: undefined }),
        "",
      ].join("\n"),
    );
    expect(mixed.judgments).toHaveLength(1);
    expect(mixed.errors).toEqual([
      { line: 2, message: "invalid JSON" },
      { line: 3, message: "direction must be bullish | bearish | neutral" },
      { line: 4, message: "missing or empty judgedAt" },
    ]);
  });

  it("aligns judgments to the same day before close and the next trading day after close", () => {
    const days = makeDataset().tradingDays;

    expect(alignJudgmentDate("2025-08-05T03:00:00Z", days)).toBe("2025-08-05");
    expect(alignJudgmentDate("2025-08-05T09:00:00Z", days)).toBe("2025-08-06");
    expect(alignJudgmentDate("2025-07-30T09:00:00Z", days)).toBe("2025-08-01");
    expect(alignJudgmentDate("2025-08-10T09:00:00Z", days)).toBeNull();
  });

  it("computes preRunup from prior bars and converts judgments into event study events", () => {
    const dataset = makeDataset();

    expect(computePreRunup(dataset, "AAA", "2025-08-05")).toBeCloseTo(0.04);
    expect(computePreRunup(dataset, "BBB", "2025-08-06")).toBeCloseTo(-0.05);

    const events = judgmentsToEvents(fixtureJudgments(), dataset);
    expect(events).toHaveLength(3);
    expect(events.map((event) => event.group)).toEqual(["bullish", "bearish", "neutral"]);
    expect(events[0]).toMatchObject({ symbol: "AAA", date: "2025-08-05" });
    expect(events[1]).toMatchObject({ symbol: "BBB", date: "2025-08-06" });

    const study = eventStudy(events, dataset, [1], 1);
    expect(study.groups.bullish?.[1]?.winRate).toBe(1);
    expect(study.groups.bearish?.[1]?.winRate).toBe(0); // 原始 winRate 对看空语义相反，复盘用 reviewJudgments
  });
});

describe("judgment review report", () => {
  it("scores hits per direction, sign-adjusts bearish returns and slices by type and conviction", () => {
    const dataset = makeDataset();
    const report = reviewJudgments(fixtureJudgments(), dataset, {
      windows: [1, 3],
      minSamples: 1,
    });

    expect(report.skipped).toEqual([]);
    expect(report.overall[1]?.sampleCount).toBe(3);
    expect(report.overall[1]?.hitRate).toBe(1);

    const bullish = report.byDirection.bullish?.[1];
    expect(bullish?.hitRate).toBe(1);
    expect(bullish?.avgDirectionalReturn).toBeCloseTo(1 / 104);

    const bearish = report.byDirection.bearish?.[1];
    expect(bearish?.hitRate).toBe(1);
    expect(bearish?.avgDirectionalReturn).toBeCloseTo(1 / 95);

    expect(report.byDirection.neutral?.[1]?.hitRate).toBe(1);

    expect(report.byNewsType.policy?.[1]?.sampleCount).toBe(1);
    expect(report.byNewsType.earnings?.[1]?.sampleCount).toBe(1);
    expect(report.byConviction["3"]?.[1]?.hitRate).toBe(1);
    expect(report.byConviction["1"]?.[1]?.hitRate).toBe(1);
  });

  it("marks buckets insufficient below minSamples and skips judgments beyond the calendar", () => {
    const dataset = makeDataset();
    const judgments: UserJudgment[] = [
      ...fixtureJudgments(),
      {
        id: "j4",
        newsId: "n4",
        symbol: "AAA",
        judgedAt: "2025-08-10T09:00:00Z", // 最后一个交易日收盘后，无法对齐
        direction: "bullish",
      },
    ];

    const report = reviewJudgments(judgments, dataset, { windows: [1] });
    expect(report.skipped).toEqual([
      { judgmentId: "j4", reason: "no trading day on or after judgedAt" },
    ]);
    // 默认 minSamples=5，3 条样本应标记 insufficient 而不是给出误导性比率
    expect(report.overall[1]?.insufficient).toBe(true);
    expect(report.overall[1]?.sampleCount).toBe(3);
  });

  it("counts neutral hits only within the neutral band", () => {
    const dataset = makeDataset();
    const neutralOnRiser: UserJudgment[] = [
      {
        id: "j5",
        newsId: "n5",
        symbol: "AAA", // 持续上涨，neutral 判断应脱靶
        judgedAt: "2025-08-04T03:00:00Z",
        direction: "neutral",
      },
    ];

    const report = reviewJudgments(neutralOnRiser, dataset, {
      windows: [3],
      minSamples: 1,
      neutralBand: 0.005,
    });
    expect(report.byDirection.neutral?.[3]?.hitRate).toBe(0);
  });
});
