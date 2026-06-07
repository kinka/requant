import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { generateSampleData, loadCsv } from "../../../scripts/gen-sample-data";

const tempRoot = join(import.meta.dir, ".tmp-sample-data");

async function readAllCsv(dir: string): Promise<Record<string, string>> {
  const files = (await readdir(dir)).filter((file) => file.endsWith(".csv")).sort();
  const contents: Record<string, string> = {};
  for (const file of files) {
    contents[file] = await readFile(join(dir, file), "utf8");
  }
  return contents;
}

describe("sample data generator", () => {
  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("generates deterministic CSV files and parses them as instruments", async () => {
    const first = join(tempRoot, "first");
    const second = join(tempRoot, "second");
    await mkdir(first, { recursive: true });
    await mkdir(second, { recursive: true });

    await generateSampleData({ outDir: first, seed: 42, tradingDays: 750 });
    await generateSampleData({ outDir: second, seed: 42, tradingDays: 750 });

    const firstFiles = await readAllCsv(first);
    const secondFiles = await readAllCsv(second);
    expect(Object.keys(firstFiles)).toEqual([
      "ETF_A.csv",
      "ETF_B.csv",
      "ETF_C.csv",
      "ETF_D.csv",
      "ETF_E.csv",
    ]);
    expect(firstFiles).toEqual(secondFiles);

    const instrument = await loadCsv(join(first, "ETF_A.csv"));
    expect(instrument.symbol).toBe("ETF_A");
    expect(instrument.bars).toHaveLength(750);
    expect(instrument.bars[0]).toEqual({
      date: "2023-01-02",
      open: expect.any(Number),
      high: expect.any(Number),
      low: expect.any(Number),
      close: expect.any(Number),
      volume: expect.any(Number),
    });
  });
});
