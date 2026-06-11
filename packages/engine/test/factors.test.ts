import { describe, expect, it } from "bun:test";

import {
  LocalFactorDataSource,
  createDefaultFactorRegistry,
  type Factor,
  type FactorDataSource,
} from "../src";

function fixtureSource(): FactorDataSource {
  return new LocalFactorDataSource({
    valuation: [
      {
        date: "2024-01-02",
        code: "000001",
        name: "Ping An Bank",
        close: 10,
        totalMarketCap: 1000,
        floatMarketCap: 900,
        peTtm: 8,
        pb: 1.2,
        source: "fixture",
      },
      {
        date: "2024-01-03",
        code: "000001",
        name: "Ping An Bank",
        close: 11,
        totalMarketCap: 1100,
        floatMarketCap: 990,
        peTtm: -3,
        pb: 1.3,
        source: "fixture",
      },
      {
        date: "2024-02-01",
        code: "000001",
        name: "Ping An Bank",
        close: 99,
        totalMarketCap: 9900,
        floatMarketCap: 8800,
        peTtm: 99,
        pb: 9.9,
        source: "fixture",
      },
    ],
    financial: [
      {
        code: "000001",
        reportPeriod: "2023-09-30",
        publishDate: "2023-10-30",
        metric: "roe",
        value: 0.12,
        source: "fixture",
      },
      {
        code: "000001",
        reportPeriod: "2023-12-31",
        publishDate: "2024-04-30",
        metric: "roe",
        value: 0.22,
        source: "fixture",
      },
      {
        code: "000002",
        reportPeriod: "2023-12-31",
        metric: "roe",
        value: 0.08,
        source: "fixture",
      },
      {
        code: "000002",
        reportPeriod: "2024-06-30",
        metric: "roe",
        value: 0.99,
        source: "fixture",
      },
    ],
    dailyBars: [
      {
        date: "2024-01-02",
        code: "000001",
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 1000,
        amount: 100000,
        adjClose: 100,
        source: "fixture",
      },
      {
        date: "2024-01-03",
        code: "000001",
        open: 110,
        high: 111,
        low: 109,
        close: 110,
        volume: 1000,
        amount: 110000,
        adjClose: 110,
        source: "fixture",
      },
      {
        date: "2024-01-04",
        code: "000001",
        open: 99,
        high: 100,
        low: 98,
        close: 99,
        volume: 1000,
        amount: 99000,
        adjClose: 99,
        source: "fixture",
      },
      {
        date: "2024-01-05",
        code: "000001",
        open: 108.9,
        high: 109,
        low: 108,
        close: 108.9,
        volume: 1000,
        amount: 108900,
        adjClose: 108.9,
        source: "fixture",
      },
      {
        date: "2024-02-01",
        code: "000001",
        open: 9999,
        high: 9999,
        low: 9999,
        close: 9999,
        volume: 1,
        amount: 9999,
        adjClose: 9999,
        source: "fixture",
      },
    ],
  });
}

describe("factor data source and registry", () => {
  it("serves only local records available on or before asOf", () => {
    const source = fixtureSource();

    expect(source.getValuation("000001", "2024-01-02")?.totalMarketCap).toBe(1000);
    expect(source.getValuation("000001", "2024-01-01")).toBeNull();
    expect(source.getDailyBars("000001", "2024-01-05", 3).map((bar) => bar.date)).toEqual([
      "2024-01-03",
      "2024-01-04",
      "2024-01-05",
    ]);
    expect(source.getFinancials("000001", "2024-01-31", "roe").map((record) => record.value)).toEqual([
      0.12,
    ]);
  });

  it("registers and computes factors through a registry", () => {
    const source = fixtureSource();
    const registry = createDefaultFactorRegistry();
    const custom: Factor = {
      name: "custom",
      compute: () => ({ value: 42, warnings: [] }),
    };

    registry.register(custom);

    expect(registry.get("mktcap")?.name).toBe("mktcap");
    expect(registry.list().map((factor) => factor.name)).toContain("custom");
    expect(registry.compute("custom", "000001", "2024-01-05", source).value).toBe(42);
    expect(() => registry.compute("missing", "000001", "2024-01-05", source)).toThrow(
      "Unknown factor: missing",
    );
  });
});

describe("built-in P0 factors", () => {
  it("reads mktcap, pe_ttm and pb from valuation snapshots", () => {
    const source = fixtureSource();
    const registry = createDefaultFactorRegistry();

    expect(registry.compute("mktcap", "000001", "2024-01-02", source).value).toBe(1000);
    expect(registry.compute("pe_ttm", "000001", "2024-01-02", source).value).toBe(8);
    expect(registry.compute("pb", "000001", "2024-01-02", source).value).toBe(1.2);
  });

  it("returns null for negative or missing pe_ttm", () => {
    const source = fixtureSource();
    const registry = createDefaultFactorRegistry();

    expect(registry.compute("pe_ttm", "000001", "2024-01-03", source).value).toBeNull();
    expect(registry.compute("pe_ttm", "000099", "2024-01-03", source).value).toBeNull();
  });

  it("reads roe from financial records and warns when publishDate is unavailable", () => {
    const source = fixtureSource();
    const registry = createDefaultFactorRegistry();

    const aligned = registry.compute("roe", "000001", "2024-01-31", source);
    expect(aligned.value).toBe(0.12);
    expect(aligned.warnings).toEqual([]);

    const unknownPublishDate = registry.compute("roe", "000002", "2024-01-31", source);
    expect(unknownPublishDate.value).toBe(0.08);
    expect(unknownPublishDate.warnings).toEqual([
      expect.objectContaining({
        factor: "roe",
        code: "000002",
        asOf: "2024-01-31",
        kind: "missing_publish_date",
      }),
    ]);
  });

  it("computes momentum and volatility from daily bars and returns null when data is insufficient", () => {
    const source = fixtureSource();
    const registry = createDefaultFactorRegistry();

    expect(registry.compute("momentum", "000001", "2024-01-05", source, { period: 3 }).value).toBeCloseTo(
      0.089,
    );
    expect(registry.compute("momentum", "000001", "2024-01-04", source, { period: 3 }).value).toBeNull();

    expect(
      registry.compute("volatility", "000001", "2024-01-05", source, { period: 3 }).value,
    ).toBeCloseTo(0.0942809);
    expect(registry.compute("volatility", "000001", "2024-01-04", source, { period: 3 }).value).toBeNull();
  });

  it("does not read future valuation, financial or daily bar data", () => {
    const source = fixtureSource();
    const registry = createDefaultFactorRegistry();

    expect(registry.compute("mktcap", "000001", "2024-01-31", source).value).toBe(1100);
    expect(registry.compute("roe", "000001", "2024-01-31", source).value).toBe(0.12);
    expect(registry.compute("momentum", "000001", "2024-01-05", source, { period: 3 }).value).toBeCloseTo(
      0.089,
    );
  });
});
