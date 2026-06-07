import type { SymbolPoint } from "../domain/models";

export interface Quote {
  symbol: string;
  price: number;
  asOf: string;
}

export interface Position {
  symbol: string;
  quantity: number;
  avgCost: number;
  marketValue: number;
}

export interface AccountSnapshot {
  cash: number;
  totalEquity: number;
  positions: Position[];
}

export interface MarketAdapter {
  quote(symbol: string): Promise<Quote>;
  historical(symbol: string, from: string, to: string): Promise<SymbolPoint[]>;
  orders(): Promise<void>;
}

export interface BrokerOrder {
  symbol: string;
  action: "BUY" | "SELL";
  quantity: number;
  priceLimit?: number;
  dryRun: boolean;
}

const DEMO_SERIES: SymbolPoint[] = [
  { symbol: "600519.SH", date: "2026-01-01", close: 1000, volume: 1000000 },
  { symbol: "600519.SH", date: "2026-01-02", close: 1010, volume: 1200000 },
  { symbol: "600519.SH", date: "2026-01-03", close: 995, volume: 1500000 },
  { symbol: "600519.SH", date: "2026-01-04", close: 1020, volume: 1100000 },
  { symbol: "600519.SH", date: "2026-01-05", close: 1035, volume: 900000 },
  { symbol: "600519.SH", date: "2026-01-06", close: 1070, volume: 1300000 },
  { symbol: "600519.SH", date: "2026-01-07", close: 1060, volume: 1250000 },
  { symbol: "600519.SH", date: "2026-01-08", close: 1085, volume: 1600000 },
  { symbol: "600519.SH", date: "2026-01-09", close: 1095, volume: 1280000 },
  { symbol: "600519.SH", date: "2026-01-10", close: 1108, volume: 1400000 },
];

export class MockAdapter implements MarketAdapter {
  async quote(symbol: string): Promise<Quote> {
    const history = await this.historical(symbol, "2026-01-10", "2026-01-10");
    if (!history.length) {
      throw new Error(`No quote data for ${symbol}`);
    }

    const point = history[history.length - 1];
    return {
      symbol,
      price: point.close,
      asOf: point.date,
    };
  }

  async historical(symbol: string, from: string, to: string): Promise<SymbolPoint[]> {
    return DEMO_SERIES
      .filter((p) => p.symbol === symbol)
      .filter((p) => p.date >= from && p.date <= to)
      .map((p) => ({ ...p }));
  }

  async orders(): Promise<void> {
    return;
  }
}

const mockAdapter = new MockAdapter();

export function getBrokerAdapter(_kind: "mock" = "mock"): MarketAdapter {
  return mockAdapter;
}
