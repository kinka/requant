import type { Rule, RuleInput, RuleResult, OrderAmendment } from "../types";

export const sectorExposureRule: Rule = {
  id: "portfolio.sectorExposure",
  layer: "portfolio",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.portfolio?.sectorExposureLimit ?? 0.40;
    const sectorOf = input.ctx.sectorOf;

    if (!sectorOf) {
      return {
        ruleId: this.id,
        triggered: false,
        severity: "none",
        message: "无行业映射函数，跳过行业集中度检查"
      };
    }

    const sectorWeights = new Map<string, number>();
    const sectorSymbols = new Map<string, string[]>();

    for (const [symbol, pos] of Object.entries(input.projected.positions)) {
      const sector = sectorOf(symbol);
      if (sector) {
        sectorWeights.set(sector, (sectorWeights.get(sector) ?? 0) + pos.weight);
        if (!sectorSymbols.has(sector)) {
          sectorSymbols.set(sector, []);
        }
        sectorSymbols.get(sector)!.push(symbol);
      }
    }

    const amendments: OrderAmendment[] = [];
    const violatedSectors: string[] = [];

    for (const [sector, weight] of sectorWeights.entries()) {
      if (weight > limit) {
        violatedSectors.push(sector);
        const excess = weight - limit;
        const symbolsInSector = sectorSymbols.get(sector) ?? [];

        const buyOrders = input.intended.filter(o => {
          if (!symbolsInSector.includes(o.symbol)) return false;
          const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
          const tgtWeight = o.targetWeight ?? curWeight;
          return tgtWeight > curWeight;
        });

        const totalIncrease = buyOrders.reduce((sum, o) => {
          const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
          const tgtWeight = o.targetWeight ?? curWeight;
          return sum + (tgtWeight - curWeight);
        }, 0);

        if (totalIncrease > 0) {
          const scale = Math.max(0, 1 - excess / totalIncrease);
          for (const o of buyOrders) {
            const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
            const tgtWeight = o.targetWeight ?? curWeight;
            const newTgt = curWeight + (tgtWeight - curWeight) * scale;
            amendments.push({
              symbol: o.symbol,
              newTargetWeight: Math.max(0, Number(newTgt.toFixed(4))),
              reason: `行业 [${sector}] 目标仓位 ${(weight * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%，已削减买单`
            });
          }
        }
      }
    }

    if (amendments.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `行业持仓超限: ${violatedSectors.join(", ")}`,
        amendments
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "行业持仓比例正常"
    };
  }
};

export const concentrationRule: Rule = {
  id: "portfolio.concentration",
  layer: "portfolio",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.portfolio?.concentrationLimit ?? 0.60; // 默认前三大持仓和不超过 60%
    const weights = Object.values(input.projected.positions)
      .map(p => p.weight)
      .sort((a, b) => b - a);

    const top3Sum = weights.slice(0, 3).reduce((sum, w) => sum + w, 0);

    if (top3Sum > limit) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `前三大持仓权重和 ${(top3Sum * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%`,
        metrics: { current: top3Sum, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "集中度正常",
      metrics: { current: top3Sum, limit }
    };
  }
};

export const highVolShareRule: Rule = {
  id: "portfolio.highVolShare",
  layer: "portfolio",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.portfolio?.highVolShareLimit ?? 0.30; // 默认高波动资产占比不超过 30%
    const getHistoricalBars = input.ctx.getHistoricalBars;

    if (!getHistoricalBars) {
      return {
        ruleId: this.id,
        triggered: false,
        severity: "none",
        message: "无行情数据，跳过高波动资产占比检查"
      };
    }

    let highVolWeightSum = 0;
    for (const [symbol, pos] of Object.entries(input.projected.positions)) {
      const bars = getHistoricalBars(symbol, 20);
      if (bars.length < 5) continue;

      const returns: number[] = [];
      for (let i = 1; i < bars.length; i++) {
        const prev = bars[i - 1]!.close;
        const curr = bars[i]!.close;
        if (prev > 0) {
          returns.push(curr / prev - 1);
        }
      }

      if (returns.length < 3) continue;

      const mean = returns.reduce((sum, val) => sum + valueOrZero(val), 0) / returns.length;
      const variance = returns.reduce((sum, val) => sum + Math.pow(valueOrZero(val) - mean, 2), 0) / (returns.length - 1);
      const dailyVol = Math.sqrt(variance);
      const annVol = dailyVol * Math.sqrt(244);

      if (annVol > 0.30) { // 30% 年化波动为高波动
        highVolWeightSum += pos.weight;
      }
    }

    if (highVolWeightSum > limit) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `高波动资产总占比 ${(highVolWeightSum * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%`,
        metrics: { current: highVolWeightSum, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "高波动资产占比正常",
      metrics: { current: highVolWeightSum, limit }
    };
  }
};

function valueOrZero(val: number | undefined): number {
  return typeof val === "number" && !isNaN(val) ? val : 0;
}
