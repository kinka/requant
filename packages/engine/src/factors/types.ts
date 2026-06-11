export interface FactorRecord {
  code: string;
  source?: string;
}

export interface ValuationSnapshot extends FactorRecord {
  date: string;
  name?: string;
  close?: number;
  totalMarketCap?: number;
  floatMarketCap?: number;
  peTtm?: number;
  pb?: number;
  turnoverRate?: number;
}

export interface FactorDailyBar extends FactorRecord {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
  adjClose?: number;
}

export type FinancialMetric =
  | "roe"
  | "grossMargin"
  | "debtToAsset"
  | "revenueGrowth"
  | "profitGrowth"
  | "cfoToProfit"
  | (string & {});

export interface FinancialFactorRecord extends FactorRecord {
  reportPeriod: string;
  publishDate?: string;
  metric: FinancialMetric;
  value: number;
}

export interface FactorWarning {
  factor: string;
  code: string;
  asOf: string;
  kind: string;
  message: string;
  severity: "warning";
}

export interface FactorResult {
  value: number | null;
  warnings: FactorWarning[];
}

export type FactorParams = Record<string, unknown>;

export interface FactorDataSource {
  getValuation(code: string, asOf: string): ValuationSnapshot | null;
  getFinancials(code: string, asOf: string, metric?: FinancialMetric): FinancialFactorRecord[];
  getDailyBars(code: string, asOf: string, limit?: number): FactorDailyBar[];
}

export interface Factor {
  name: string;
  compute(
    code: string,
    asOf: string,
    source: FactorDataSource,
    params?: FactorParams,
  ): FactorResult;
}

export interface FactorRegistry {
  register(factor: Factor): void;
  get(name: string): Factor | undefined;
  list(): Factor[];
  compute(
    name: string,
    code: string,
    asOf: string,
    source: FactorDataSource,
    params?: FactorParams,
  ): FactorResult;
}
