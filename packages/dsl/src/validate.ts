import { StrategySchema, type StrategyDSL } from "./schema";

export type ValidationResult =
  | { ok: true; dsl: StrategyDSL; warnings?: string[] }
  | { ok: false; errors: string[] };

/**
 * Validates a JSON object against the Strategy DSL schema and does semantic checks.
 */
export function validate(json: unknown): ValidationResult {
  const result = StrategySchema.safeParse(json);
  if (!result.success) {
    const errors = result.error.issues.map((err) => {
      const path = err.path.join(".");
      const msg = err.message;
      return `字段 [${path}]: ${msg}`;
    });
    return { ok: false, errors };
  }

  const dsl = result.data;
  const errors: string[] = [];
  const warnings: string[] = [];

  // Semantic checks beyond schema
  if (dsl.logic.type === "crossover") {
    const fastPeriod = dsl.logic.fast.period;
    const slowPeriod = dsl.logic.slow.period;
    if (fastPeriod !== undefined && slowPeriod !== undefined && fastPeriod >= slowPeriod) {
      errors.push(`语义错误: crossover 策略的快速均线周期 (fast.period: ${fastPeriod}) 必须小于慢速均线周期 (slow.period: ${slowPeriod})`);
    }
  }

  if (dsl.logic.type === "factorScore") {
    const weightSum = dsl.logic.factors.reduce((sum, f) => sum + f.weight, 0);
    // If weights don't sum to ~1.0, issue a warning
    if (Math.abs(weightSum - 1.0) > 1e-5) {
      warnings.push(`语义提醒: factorScore 因子权重之和为 ${weightSum}，建议归一化到 1.0`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, dsl, warnings };
}
