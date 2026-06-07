import type { BacktestConfig, BacktestResult, DecisionCard, OrderIntent, PortfolioSnapshot, RiskDecision, RiskHook } from "../../engine/src/types";
import type { BehaviorState, RiskConfig, RiskContext, Rule, RuleResult } from "./types";
import { createRiskContext, simulateProjected } from "./context";
import { defaultRules } from "./rules/registry";
import { resolve } from "./resolve";
import { buildCard, buildAccountCard } from "./card";
import { riskScore } from "./score";
import { updateBehaviorState } from "./rules/behavior";

export function riskConfigFromDSL(dsl: any): RiskConfig {
  const dslRisk = dsl?.risk ?? {};
  
  // Map typical DSL risk structures to RiskConfig
  const config: RiskConfig = {
    account: {
      totalExposureLimit: dslRisk.maxTotalExposure ?? dslRisk.totalExposureLimit ?? 0.8,
      cashFloorLimit: dslRisk.cashFloorLimit ?? 0.2,
      maxDrawdownWarn: dslRisk.maxDrawdownWarn ?? 0.10,
      maxDrawdownStop: dslRisk.maxDrawdownStop ?? 0.15,
      monthlyLossLimit: dslRisk.monthlyLossLimit ?? 0.10,
    },
    instrument: {
      maxWeightLimit: dslRisk.maxPerSymbol ?? dslRisk.maxWeightLimit ?? 0.20,
      stopLossPct: dslRisk.stopLossPct ?? dslRisk.stopLoss ?? 0.08,
      volatilityLimit: dslRisk.volatilityLimit ?? 0.40,
      liquidityLimit: dslRisk.liquidityLimit ?? 1000000,
    },
    portfolio: {
      sectorExposureLimit: dslRisk.sectorExposureLimit ?? 0.40,
      concentrationLimit: dslRisk.concentrationLimit ?? 0.60,
      highVolShareLimit: dslRisk.highVolShareLimit ?? 0.30,
    },
    strategy: {
      maxDrawdownLimit: dslRisk.strategyMaxDrawdown ?? 0.10,
      consecutiveLossThreshold: dslRisk.consecutiveLossThreshold ?? 5,
    },
    behavior: {
      cooldownDays: dslRisk.cooldownDays ?? 5,
      consecutiveLossThreshold: dslRisk.consecutiveLossThreshold ?? 5,
      overtradingThreshold: dslRisk.overtradingThreshold ?? 10,
      planDeviationThreshold: dslRisk.planDeviationThreshold ?? 0.30,
    }
  };
  return config;
}

export class RiskEngine implements RiskHook {
  private config: RiskConfig;
  private equityHistory: { date: string; equity: number }[] = [];
  private behaviorState: BehaviorState;
  private sectorOf?: (symbol: string) => string | undefined;
  private getHistoricalBars?: (symbol: string, days: number) => { close: number; high: number; low: number; date: string }[];
  private rules: Rule[];

  constructor(
    config: RiskConfig,
    deps?: {
      sectorOf?: (symbol: string) => string | undefined;
      behaviorState?: BehaviorState;
      getHistoricalBars?: (symbol: string, days: number) => { close: number; high: number; low: number; date: string }[];
      equityHistory?: { date: string; equity: number }[];
    }
  ) {
    this.config = config;
    this.sectorOf = deps?.sectorOf;
    this.getHistoricalBars = deps?.getHistoricalBars;
    this.equityHistory = deps?.equityHistory ?? [];
    this.behaviorState = deps?.behaviorState ?? {
      consecutiveLosses: 0,
      recentTrades: [],
      plannedTradeCount: 0,
      unplannedTradeCount: 0
    };

    // Filter enabled rules
    const enabledNames = config.enabledRules;
    if (enabledNames && enabledNames.length > 0) {
      this.rules = defaultRules.filter(r => enabledNames.includes(r.id));
    } else {
      this.rules = [...defaultRules];
    }
  }

  // Hook check for Backtest engine (narrow interface)
  check(
    intended: OrderIntent[],
    state: PortfolioSnapshot,
    ctx: { date: string; config: BacktestConfig }
  ): RiskDecision {
    // Record current equity point for history tracking
    if (this.equityHistory.length === 0 || this.equityHistory[this.equityHistory.length - 1]!.date !== ctx.date) {
      this.equityHistory.push({ date: ctx.date, equity: state.equity });
    }

    // Merge DSL configuration with engine config if needed
    const richCtx: RiskContext = {
      date: ctx.date,
      config: {
        ...ctx.config,
        risk: {
          ...ctx.config.risk,
          account: { ...this.config.account, ...(ctx.config.risk as any)?.account },
          instrument: { ...this.config.instrument, ...(ctx.config.risk as any)?.instrument },
          portfolio: { ...this.config.portfolio, ...(ctx.config.risk as any)?.portfolio },
          strategy: { ...this.config.strategy, ...(ctx.config.risk as any)?.strategy },
          behavior: { ...this.config.behavior, ...(ctx.config.risk as any)?.behavior },
          scoreWeights: { ...this.config.scoreWeights, ...(ctx.config.risk as any)?.scoreWeights }
        }
      },
      equityHistory: this.equityHistory,
      sectorOf: this.sectorOf,
      behaviorState: this.behaviorState,
      getHistoricalBars: this.getHistoricalBars
    };

    const evalResult = this.evaluate({ intended, current: state, ctx: richCtx });
    
    // Update internal behavior state (can be modified over time)
    if (evalResult.behaviorState) {
      this.behaviorState = evalResult.behaviorState;
    }

    return evalResult.decision;
  }

  // Rich context API (independent calling for frontend or vaccount)
  evaluate(input: { intended: OrderIntent[]; current: PortfolioSnapshot; ctx: RiskContext }): {
    decision: RiskDecision;
    cards: DecisionCard[];
    score: number;
    behaviorState: BehaviorState;
  } {
    const { intended, current, ctx } = input;

    // Inject our instance config elements into ctx if not set
    if (!ctx.config.risk) {
      ctx.config.risk = {};
    }
    ctx.config.risk.account = { ...this.config.account, ...ctx.config.risk.account };
    ctx.config.risk.instrument = { ...this.config.instrument, ...ctx.config.risk.instrument };
    ctx.config.risk.portfolio = { ...this.config.portfolio, ...ctx.config.risk.portfolio };
    ctx.config.risk.strategy = { ...this.config.strategy, ...ctx.config.risk.strategy };
    ctx.config.risk.behavior = { ...this.config.behavior, ...ctx.config.risk.behavior };
    ctx.config.risk.scoreWeights = { ...this.config.scoreWeights, ...ctx.config.risk.scoreWeights };

    if (!ctx.behaviorState) {
      ctx.behaviorState = this.behaviorState;
    }

    const projected = simulateProjected(intended, current);

    // Run all rules
    const ruleInput = {
      intended,
      projected,
      current,
      ctx
    };

    const results: RuleResult[] = this.rules.map(rule => rule.evaluate(ruleInput));

    // Arbitrate re-writing and rejections
    const resolved = resolve(results, intended, current);

    // Build symbol cards
    const cards: DecisionCard[] = [];
    const symbols = new Set(intended.map(o => o.symbol));
    
    for (const sym of symbols) {
      cards.push(buildCard(sym, intended, results, resolved, current, ctx));
    }

    // Account card
    const accCard = buildAccountCard(results, resolved, ctx);
    cards.push(accCard);

    // Score
    const scoreResult = riskScore(current, ctx);

    const decision: RiskDecision = {
      approved: resolved.approved,
      rejected: resolved.rejected,
      level: resolved.level,
      card: accCard
    };

    return {
      decision,
      cards,
      score: scoreResult.score,
      behaviorState: ctx.behaviorState
    };
  }

  // Record completed trade to advance behavior state machine
  onTradeClosed(trade: { date: string; pnl: number; symbol: string }): void {
    this.behaviorState = updateBehaviorState(this.behaviorState, trade, this.config);
  }

  getBehaviorState(): BehaviorState {
    return this.behaviorState;
  }

  getEquityHistory() {
    return this.equityHistory;
  }
}
