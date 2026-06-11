import { BUILTIN_FACTORS } from "./builtins";
import type { Factor, FactorDataSource, FactorParams, FactorRegistry, FactorResult } from "./types";

export class DefaultFactorRegistry implements FactorRegistry {
  private readonly factors = new Map<string, Factor>();

  constructor(factors: Factor[] = []) {
    for (const factor of factors) {
      this.register(factor);
    }
  }

  register(factor: Factor): void {
    this.factors.set(factor.name, factor);
  }

  get(name: string): Factor | undefined {
    return this.factors.get(name);
  }

  list(): Factor[] {
    return [...this.factors.values()];
  }

  compute(
    name: string,
    code: string,
    asOf: string,
    source: FactorDataSource,
    params?: FactorParams,
  ): FactorResult {
    const factor = this.get(name);
    if (!factor) {
      throw new Error(`Unknown factor: ${name}`);
    }
    return factor.compute(code, asOf, source, params);
  }
}

export function createDefaultFactorRegistry(): FactorRegistry {
  return new DefaultFactorRegistry(BUILTIN_FACTORS);
}

export const defaultFactorRegistry = createDefaultFactorRegistry();
