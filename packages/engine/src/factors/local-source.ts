import type {
  FactorDailyBar,
  FactorDataSource,
  FinancialFactorRecord,
  FinancialMetric,
  ValuationSnapshot,
} from "./types";

export interface LocalFactorDataSourceInput {
  valuation?: ValuationSnapshot[];
  financial?: FinancialFactorRecord[];
  dailyBars?: FactorDailyBar[];
}

function dateKey(date: string): string {
  return date.replace(/\D/g, "");
}

function compareDate(left: string, right: string): number {
  return dateKey(left).localeCompare(dateKey(right));
}

function onOrBefore(date: string, asOf: string): boolean {
  return compareDate(date, asOf) <= 0;
}

function financialAvailabilityDate(record: FinancialFactorRecord): string {
  return record.publishDate ?? record.reportPeriod;
}

export class LocalFactorDataSource implements FactorDataSource {
  private readonly valuation: ValuationSnapshot[];
  private readonly financial: FinancialFactorRecord[];
  private readonly dailyBars: FactorDailyBar[];

  constructor(input: LocalFactorDataSourceInput = {}) {
    this.valuation = [...(input.valuation ?? [])].sort((left, right) =>
      compareDate(left.date, right.date),
    );
    this.financial = [...(input.financial ?? [])].sort((left, right) => {
      const byAvailability = compareDate(financialAvailabilityDate(left), financialAvailabilityDate(right));
      return byAvailability === 0 ? compareDate(left.reportPeriod, right.reportPeriod) : byAvailability;
    });
    this.dailyBars = [...(input.dailyBars ?? [])].sort((left, right) =>
      compareDate(left.date, right.date),
    );
  }

  getValuation(code: string, asOf: string): ValuationSnapshot | null {
    const records = this.valuation.filter((record) => record.code === code && onOrBefore(record.date, asOf));
    const latest = records.at(-1);
    return latest ? { ...latest } : null;
  }

  getFinancials(code: string, asOf: string, metric?: FinancialMetric): FinancialFactorRecord[] {
    return this.financial
      .filter((record) => {
        return (
          record.code === code &&
          (!metric || record.metric === metric) &&
          onOrBefore(financialAvailabilityDate(record), asOf)
        );
      })
      .map((record) => ({ ...record }));
  }

  getDailyBars(code: string, asOf: string, limit?: number): FactorDailyBar[] {
    const records = this.dailyBars.filter((record) => record.code === code && onOrBefore(record.date, asOf));
    const window = limit && limit > 0 ? records.slice(-limit) : records;
    return window.map((record) => ({ ...record }));
  }
}
