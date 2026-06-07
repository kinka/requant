import type { Rule, RuleInput, RuleResult, OrderAmendment } from "../types";

export const strategyMaxDrawdownRule: Rule = {
  id: "strategy.maxDrawdown",
  layer: "strategy",
  evaluate(input: RuleInput): RuleResult {
    const limit = input.ctx.config.risk?.strategy?.maxDrawdownLimit ?? 0.10;
    
    // Strategy drawdown is equivalent to account drawdown for a single-strategy backtest/account
    let peak = 0;
    for (const pt of input.ctx.equityHistory) {
      if (pt.equity > peak) {
        peak = pt.equity;
      }
    }
    const drawdown = peak === 0 ? 0 : 1.0 - input.current.equity / peak;

    if (drawdown > limit) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `策略当前回撤 ${(drawdown * 100).toFixed(1)}% 超过设定的策略回撤限制 ${(limit * 100).toFixed(0)}%，建议暂停新开仓`,
        metrics: { current: drawdown, limit }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "策略回撤正常",
      metrics: { current: drawdown, limit }
    };
  }
};

export const consecutiveLossRule: Rule = {
  id: "strategy.consecutiveLoss",
  layer: "strategy",
  evaluate(input: RuleInput): RuleResult {
    const threshold = input.ctx.config.risk?.strategy?.consecutiveLossThreshold ?? 5;
    const losses = input.ctx.behaviorState?.consecutiveLosses ?? 0;

    if (losses >= threshold) {
      // block all buy orders
      const buyIntents = input.intended.filter(o => {
        const curWeight = input.current.positions[o.symbol]?.weight ?? 0;
        const tgtWeight = o.targetWeight ?? curWeight;
        return tgtWeight > curWeight || o.side === "buy";
      });

      const amendments: OrderAmendment[] = buyIntents.map(o => ({
        symbol: o.symbol,
        drop: true,
        reason: `策略已连续亏损 ${losses} 次（超过阻止线 ${threshold} 次），暂停新买入`
      }));

      return {
        ruleId: this.id,
        triggered: true,
        severity: "block",
        message: `策略已连续亏损 ${losses} 次（超过阻止线 ${threshold} 次），触发强制冷却，拦截新买入`,
        amendments,
        metrics: { current: losses, limit: threshold }
      };
    } else if (losses >= 3) {
      return {
        ruleId: this.id,
        triggered: true,
        severity: "caution",
        message: `策略已连续亏损 ${losses} 次，达到警示线（3次），建议谨慎并填写继续理由`,
        metrics: { current: losses, limit: threshold }
      };
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: `策略连续亏损次数正常 (${losses}次)`,
      metrics: { current: losses, limit: threshold }
    };
  }
};

export const signalDecayRule: Rule = {
  id: "strategy.signalDecay",
  layer: "strategy",
  evaluate(input: RuleInput): RuleResult {
    const trades = input.ctx.behaviorState?.recentTrades ?? [];
    if (trades.length >= 5) {
      const winningTrades = trades.filter(t => t.pnl > 0).length;
      const winRate = winningTrades / trades.length;
      
      if (winRate < 0.20) {
        return {
          ruleId: this.id,
          triggered: true,
          severity: "caution",
          message: `近 ${trades.length} 笔交易胜率 ${(winRate * 100).toFixed(0)}% 显著低于基线(20%)，存在信号衰减风险`,
          metrics: { current: winRate, limit: 0.20 }
        };
      }
    }

    return {
      ruleId: this.id,
      triggered: false,
      severity: "none",
      message: "信号胜率在正常基线范围"
    };
  }
};
