import { expect, test, describe } from "bun:test";
import { nlToDSL } from "../src/nl-compiler";

describe("NL-to-DSL Compiler", () => {
  test("handles legitimate JSON response", async () => {
    const validDsl = {
      schemaVersion: "1",
      name: "Momentum Strategy",
      universe: ["ETF_A", "ETF_B"],
      rebalance: "daily",
      logic: {
        type: "crossover",
        fast: { type: "sma", period: 5 },
        slow: { type: "sma", period: 20 },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const mockClient = {
      complete: async () => JSON.stringify(validDsl),
    };

    const result = await nlToDSL("Some strategy text", { client: mockClient });
    expect(result.dsl).toBeDefined();
    expect(result.dsl?.name).toBe("Momentum Strategy");
    expect(result.clarifications).toBeUndefined();
  });

  test("handles missing universe or invalid DSL response (returns clarifications)", async () => {
    // Missing 'universe'
    const invalidDsl = {
      schemaVersion: "1",
      name: "Invalid Strategy",
      rebalance: "daily",
      logic: {
        type: "crossover",
        fast: { type: "sma", period: 5 },
        slow: { type: "sma", period: 20 },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const mockClient = {
      complete: async () => JSON.stringify(invalidDsl),
    };

    const result = await nlToDSL("Some strategy text", { client: mockClient });
    expect(result.dsl).toBeUndefined();
    expect(result.clarifications).toBeDefined();
    expect(result.clarifications?.[0]).toContain("universe");
  });

  test("handles responses wrapped with ```json fences", async () => {
    const validDsl = {
      schemaVersion: "1",
      name: "Fenced Strategy",
      universe: ["ETF_A"],
      rebalance: "daily",
      logic: {
        type: "crossover",
        fast: { type: "sma", period: 5 },
        slow: { type: "sma", period: 20 },
      },
      sizing: { scheme: "equalWeight", maxPerSymbol: 0.5, totalExposure: 1.0 },
      risk: { maxPerSymbol: 0.5 },
    };

    const rawResponse = `
\`\`\`json
${JSON.stringify(validDsl, null, 2)}
\`\`\`
`;

    const mockClient = {
      complete: async () => rawResponse,
    };

    const result = await nlToDSL("Some strategy text", { client: mockClient });
    expect(result.dsl).toBeDefined();
    expect(result.dsl?.name).toBe("Fenced Strategy");
    expect(result.clarifications).toBeUndefined();
  });

  test("handles illegible/invalid JSON responses without crashing", async () => {
    const rawResponse = "Sorry, I cannot construct a valid strategy because of lack of info.";

    const mockClient = {
      complete: async () => rawResponse,
    };

    const result = await nlToDSL("Some strategy text", { client: mockClient });
    expect(result.dsl).toBeUndefined();
    expect(result.clarifications).toBeDefined();
    expect(result.clarifications?.[0]).toContain("JSON 解析错误");
  });
});
