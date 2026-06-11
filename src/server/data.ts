import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import type { Bar, DataSet, Instrument } from "../../packages/engine/src/types";

export const DATA_DIR = join(import.meta.dir, "../../data/factors/akshare/e2e");

export const SYMBOL_NAMES: Record<string, string> = {
  "000776": "广发证券",
  "588000": "科创50ETF",
};

// RFC4180 风格 CSV 解析：新闻标题里有逗号和引号，不能简单 split
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }
  return rows;
}

function csvRecords(path: string): Record<string, string>[] {
  const rows = parseCsv(readFileSync(path, "utf-8"));
  const header = rows[0];
  if (!header) return [];
  return rows.slice(1).map((cells) =>
    Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ""])),
  );
}

export function loadDataSet(dir = DATA_DIR): DataSet {
  const barsDir = join(dir, "daily_bars");
  const instruments = new Map<string, Instrument>();
  const dates = new Set<string>();
  for (const file of readdirSync(barsDir)) {
    if (!file.endsWith(".csv")) continue;
    const symbol = file.replace(".csv", "");
    const bars: Bar[] = csvRecords(join(barsDir, file))
      .map((record) => ({
        date: record.date!,
        open: Number(record.open),
        high: Number(record.high),
        low: Number(record.low),
        close: Number(record.close),
        volume: Number(record.volume),
        adjClose: record.adjClose ? Number(record.adjClose) : undefined,
      }))
      .filter((bar) => bar.date && Number.isFinite(bar.close))
      .sort((left, right) => left.date.localeCompare(right.date));
    for (const bar of bars) dates.add(bar.date);
    instruments.set(symbol, { symbol, bars });
  }
  return { instruments, tradingDays: [...dates].sort() };
}

export interface NewsItem {
  id: string;
  code: string;
  title: string;
  content: string;
  publishTime: string;          // ISO UTC
  newsSource: string;
  url: string;
}

function hash8(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

// CSV 里的发布时间是北京时间 'YYYY-MM-DD HH:mm:ss'，转成 UTC ISO
function toIsoUtc(beijing: string): string | null {
  const trimmed = beijing.trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)) return null;
  const date = new Date(`${trimmed.replace(" ", "T")}+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function loadNews(dir = DATA_DIR): NewsItem[] {
  const newsDir = join(dir, "news");
  if (!existsSync(newsDir)) return [];
  const items: NewsItem[] = [];
  for (const file of readdirSync(newsDir)) {
    if (!file.endsWith(".csv")) continue;
    for (const record of csvRecords(join(newsDir, file))) {
      const publishTime = toIsoUtc(record.publishTime ?? "");
      if (!publishTime || !record.title) continue;
      items.push({
        id: `${record.code}-${hash8(record.title)}`,
        code: record.code!,
        title: record.title,
        content: record.content ?? "",
        publishTime,
        newsSource: record.newsSource || record.endpoint || "unknown",
        url: record.url ?? "",
      });
    }
  }
  return items.sort((left, right) => right.publishTime.localeCompare(left.publishTime));
}
