import type { DataSet } from "../../engine/src/types";
import { computeForwardReturn } from "./eventBacktest";
import { alignJudgmentDate } from "./judgments";
import type { JudgmentDirection, UserJudgment } from "./judgments";

// 方向调整后的复盘指标。注意不能直接用 eventStudy 的 winRate：
// 那里 win 定义为收益>0，对 bearish 标注语义相反。
// 这里 hit 按标注方向判定：bullish=涨、bearish=跌、neutral=|收益|<=neutralBand。
export interface DirectionalMetrics {
  sampleCount: number;            // 该桶内成功解析出前向收益的标注数
  hitRate: number;
  avgDirectionalReturn: number;   // 方向调整收益（bearish 取反），neutral 不计入
  avgDirectionalExcess: number;   // 相对等权基准的方向调整超额
  insufficient: boolean;
}

export interface SkippedJudgment {
  judgmentId: string;
  reason: string;
}

export interface JudgmentReviewOptions {
  windows?: number[];             // 默认 [1, 5, 20]
  minSamples?: number;            // 默认 5，不足时 insufficient=true
  neutralBand?: number;           // neutral 命中带宽，默认 0.02
  cutoffUtc?: string;             // 见 JudgmentEventOptions.cutoffUtc
}

export interface JudgmentReviewReport {
  windows: number[];
  overall: Record<number, DirectionalMetrics>;
  byDirection: Partial<Record<JudgmentDirection, Record<number, DirectionalMetrics>>>;
  byNewsType: Record<string, Record<number, DirectionalMetrics>>;
  byConviction: Record<string, Record<number, DirectionalMetrics>>;
  skipped: SkippedJudgment[];
}

interface ResolvedJudgment {
  judgment: UserJudgment;
  date: string;
}

function emptyMetrics(sampleCount: number): DirectionalMetrics {
  return {
    sampleCount,
    hitRate: 0,
    avgDirectionalReturn: 0,
    avgDirectionalExcess: 0,
    insufficient: true,
  };
}

function compileMetrics(
  subset: ResolvedJudgment[],
  dataset: DataSet,
  window: number,
  minSamples: number,
  neutralBand: number,
): DirectionalMetrics {
  let hitCount = 0;
  let directionalSum = 0;
  let excessSum = 0;
  let directionalCount = 0;
  let resolvedCount = 0;

  for (const { judgment, date } of subset) {
    const result = computeForwardReturn(dataset, judgment.symbol, date, window);
    if (result === null) continue;
    resolvedCount += 1;

    if (judgment.direction === "neutral") {
      if (Math.abs(result.ret) <= neutralBand) hitCount += 1;
      continue;
    }

    const sign = judgment.direction === "bullish" ? 1 : -1;
    if (sign * result.ret > 0) hitCount += 1;
    directionalSum += sign * result.ret;
    excessSum += sign * (result.ret - result.benchmarkRet);
    directionalCount += 1;
  }

  if (resolvedCount < minSamples || resolvedCount === 0) {
    return emptyMetrics(resolvedCount);
  }

  return {
    sampleCount: resolvedCount,
    hitRate: hitCount / resolvedCount,
    avgDirectionalReturn: directionalCount > 0 ? directionalSum / directionalCount : 0,
    avgDirectionalExcess: directionalCount > 0 ? excessSum / directionalCount : 0,
    insufficient: false,
  };
}

export function reviewJudgments(
  judgments: UserJudgment[],
  dataset: DataSet,
  opts: JudgmentReviewOptions = {},
): JudgmentReviewReport {
  const windows = opts.windows ?? [1, 5, 20];
  const minSamples = opts.minSamples ?? 5;
  const neutralBand = opts.neutralBand ?? 0.02;

  const resolved: ResolvedJudgment[] = [];
  const skipped: SkippedJudgment[] = [];
  for (const judgment of judgments) {
    const date = alignJudgmentDate(judgment.judgedAt, dataset.tradingDays, opts.cutoffUtc);
    if (!date) {
      skipped.push({ judgmentId: judgment.id, reason: "no trading day on or after judgedAt" });
      continue;
    }
    resolved.push({ judgment, date });
  }

  function compileBucket(subset: ResolvedJudgment[]): Record<number, DirectionalMetrics> {
    const bucket: Record<number, DirectionalMetrics> = {};
    for (const window of windows) {
      bucket[window] = compileMetrics(subset, dataset, window, minSamples, neutralBand);
    }
    return bucket;
  }

  function groupBy(key: (item: ResolvedJudgment) => string | undefined): Record<string, Record<number, DirectionalMetrics>> {
    const groups = new Map<string, ResolvedJudgment[]>();
    for (const item of resolved) {
      const name = key(item);
      if (name === undefined) continue;
      const list = groups.get(name) ?? [];
      list.push(item);
      groups.set(name, list);
    }
    const compiled: Record<string, Record<number, DirectionalMetrics>> = {};
    for (const [name, subset] of groups) {
      compiled[name] = compileBucket(subset);
    }
    return compiled;
  }

  return {
    windows,
    overall: compileBucket(resolved),
    byDirection: groupBy((item) => item.judgment.direction) as JudgmentReviewReport["byDirection"],
    byNewsType: groupBy((item) => item.judgment.newsType),
    byConviction: groupBy((item) =>
      item.judgment.conviction === undefined ? undefined : String(item.judgment.conviction),
    ),
    skipped,
  };
}
