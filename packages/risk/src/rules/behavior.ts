import type { Rule, RuleInput, RuleResult, OrderAmendment, BehaviorState, RiskConfig } from "../types";

export function updateBehaviorState(
  state: BehaviorState,
  closedTrade: { date: string; pnl: number; symbol: string },
  config?: RiskConfig
): BehaviorState {
  const threshold = config?.behavior?.consecutiveLossThreshold ?? 5;
  const cooldownDays = config?.behavior?.cooldownDays ?? 5;

  const nextState = {
    ...state,
    recentTrades: [...state.recentTrades, closedTrade].slice(-10), // keep last 10 trades
  };

  if (closedTrade.pnl < 0) {
    nextState.consecutiveLosses = state.consecutiveLosses + 1;
    nextState.lastLossDate = closedTrade.date;
    
    if (nextState.consecutiveLosses >= threshold) {
      // Set cooldown period
      const d = new Date(closedTrade.date);
      d.setDate(d.getDate() + cooldownDays);
      nextState.cooldownUntil = d.toISOString().slice(0, 10);
    }
  } else if (closedTrade.pnl > 0) {
    nextState.consecutiveLosses = 0; // reset on profit
  }

  return nextState;
}

export const cooldownActiveRule: Rule = {
  id: "behavior.cooldownActive",
  layer: "behavior",
  evaluate(input: RuleInput): RuleResult {
    const cooldownUntil = input.ctx.behaviorState?.cooldownUntil;
    const currentDate = input.ctx.date;

    if (cooldownUntil && currentDate <= cooldownUntil) {
      const buyIntents = input.intended.filter(o => {
        const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
        const tgtWeight = o.targetWeight ?? curWeight;
        return tgtWeight > curWeight || o.side === "buy";
      });

      const amendments: OrderAmendment[] = buyIntents.map(o => ({
        symbol: o.symbol,
        drop: true,
        reason: `账户处于交易冷静期（至 ${cooldownUntil}），拦截买入指令`
      }));

      return {
        ruleId: this.id,
        triggered: true,
        severity: "block",
        message: `当前处于连续亏损冷静期（至 ${cooldownUntil}），禁止新开仓和加仓`,
        amendments
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "不处于冷静期"
    };
  }
};

export const addAfterLossRule: Rule = {
  id: "behavior.addAfterLoss",
  layer: "behavior",
  evaluate(input: RuleInput): RuleResult {
    const recentTrades = input.ctx.behaviorState?.recentTrades ?? [];
    const triggeredSymbols: string[] = [];

    for (const order of input.intended) {
      const curWeight = input.current.positions[order.symbol]?.weight ?? 0;
      const tgtWeight = order.targetWeight ?? curWeight;
      
      // Is buying / adding weight?
      if (tgtWeight > curWeight || order.side === "buy") {
        // Find last trade of this symbol
        const symbolTrades = recentTrades.filter(t => t.symbol === order.symbol);
        if (symbolTrades.length > 0) {
          const lastTrade = symbolTrades[symbolTrades.length - 1]!;
          if (lastTrade.pnl < 0) {
            triggeredSymbols.push(order.symbol);
          }
        }
      }
    }

    if (triggeredSymbols.length > 0) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `对近期发生亏损的标的 ${triggeredSymbols.join(", ")} 试图立即加仓，可能存在不理性报复性交易风险，建议填写交易理由`
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "无亏损后加仓行为"
    };
  }
};

export const overtradingRule: Rule = {
  id: "behavior.overtrading",
  layer: "behavior",
  evaluate(input: RuleInput): RuleResult {
    const threshold = input.ctx.config.risk?.behavior?.overtradingThreshold ?? 10;
    const recentTrades = input.ctx.behaviorState?.recentTrades ?? [];

    // Filter trades in the last 20 calendar days from ctx.date
    const curDate = new Date(input.ctx.date);
    const limitDate = new Date(curDate);
    limitDate.setDate(limitDate.getDate() - 20);

    const tradesInWindow = recentTrades.filter(t => {
      const tDate = new Date(t.date);
      return tDate >= limitDate && tDate <= curDate;
    });

    if (tradesInWindow.length > threshold) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `近20日交易频次达 ${tradesInWindow.length} 次，超过频次上限 ${threshold} 次，建议放缓交易节奏`,
        metrics: { current: tradesInWindow.length, limit: threshold }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: `交易频次正常 (近20日 ${tradesInWindow.length} 次)`,
      metrics: { current: tradesInWindow.length, limit: threshold }
    };
  }
};

export const planDeviationRule: Rule = {
  id: "behavior.planDeviation",
  layer: "behavior",
  evaluate(input: RuleInput): RuleResult {
    const threshold = input.ctx.config.risk?.behavior?.planDeviationThreshold ?? 0.30;
    const state = input.ctx.behaviorState;

    if (state) {
      const total = state.plannedTradeCount + state.unplannedTradeCount;
      if (total >= 5) {
        const ratio = state.unplannedTradeCount / total;
        if (ratio > threshold) {
          return {
            ruleId: this.id,
            triggered: true,
            severity: "caution",
            message: `计划外交易占比 ${(ratio * 100).toFixed(0)}% 超过设定上限 ${(threshold * 100).toFixed(0)}%，建议严格遵守策略纪律`,
            metrics: { current: ratio, limit: threshold }
          };
        }
      }
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "计划外交易占比正常"
    };
  }
};
