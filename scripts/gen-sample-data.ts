import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import type { Bar, Instrument } from "../packages/engine/src/types";

interface GeneratorOptions {
  outDir?: string;
  seed?: number;
  tradingDays?: number;
  startDate?: string;
}

interface SymbolProfile {
  symbol: string;
  startPrice: number;
  annualDrift: number;
  annualVol: number;
}

const DEFAULT_OUT_DIR = join(process.cwd(), "examples", "data");
const DEFAULT_START_DATE = "2023-01-02";
const SYMBOLS: SymbolProfile[] = [
  { symbol: "ETF_A", startPrice: 100, annualDrift: 0.08, annualVol: 0.12 },
  { symbol: "ETF_B", startPrice: 90, annualDrift: 0.01, annualVol: 0.18 },
  { symbol: "ETF_C", startPrice: 80, annualDrift: 0.16, annualVol: 0.16 },
  { symbol: "ETF_D", startPrice: 70, annualDrift: 0.04, annualVol: 0.34 },
  { symbol: "ETF_E", startPrice: 110, annualDrift: -0.04, annualVol: 0.14 },
];

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rng: () => number): number {
  const u1 = Math.max(rng(), Number.EPSILON);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function isWeekday(date: Date): boolean {
  const day = date.getUTCDay();
  return day !== 0 && day !== 6;
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function buildTradingDays(count: number, startDate = DEFAULT_START_DATE): string[] {
  const result: string[] = [];
  const date = new Date(`${startDate}T00:00:00.000Z`);
  while (result.length < count) {
    if (isWeekday(date)) {
      result.push(toIsoDate(date));
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return result;
}

function generateBars(profile: SymbolProfile, dates: string[], rng: () => number): Bar[] {
  const bars: Bar[] = [];
  let previousClose = profile.startPrice;
  const dailyDrift = profile.annualDrift / 252;
  const dailyVol = profile.annualVol / Math.sqrt(252);

  for (const date of dates) {
    const overnightGap = normal(rng) * dailyVol * 0.2;
    const intradayMove = dailyDrift + normal(rng) * dailyVol;
    const open = previousClose * Math.exp(overnightGap);
    const close = open * Math.exp(intradayMove);
    const spread = Math.abs(normal(rng)) * dailyVol * 0.55 + 0.002;
    const high = Math.max(open, close) * (1 + spread);
    const low = Math.min(open, close) * Math.max(0.01, 1 - spread);
    const volume = Math.round(800_000 + rng() * 1_200_000);

    bars.push({
      date,
      open: round(open),
      high: round(high),
      low: round(low),
      close: round(close),
      volume,
    });
    previousClose = close;
  }

  return bars;
}

function toCsv(bars: Bar[]): string {
  const lines = ["date,open,high,low,close,volume"];
  for (const bar of bars) {
    lines.push(`${bar.date},${bar.open.toFixed(4)},${bar.high.toFixed(4)},${bar.low.toFixed(4)},${bar.close.toFixed(4)},${bar.volume}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function generateSampleData(options: GeneratorOptions = {}): Promise<void> {
  const outDir = options.outDir ?? DEFAULT_OUT_DIR;
  const seed = options.seed ?? 20260607;
  const tradingDays = options.tradingDays ?? 750;
  const startDate = options.startDate ?? DEFAULT_START_DATE;
  const dates = buildTradingDays(tradingDays, startDate);

  await mkdir(outDir, { recursive: true });
  for (let index = 0; index < SYMBOLS.length; index += 1) {
    const profile = SYMBOLS[index]!;
    const rng = mulberry32(seed + index * 1009);
    const bars = generateBars(profile, dates, rng);
    await writeFile(join(outDir, `${profile.symbol}.csv`), toCsv(bars), "utf8");
  }
}

export async function loadCsv(path: string): Promise<Instrument> {
  const raw = await readFile(path, "utf8");
  const [header, ...rows] = raw.trim().split(/\r?\n/);
  if (header !== "date,open,high,low,close,volume") {
    throw new Error(`Unsupported CSV header: ${header ?? ""}`);
  }
  const bars = rows.map((row) => {
    const [date, open, high, low, close, volume] = row.split(",");
    if (!date || !open || !high || !low || !close || !volume) {
      throw new Error(`Invalid CSV row: ${row}`);
    }
    return {
      date,
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: Number(volume),
    } satisfies Bar;
  });
  bars.sort((a, b) => a.date.localeCompare(b.date));
  return {
    symbol: basename(path).replace(/\.csv$/u, ""),
    bars,
  };
}

if (import.meta.main) {
  await generateSampleData();
}
