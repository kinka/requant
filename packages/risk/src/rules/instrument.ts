import type { Rule, RuleInput, RuleResult, OrderAmendment } from "../types";

export const maxWeightRule: Rule = {
  id: "instrument.maxWeight",
  layer: "instrument",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.instrument?.maxWeightLimit ?? 0.20;
    const amendments: OrderAmendment[] = [];
    const violatedSymbols: string[] = [];

    for (const [symbol, pos] of Object.entries(input.projected.positions)) {
      if (pos.weight > limit) {
        violatedSymbols.push(symbol);
        amendments.push({
          symbol,
          newTargetWeight: limit,
          reason: `单标的 ${symbol} 目标权重 ${(pos.weight * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%，削减至 ${(limit * 100).toFixed(0)}%`
        });
      }
    }

    if (amendments.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `单标的权重超限: ${violatedSymbols.join(", ")}`,
        amendments
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "单标的权重正常"
    };
  }
};

export const stopLossRule: Rule = {
  id: "instrument.stopLoss",
  layer: "instrument",
  evaluate(input: RuleInput): RuleResult {
    const stopLossPct = input.ctx.config.risk?.instrument?.stopLossPct ?? 0.08;
    const amendments: OrderAmendment[] = [];
    const triggeredSymbols: string[] = [];

    for (const [symbol, pos] of Object.entries(input.current.positions)) {
      if (pos.qty <= 0 || pos.avgCost <= 0) continue;
      
      const currentPrice = pos.marketValue / pos.qty;
      const lossPct = (pos.avgCost - currentPrice) / pos.avgCost;

      if (lossPct >= stopLossPct) {
        triggeredSymbols.push(symbol);
        amendments.push({
          symbol,
          newTargetWeight: 0,
          reason: `标的 ${symbol} 持仓浮亏 ${(lossPct * 100).toFixed(1)}% 已触发止损线 ${(stopLossPct * 100).toFixed(0)}%，建议清仓`
        });
      }
    }

    if (amendments.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `标的触发止损: ${triggeredSymbols.join(", ")}`,
        amendments
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "标的持仓盈亏正常"
    };
  }
};

export const volatilityRule: Rule = {
  id: "instrument.volatility",
  layer: "instrument",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.instrument?.volatilityLimit ?? 0.40; // 默认 40% 年化波动率
    const getHistoricalBars = input.ctx.getHistoricalBars;
    
    if (!getHistoricalBars) {
      // 缺失外部数据降级，直接通过
      return {
        ruleId: this.id,
        triggered: false,
        severity: "none",
        message: "缺失行情数据，跳过波动率检查"
      };
    }

    const triggeredSymbols: string[] = [];
    for (const order of input.intended) {
      const bars = getHistoricalBars(order.symbol, 20);
      if (bars.length < 5) continue;

      // Compute daily returns
      const returns: number[] = [];
      for (let i = 1; i < bars.length; i++) {
        const prev = bars[i - 1]!.close;
        const curr = bars[i]!.close;
        if (prev > 0) {
          returns.push(curr / prev - 1);
        }
      }

      if (returns.length < 3) continue;

      // Compute standard deviation
      const mean = returns.reduce((sum, val) => sum + valueOrZero(val), 0) / returns.length;
      const variance = returns.reduce((sum, val) => sum + Math.pow(valueOrZero(val) - mean, 2), 0) / (returns.length - 1);
      const dailyVol = Math.sqrt(variance);
      const annVol = dailyVol * Math.sqrt(244); // 年化波动率

      if (annVol > limit) {
        triggeredSymbols.push(order.symbol);
      }
    }

    if (triggeredSymbols.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `标的近20日波动率超限: ${triggeredSymbols.join(", ")}`
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "波动率正常"
    };
  }
};

function valueOrZero(val: number | undefined): number {
  return typeof val === "number" && !isNaN(val) ? val : 0;
}

export const liquidityRule: Rule = {
  id: "instrument.liquidity",
  layer: "instrument",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.instrument?.liquidityLimit ?? 1000000; // 默认 1,000,000 日均成交额
    const getHistoricalBars = input.ctx.getHistoricalBars;

    if (!getHistoricalBars) {
      return {
        ruleId: this.id,
        triggered: false,
        severity: "none",
        message: "缺失行情数据，跳过流动性检查"
      };
    }

    const triggeredSymbols: string[] = [];
    for (const order of input.intended) {
      const bars = getHistoricalBars(order.symbol, 20);
      if (bars.length === 0) continue;

      let totalTurnover = 0;
      let validDays = 0;
      for (const bar of bars) {
        // Estimate turnover using close * volume. If bar has volume we use it.
        const vol = (bar as any).volume ?? 0;
        if (vol > 0) {
          totalTurnover += bar.close * vol;
          validDays++;
        }
      }

      const avgTurnover = validDays > 0 ? totalTurnover / validDays : 0;
      if (validDays > 0 && avgTurnover < limit) {
        triggeredSymbols.push(order.symbol);
      }
    }

    if (triggeredSymbols.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `标的流动性不足: ${triggeredSymbols.join(", ")}`
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "流动性充足"
    };
  }
};

export const expectationGapRule: Rule = {
  id: "instrument.expectationGap",
  layer: "instrument",
  evaluate(input: RuleInput): RuleResult {
    const expectationGap = input.ctx.expectationGap;
    if (!expectationGap) {
      return {
        ruleId: this.id,
        triggered: false,
        severity: "none",
        message: "未配置预期差数据源，跳过预期差检查"
      };
    }

    const triggeredSymbols: string[] = [];
    const amendments: OrderAmendment[] = [];

    for (const order of input.intended) {
      if (order.side !== "buy") continue;

      const gap = expectationGap(order.symbol);
      if (gap && gap.realizationRisk === "high") {
        triggeredSymbols.push(order.symbol);
        // If the gap direction is miss or bigMiss, drop the order or caution
        if (gap.direction === "miss" || gap.direction === "bigMiss") {
          amendments.push({
            symbol: order.symbol,
            drop: true,
            reason: `标的 ${order.symbol} 业绩低于预期且股价已提前反应，预期兑现风险高，取消买入订单`
          });
        } else {
          // Just caution for priced-in beats
          amendments.push({
            symbol: order.symbol,
            newTargetWeight: (order.targetWeight ?? 0) * 0.5, // cut weight by 50%
            reason: `标的 ${order.symbol} 业绩符合/超预期但股价已大涨，可能利好定价充分，目标仓位减半`
          });
        }
      }
    }

    if (triggeredSymbols.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `标的预期兑现风险高: ${triggeredSymbols.join(", ")}`,
        amendments
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "标的预期风险正常"
    };
  }
};

