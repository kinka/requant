import type { DataSet } from "../../engine/src/types";
import type { LegacyEventStudyEvent } from "./eventBacktest";
import type { NewsType } from "./types";

// ---- 用户资讯标注（看完一篇资讯后记录的涨跌倾向）----
// 存储约定：append-only JSONL（data/judgments/*.jsonl），只追加不修改，
// 保证复盘时事前判断不可被事后篡改（与 roe 因子的 publishDate 防 lookahead 同一思想）。
// 文件 IO 留在应用层/脚本层，本包只做纯解析与计算，与现有 sources 注入风格一致。
export type JudgmentDirection = "bullish" | "bearish" | "neutral";

export interface UserJudgment {
  id: string;
  newsId: string;               // 关联 RawNewsItem.id
  symbol: string;
  judgedAt: string;             // ISO UTC 'YYYY-MM-DDTHH:mm:ssZ'，标注时刻，事前性的证据
  direction: JudgmentDirection;
  conviction?: 1 | 2 | 3;       // 信心强度，复盘校准用
  horizon?: number;             // 预期兑现窗口（交易日）
  newsType?: NewsType;          // 标注时落库，复盘按资讯类型切片
  note?: string;
}

export interface JudgmentParseError {
  line: number;                 // 1-based 行号
  message: string;
}

export interface JudgmentParseResult {
  judgments: UserJudgment[];
  errors: JudgmentParseError[];
}

const DIRECTIONS: ReadonlySet<string> = new Set(["bullish", "bearish", "neutral"]);

export function validateJudgment(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "not an object";
  const record = value as Record<string, unknown>;
  for (const field of ["id", "newsId", "symbol", "judgedAt"] as const) {
    if (typeof record[field] !== "string" || record[field] === "") {
      return `missing or empty ${field}`;
    }
  }
  if (typeof record.direction !== "string" || !DIRECTIONS.has(record.direction)) {
    return "direction must be bullish | bearish | neutral";
  }
  if (Number.isNaN(Date.parse(record.judgedAt as string))) {
    return "judgedAt is not a valid ISO timestamp";
  }
  if (record.conviction !== undefined && ![1, 2, 3].includes(record.conviction as number)) {
    return "conviction must be 1 | 2 | 3";
  }
  return null;
}

export function parseJudgmentsJsonl(text: string): JudgmentParseResult {
  const judgments: UserJudgment[] = [];
  const errors: JudgmentParseError[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      errors.push({ line: index + 1, message: "invalid JSON" });
      continue;
    }
    const problem = validateJudgment(parsed);
    if (problem) {
      errors.push({ line: index + 1, message: problem });
      continue;
    }
    judgments.push(parsed as UserJudgment);
  }
  return { judgments, errors };
}

export function serializeJudgmentsJsonl(judgments: UserJudgment[]): string {
  if (judgments.length === 0) return "";
  return judgments.map((judgment) => JSON.stringify(judgment)).join("\n") + "\n";
}

export interface JudgmentEventOptions {
  // A 股收盘 15:00 (UTC+8) = 07:00 UTC。收盘前的标注对齐当个交易日，
  // 收盘后的对齐下一交易日，避免用已收盘的价格当入场点。
  cutoffUtc?: string;           // 'HH:mm'，默认 '07:00'
  runupLookback?: number;       // preRunup 回看交易日数，默认 20
}

export function alignJudgmentDate(
  judgedAt: string,
  tradingDays: string[],
  cutoffUtc = "07:00",
): string | null {
  const date = judgedAt.slice(0, 10);
  const time = judgedAt.slice(11, 16);
  const sameDayOk = time !== "" && time <= cutoffUtc;
  for (const day of tradingDays) {
    if (day > date) return day;
    if (sameDayOk && day === date) return day;
  }
  return null;
}

export function computePreRunup(
  dataset: DataSet,
  symbol: string,
  date: string,
  lookback = 20,
): number {
  const calendar = dataset.tradingDays;
  const endIndex = calendar.indexOf(date);
  if (endIndex <= 0) return 0;
  const startIndex = Math.max(0, endIndex - lookback);
  const bars = dataset.instruments.get(symbol)?.bars;
  if (!bars) return 0;
  const price = (day: string): number | null => {
    const bar = bars.find((item) => item.date === day);
    return bar ? bar.adjClose ?? bar.close : null;
  };
  const startPrice = price(calendar[startIndex]!);
  const endPrice = price(date);
  if (startPrice === null || endPrice === null || startPrice <= 0) return 0;
  return (endPrice - startPrice) / startPrice;
}

// 转成 eventStudy 可消费的事件：direction 即分组，可直接复用
// 分组收益/高低 preRunup 交叉表等既有分析。
export function judgmentsToEvents(
  judgments: UserJudgment[],
  dataset: DataSet,
  opts: JudgmentEventOptions = {},
): LegacyEventStudyEvent[] {
  const events: LegacyEventStudyEvent[] = [];
  for (const judgment of judgments) {
    const date = alignJudgmentDate(judgment.judgedAt, dataset.tradingDays, opts.cutoffUtc);
    if (!date) continue;
    events.push({
      symbol: judgment.symbol,
      date,
      group: judgment.direction,
      preRunup: computePreRunup(dataset, judgment.symbol, date, opts.runupLookback),
    });
  }
  return events;
}
