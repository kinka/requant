import type {
  Factor,
  FactorDailyBar,
  FactorParams,
  FactorResult,
  FactorWarning,
  ValuationSnapshot,
} from "./types";

function result(value: number | null, warnings: FactorWarning[] = []): FactorResult {
  return { value, warnings };
}

function finiteNumber(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function numericOrNull(value: number | undefined): number | null {
  return finiteNumber(value) ? value : null;
}

function valuationFactor(name: string, read: (snapshot: ValuationSnapshot) => number | null): Factor {
  return {
    name,
    compute(code, asOf, source) {
      const snapshot = source.getValuation(code, asOf);
      return result(snapshot ? read(snapshot) : null);
    },
  };
}

function price(bar: FactorDailyBar): number {
  return bar.adjClose ?? bar.close;
}

function periodFromParams(params: FactorParams | undefined): number {
  const raw = params?.period;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 20;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function std(values: number[]): number {
  const avg = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function dailyReturns(bars: FactorDailyBar[]): number[] | null {
  const returns: number[] = [];
  for (let index = 1; index < bars.length; index += 1) {
    const previous = price(bars[index - 1]!);
    const current = price(bars[index]!);
    if (!Number.isFinite(previous) || !Number.isFinite(current) || previous === 0) {
      return null;
    }
    returns.push(current / previous - 1);
  }
  return returns;
}

export const mktcapFactor: Factor = valuationFactor("mktcap", (snapshot) =>
  numericOrNull(snapshot.totalMarketCap),
);

export const peTtmFactor: Factor = valuationFactor("pe_ttm", (snapshot) => {
  if (!finiteNumber(snapshot.peTtm) || snapshot.peTtm <= 0) {
    return null;
  }
  return snapshot.peTtm;
});

export const pbFactor: Factor = valuationFactor("pb", (snapshot) => numericOrNull(snapshot.pb));

export const roeFactor: Factor = {
  name: "roe",
  compute(code, asOf, source) {
    const record = source.getFinancials(code, asOf, "roe").at(-1);
    if (!record || !Number.isFinite(record.value)) {
      return result(null);
    }

    const warnings: FactorWarning[] = [];
    if (!record.publishDate) {
      warnings.push({
        factor: "roe",
        code,
        asOf,
        kind: "missing_publish_date",
        severity: "warning",
        message: "financial factor publish date unavailable; possible lookahead bias",
      });
    }

    return result(record.value, warnings);
  },
};

export const momentumFactor: Factor = {
  name: "momentum",
  compute(code, asOf, source, params) {
    const period = periodFromParams(params);
    const bars = source.getDailyBars(code, asOf, period + 1);
    if (bars.length < period + 1) {
      return result(null);
    }

    const start = price(bars[0]!);
    const end = price(bars.at(-1)!);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === 0) {
      return result(null);
    }

    return result(end / start - 1);
  },
};

export const volatilityFactor: Factor = {
  name: "volatility",
  compute(code, asOf, source, params) {
    const period = periodFromParams(params);
    const bars = source.getDailyBars(code, asOf, period + 1);
    if (bars.length < period + 1) {
      return result(null);
    }

    const returns = dailyReturns(bars);
    if (!returns || returns.length < period) {
      return result(null);
    }

    return result(std(returns));
  },
};

export const BUILTIN_FACTORS: Factor[] = [
  mktcapFactor,
  peTtmFactor,
  pbFactor,
  roeFactor,
  momentumFactor,
  volatilityFactor,
];
