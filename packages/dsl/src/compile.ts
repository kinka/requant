import type {
  Bar,
  StrategyContext,
  StrategyOutput,
  StrategyFn,
  RiskHook,
  RiskDecision,
  PortfolioSnapshot,
  OrderIntent,
  IndicatorSpec,
} from "../../engine/src/types";
import { computeIndicatorSeries } from "../../engine/src/indicators";
import type { StrategyDSL, IndicatorRef, Condition, ConditionGroup } from "./schema";

function evaluateIndicatorOnHistory(bars: Bar[], ref: IndicatorRef, offset: number = 0): number | undefined {
  if (bars.length <= offset) return undefined;
  if (ref.type === "price") {
    const bar = bars[bars.length - 1 - offset];
    return bar ? (bar.adjClose ?? bar.close) : undefined;
  }
  const series = computeIndicatorSeries(bars, ref);
  return series[series.length - 1 - offset];
}

function evaluateCondition(bars: Bar[], cond: Condition): boolean {
  const leftVal = evaluateIndicatorOnHistory(bars, cond.left, 0);
  if (leftVal === undefined) return false;

  const rightVal = typeof cond.right === "number"
    ? cond.right
    : evaluateIndicatorOnHistory(bars, cond.right, 0);
  if (rightVal === undefined) return false;

  switch (cond.op) {
    case "gt": return leftVal > rightVal;
    case "lt": return leftVal < rightVal;
    case "gte": return leftVal >= rightVal;
    case "lte": return leftVal <= rightVal;
    case "crossAbove": {
      if (typeof cond.right === "number") return false;
      const leftPrev = evaluateIndicatorOnHistory(bars, cond.left, 1);
      const rightPrev = evaluateIndicatorOnHistory(bars, cond.right, 1);
      if (leftPrev === undefined || rightPrev === undefined) return false;
      return leftPrev <= rightPrev && leftVal > rightVal;
    }
    case "crossBelow": {
      if (typeof cond.right === "number") return false;
      const leftPrev = evaluateIndicatorOnHistory(bars, cond.left, 1);
      const rightPrev = evaluateIndicatorOnHistory(bars, cond.right, 1);
      if (leftPrev === undefined || rightPrev === undefined) return false;
      return leftPrev >= rightPrev && leftVal < rightVal;
    }
  }
}

function evaluateConditionGroup(bars: Bar[], group: ConditionGroup): boolean {
  if (group.all) {
    if (group.all.length === 0) return false;
    return group.all.every(item => {
      if ("left" in item) {
        return evaluateCondition(bars, item as Condition);
      } else {
        return evaluateConditionGroup(bars, item as ConditionGroup);
      }
    });
  }
  if (group.any) {
    if (group.any.length === 0) return false;
    return group.any.some(item => {
      if ("left" in item) {
        return evaluateCondition(bars, item as Condition);
      } else {
        return evaluateConditionGroup(bars, item as ConditionGroup);
      }
    });
  }
  return false;
}

function getWeekNumber(d: Date): number {
  const date = new Date(d.getTime());
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + 3 - (date.getDay() + 6) % 7);
  const week1 = new Date(date.getFullYear(), 0, 4);
  return 1 + Math.round(((date.getTime() - week1.getTime()) / 86400000 - 3 + (week1.getDay() + 6) % 7) / 7);
}

function isRebalanceDay(
  today: string,
  index: number,
  prevDay: string | undefined,
  freq: "daily" | "weekly" | "monthly"
): boolean {
  if (freq === "daily" || !prevDay) {
    return true;
  }
  if (freq === "weekly") {
    const d1 = new Date(today);
    const d2 = new Date(prevDay);
    const w1 = getWeekNumber(d1);
    const w2 = getWeekNumber(d2);
    return w1 !== w2 || index % 5 === 0;
  }
  if (freq === "monthly") {
    return today.substring(0, 7) !== prevDay.substring(0, 7);
  }
  return false;
}

// Calculate standard deviation of returns (lookback: 20 days) for volInverse sizing
function computeVolatility(bars: Bar[]): number {
  if (bars.length < 2) return 0.02; // default
  const prices = bars.map(b => b.adjClose ?? b.close);
  const returns: number[] = [];
  const lookback = Math.min(20, prices.length - 1);
  for (let i = prices.length - 1 - lookback; i < prices.length - 1; i++) {
    const p1 = prices[i]!;
    const p2 = prices[i+1]!;
    if (p1 > 0) {
      returns.push((p2 / p1) - 1);
    }
  }
  if (returns.length < 2) return 0.02;
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - mean, 2), 0) / (returns.length - 1);
  const std = Math.sqrt(variance);
  return std > 0 ? std : 0.02;
}

// Extract indicators recursively from a Condition or ConditionGroup
function collectIndicatorsFromCondition(cond: Condition, specs: IndicatorSpec[]): void {
  specs.push(cond.left);
  if (typeof cond.right === "object") {
    specs.push(cond.right);
  }
}

function collectIndicatorsFromGroup(group: ConditionGroup, specs: IndicatorSpec[]): void {
  if (group.all) {
    for (const item of group.all) {
      if ("left" in item) {
        collectIndicatorsFromCondition(item as Condition, specs);
      } else {
        collectIndicatorsFromGroup(item as ConditionGroup, specs);
      }
    }
  }
  if (group.any) {
    for (const item of group.any) {
      if ("left" in item) {
        collectIndicatorsFromCondition(item as Condition, specs);
      } else {
        collectIndicatorsFromGroup(item as ConditionGroup, specs);
      }
    }
  }
}

/**
 * Extracts all indicators defined in the DSL so they can be pre-computed by the backtest engine.
 */
export function extractIndicators(dsl: StrategyDSL): IndicatorSpec[] {
  const specs: IndicatorSpec[] = [];
  
  if (dsl.logic.type === "crossover") {
    specs.push(dsl.logic.fast, dsl.logic.slow);
  } else if (dsl.logic.type === "momentumRotation") {
    specs.push(dsl.logic.ranking.metric);
    if (dsl.logic.marketFilter) {
      collectIndicatorsFromCondition(dsl.logic.marketFilter, specs);
    }
  } else if (dsl.logic.type === "meanReversion") {
    collectIndicatorsFromCondition(dsl.logic.entry, specs);
    collectIndicatorsFromCondition(dsl.logic.exit, specs);
  } else if (dsl.logic.type === "factorScore") {
    for (const factor of dsl.logic.factors) {
      specs.push(factor.metric);
    }
  } else if (dsl.logic.type === "custom") {
    collectIndicatorsFromGroup(dsl.logic.entry, specs);
    collectIndicatorsFromGroup(dsl.logic.exit, specs);
  }

  // Deduplicate specs by their key
  const seenKeys = new Set<string>();
  const uniqueSpecs: IndicatorSpec[] = [];
  for (const spec of specs) {
    const key = spec.period ? `${spec.type}:${spec.period}` : spec.type;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      uniqueSpecs.push(spec);
    }
  }

  return uniqueSpecs;
}

/**
 * Compiles a StrategyDSL into a StrategyFn and a RiskHook.
 */
export function compile(dsl: StrategyDSL): { strategy: StrategyFn; risk: RiskHook; indicators: IndicatorSpec[] } {
  const indicators = extractIndicators(dsl);
  
  // Track holding state for stateful strategies (like meanReversion and custom entry/exit)
  const holdings = new Map<string, boolean>();

  const strategy: StrategyFn = (ctx: StrategyContext): StrategyOutput => {
    if (ctx.index === 0) {
      holdings.clear();
    }

    // 1. Maintain current weights if NOT a rebalance day
    const prevDay = ctx.index > 0 ? ctx.history(dsl.universe[0]!)[ctx.index - 1]?.date : undefined;
    if (!isRebalanceDay(ctx.today, ctx.index, prevDay, dsl.rebalance)) {
      const currentWeights: Record<string, number> = {};
      for (const [symbol, pos] of Object.entries(ctx.portfolio.positions)) {
        if (pos.qty > 0) {
          currentWeights[symbol] = pos.weight;
        }
      }
      return { kind: "targetWeights", weights: currentWeights };
    }

    // 2. Evaluate strategy logic to select active symbols
    const activeSymbols: string[] = [];

    if (dsl.logic.type === "crossover") {
      const { fast, slow } = dsl.logic;
      for (const symbol of dsl.universe) {
        const bars = ctx.history(symbol);
        const fVal = evaluateIndicatorOnHistory(bars, fast, 0);
        const sVal = evaluateIndicatorOnHistory(bars, slow, 0);
        if (fVal !== undefined && sVal !== undefined && fVal > sVal) {
          activeSymbols.push(symbol);
        }
      }
    } else if (dsl.logic.type === "momentumRotation") {
      const { ranking, marketFilter } = dsl.logic;
      
      // Check marketFilter on the first symbol of universe as a proxy
      let marketOk = true;
      if (marketFilter) {
        const marketBars = ctx.history(dsl.universe[0]!);
        marketOk = evaluateCondition(marketBars, marketFilter);
      }

      if (marketOk) {
        const symbolMetrics: { symbol: string; value: number }[] = [];
        for (const symbol of dsl.universe) {
          const bars = ctx.history(symbol);
          const val = evaluateIndicatorOnHistory(bars, ranking.metric, 0);
          if (val !== undefined) {
            symbolMetrics.push({ symbol, value: val });
          }
        }

        // Sort by value and select topN
        symbolMetrics.sort((a, b) => {
          if (Math.abs(a.value - b.value) < 1e-12) {
            return a.symbol.localeCompare(b.symbol);
          }
          if (ranking.order === "desc") {
            return b.value - a.value;
          } else {
            return a.value - b.value;
          }
        });

        const selected = symbolMetrics.slice(0, ranking.topN).map(sm => sm.symbol);
        activeSymbols.push(...selected);
      }
    } else if (dsl.logic.type === "meanReversion") {
      const { entry, exit } = dsl.logic;
      for (const symbol of dsl.universe) {
        const bars = ctx.history(symbol);
        const currentlyHolding = ctx.portfolio.positions[symbol]?.qty > 0 || holdings.get(symbol) === true;
        
        let shouldHold = currentlyHolding;
        if (!currentlyHolding) {
          if (evaluateCondition(bars, entry)) {
            shouldHold = true;
          }
        } else {
          if (evaluateCondition(bars, exit)) {
            shouldHold = false;
          }
        }
        
        holdings.set(symbol, shouldHold);
        if (shouldHold) {
          activeSymbols.push(symbol);
        }
      }
    } else if (dsl.logic.type === "factorScore") {
      const { factors, topN } = dsl.logic;
      
      // For each factor, compute cross-sectional z-scores
      const crossValues = new Map<string, number[]>(); // factor_key -> values across universe
      const rawValues = new Map<string, Map<string, number>>(); // symbol -> factor_key -> raw_value

      for (const factor of factors) {
        const key = factor.metric.period ? `${factor.metric.type}:${factor.metric.period}` : factor.metric.type;
        const vals: number[] = [];
        for (const symbol of dsl.universe) {
          const bars = ctx.history(symbol);
          const val = evaluateIndicatorOnHistory(bars, factor.metric, 0);
          if (val !== undefined) {
            vals.push(val);
            if (!rawValues.has(symbol)) {
              rawValues.set(symbol, new Map());
            }
            rawValues.get(symbol)!.set(key, val);
          }
        }
        crossValues.set(key, vals);
      }

      // Compute means and stds for each factor
      const factorStats = new Map<string, { mean: number; std: number }>();
      for (const [key, vals] of crossValues.entries()) {
        if (vals.length === 0) continue;
        const mean = vals.reduce((sum, v) => sum + v, 0) / vals.length;
        const variance = vals.length > 1 ? vals.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / (vals.length - 1) : 0;
        const std = Math.sqrt(variance);
        factorStats.set(key, { mean, std });
      }

      // Compute total weighted scores
      const symbolScores: { symbol: string; score: number }[] = [];
      for (const symbol of dsl.universe) {
        let totalScore = 0;
        let validFactors = 0;
        const symVals = rawValues.get(symbol);
        if (!symVals) continue;

        for (const factor of factors) {
          const key = factor.metric.period ? `${factor.metric.type}:${factor.metric.period}` : factor.metric.type;
          const rawVal = symVals.get(key);
          const stats = factorStats.get(key);
          if (rawVal !== undefined && stats) {
            const zScore = stats.std > 0 ? (rawVal - stats.mean) / stats.std : 0;
            totalScore += factor.weight * zScore;
            validFactors++;
          }
        }

        if (validFactors > 0) {
          symbolScores.push({ symbol, score: totalScore });
        }
      }

      // Sort by score descending and select topN
      symbolScores.sort((a, b) => {
        if (Math.abs(a.score - b.score) < 1e-12) {
          return a.symbol.localeCompare(b.symbol);
        }
        return b.score - a.score;
      });
      const selected = symbolScores.slice(0, topN).map(ss => ss.symbol);
      activeSymbols.push(...selected);
    } else if (dsl.logic.type === "custom") {
      const { entry, exit } = dsl.logic;
      for (const symbol of dsl.universe) {
        const bars = ctx.history(symbol);
        const currentlyHolding = ctx.portfolio.positions[symbol]?.qty > 0 || holdings.get(symbol) === true;
        
        let shouldHold = currentlyHolding;
        if (!currentlyHolding) {
          if (evaluateConditionGroup(bars, entry)) {
            shouldHold = true;
          }
        } else {
          if (evaluateConditionGroup(bars, exit)) {
            shouldHold = false;
          }
        }

        holdings.set(symbol, shouldHold);
        if (shouldHold) {
          activeSymbols.push(symbol);
        }
      }
    }

    // 3. Apply sizing scheme to active symbols
    const weights: Record<string, number> = {};
    if (activeSymbols.length > 0) {
      const N = activeSymbols.length;
      const { scheme, maxPerSymbol, totalExposure } = dsl.sizing;

      if (scheme === "equalWeight") {
        const weight = Math.min(totalExposure / N, maxPerSymbol);
        for (const sym of activeSymbols) {
          weights[sym] = Math.round(weight * 1e6) / 1e6;
        }
      } else if (scheme === "fixedWeight") {
        const rawWeight = maxPerSymbol;
        const weight = N * rawWeight > totalExposure ? totalExposure / N : rawWeight;
        for (const sym of activeSymbols) {
          weights[sym] = Math.round(weight * 1e6) / 1e6;
        }
      } else if (scheme === "volInverse") {
        const vols: Record<string, number> = {};
        for (const sym of activeSymbols) {
          vols[sym] = computeVolatility(ctx.history(sym));
        }
        const invVols: Record<string, number> = {};
        let sumInvVols = 0;
        for (const sym of activeSymbols) {
          invVols[sym] = 1 / vols[sym]!;
          sumInvVols += invVols[sym]!;
        }

        if (sumInvVols > 0) {
          for (const sym of activeSymbols) {
            const rawW = totalExposure * (invVols[sym]! / sumInvVols);
            weights[sym] = Math.round(Math.min(rawW, maxPerSymbol) * 1e6) / 1e6;
          }
        } else {
          // Fallback to equal weight
          const weight = Math.min(totalExposure / N, maxPerSymbol);
          for (const sym of activeSymbols) {
            weights[sym] = Math.round(weight * 1e6) / 1e6;
          }
        }
      }
    }

    return { kind: "targetWeights", weights };
  };

  // Compile risk rules to RiskHook
  let peakEquity = 0;
  const risk: RiskHook = {
    check(intended, state, ctx): RiskDecision {
      peakEquity = Math.max(peakEquity, state.equity);
      const violatedRules: string[] = [];
      const { maxPerSymbol, maxDrawdownStop } = dsl.risk;
      
      let cardSymbol = intended[0]?.symbol ?? "*";
      let cardAction = "allow";
      let intendedWeightForCard: number | undefined;
      let resultingWeightForCard: number | undefined;

      // 1. Max Drawdown Stop-Loss rule
      if (maxDrawdownStop !== undefined && peakEquity > 0) {
        const dd = state.equity / peakEquity - 1;
        if (Math.abs(dd) > maxDrawdownStop) {
          violatedRules.push("maxDrawdownStop");
          // Liquidation: reject all intended buys/holds, force sell everything
          const liquidationOrders: OrderIntent[] = [];
          for (const [symbol, pos] of Object.entries(state.positions)) {
            if (pos.qty > 0) {
              liquidationOrders.push({
                symbol,
                side: "sell",
                targetWeight: 0,
                reason: "hard drawdown stop-loss triggered",
              });
            }
          }
          return {
            approved: liquidationOrders,
            rejected: intended.map(o => ({ order: o, rule: "maxDrawdownStop", reason: "drawdown exceeded threshold" })),
            level: "block",
            card: {
              date: ctx.date,
              symbol: "*",
              action: "liquidate",
              reason: `Max drawdown of ${Math.round(Math.abs(dd)*100)}% exceeded limit of ${Math.round(maxDrawdownStop*100)}%`,
              violatedRules,
              verdict: "block",
            },
          };
        }
      }

      // 2. Max weight per symbol rule
      const approved = intended.map((order) => {
        let weight = order.targetWeight;
        if (weight === undefined && order.weightDelta !== undefined) {
          weight = (state.positions[order.symbol]?.weight ?? 0) + order.weightDelta;
        }
        if (weight === undefined) {
          return order;
        }

        let nextWeight = weight;
        if (weight > maxPerSymbol) {
          nextWeight = maxPerSymbol;
          if (!violatedRules.includes("maxPerSymbol")) {
            violatedRules.push("maxPerSymbol");
          }
          cardSymbol = order.symbol;
          cardAction = "reduce";
          intendedWeightForCard = weight;
          resultingWeightForCard = nextWeight;
        }
        return { ...order, targetWeight: Math.round(nextWeight * 1e6) / 1e6 };
      });

      const level = violatedRules.length === 0 ? "pass" : "caution";
      return {
        approved,
        rejected: [],
        level,
        card: {
          date: ctx.date,
          symbol: cardSymbol,
          action: cardAction,
          reason: violatedRules.length === 0 ? "risk checks passed" : `risk hook adjusted: ${violatedRules.join(", ")}`,
          intendedWeight: intendedWeightForCard,
          resultingWeight: resultingWeightForCard,
          violatedRules,
          verdict: level === "pass" ? "allow" : "caution",
        },
      };
    },
  };

  return { strategy, risk, indicators };
}
