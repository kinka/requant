import type { Rule, RuleInput, RuleResult, OrderAmendment } from "../types";

export const totalExposureRule: Rule = {
  id: "account.totalExposure",
  layer: "account",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.account?.totalExposureLimit ?? 0.8;
    
    // Calculate total exposure of projected portfolio
    let totalPositionValue = 0;
    for (const pos of Object.values(input.projected.positions)) {
      totalPositionValue += pos.marketValue;
    }
    const totalExposure = totalPositionValue / (input.projected.equity || 1.0);

    if (totalExposure > limit) {
      const excess = totalExposure - limit;
      
      // Collect buy orders (orders that increase weight)
      const buyOrders = input.intended.filter(o => {
        const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
        const tgtWeight = o.targetWeight ?? curWeight;
        return tgtWeight > curWeight;
      });

      const totalIncrease = buyOrders.reduce((sum, o) => {
        const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
        const tgtWeight = o.targetWeight ?? curWeight;
        return sum + (tgtWeight - curWeight);
      }, 0);

      const amendments: OrderAmendment[] = [];
      if (totalIncrease > 0) {
        const scale = Math.max(0, 1 - excess / totalIncrease);
        for (const o of buyOrders) {
          const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
          const tgtWeight = o.targetWeight ?? curWeight;
          const newTgt = curWeight + (tgtWeight - curWeight) * scale;
          amendments.push({
            symbol: o.symbol,
            newTargetWeight: Math.max(0, Number(newTgt.toFixed(4))),
            reason: `账户总仓位 ${(totalExposure * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%，已按比例削减买单`
          });
        }
      }

      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `账户总仓位 ${(totalExposure * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%`,
        amendments,
        metrics: { current: totalExposure, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "账户总仓位正常",
      metrics: { current: totalExposure, limit }
    };
  }
};

export const cashFloorRule: Rule = {
  id: "account.cashFloor",
  layer: "account",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.account?.cashFloorLimit ?? 0.2;
    const cashRatio = input.projected.cash / (input.projected.equity || 1.0);

    if (cashRatio < limit) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `成交后现金比例 ${(cashRatio * 100).toFixed(1)}% 低于下限 ${(limit * 100).toFixed(0)}%`,
        metrics: { current: cashRatio, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "现金比例充足",
      metrics: { current: cashRatio, limit }
    };
  }
};

function getPeakEquity(equityHistory: { date: string; equity: number }[]): number {
  let peak = 0;
  for (const pt of equityHistory) {
    if (pt.equity > peak) {
      peak = pt.equity;
    }
  }
  return peak;
}

export const maxDrawdownWarnRule: Rule = {
  id: "account.maxDrawdownWarn",
  layer: "account",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.account?.maxDrawdownWarn ?? 0.10;
    const peak = getPeakEquity(input.ctx.equityHistory);
    const drawdown = peak === 0 ? 0 : 1.0 - input.current.equity / peak;

    if (drawdown >= limit) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `账户当前回撤 ${(drawdown * 100).toFixed(1)}% 已触发预警线 ${(limit * 100).toFixed(0)}%`,
        metrics: { current: drawdown, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "账户回撤正常",
      metrics: { current: drawdown, limit }
    };
  }
};

export const maxDrawdownStopRule: Rule = {
  id: "account.maxDrawdownStop",
  layer: "account",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.account?.maxDrawdownStop ?? 0.15;
    const peak = getPeakEquity(input.ctx.equityHistory);
    const drawdown = peak === 0 ? 0 : 1.0 - input.current.equity / peak;

    if (drawdown >= limit) {
      // block all buy orders
      const buyIntents = input.intended.filter(o => {
        const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
        const tgtWeight = o.targetWeight ?? curWeight;
        return tgtWeight > curWeight || o.side === "buy";
      });

      const amendments: OrderAmendment[] = buyIntents.map(o => ({
        symbol: o.symbol,
        drop: true,
        reason: "账户回撤触及阻止线，拦截所有买单"
      }));

      return {
        ruleId: this.id,
        triggered: true,
        severity: "block",
        message: `账户当前回撤 ${(drawdown * 100).toFixed(1)}% 已触及阻止线 ${(limit * 100).toFixed(0)}%，拦截所有买入指令并建议减仓`,
        amendments,
        metrics: { current: drawdown, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "账户未触及回撤阻止线",
      metrics: { current: drawdown, limit }
    };
  }
};

export const monthlyLossLimitRule: Rule = {
  id: "account.monthlyLossLimit",
  layer: "account",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.account?.monthlyLossLimit ?? 0.10;
    
    // Find first equity point in the current month
    const currentMonth = input.ctx.date.slice(0, 7); // 'YYYY-MM'
    const monthPoints = input.ctx.equityHistory.filter(pt => pt.date.startsWith(currentMonth));
    
    if (monthPoints.length === 0) {
      return {
        ruleId: this.id,
        triggered: false,
        severity: "none",
        message: "本月无历史净值数据",
        metrics: { current: 0, limit }
      };
    }

    const startOfMonthEquity = monthPoints[0]!.equity;
    const monthlyReturn = (input.current.equity - startOfMonthEquity) / startOfMonthEquity;
    const loss = -monthlyReturn;

    if (loss >= limit) {
      const buyIntents = input.intended.filter(o => {
        const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
        const tgtWeight = o.targetWeight ?? curWeight;
        return tgtWeight > curWeight || o.side === "buy";
      });

      const amendments: OrderAmendment[] = buyIntents.map(o => ({
        symbol: o.symbol,
        drop: true,
        reason: "当月累计亏损触及上限，拦截新开仓/买入"
      }));

      return {
        ruleId: this.id,
        triggered: true,
        severity: "block",
        message: `当月累计亏损 ${(loss * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%，拦截新买入`,
        amendments,
        metrics: { current: loss, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "月度亏损正常",
      metrics: { current: loss, limit }
    };
  }
};
