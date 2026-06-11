import { z } from "zod";

import { runBacktest } from "../../packages/engine/src/engine";
import type {
  BacktestConfig,
  BacktestResult,
  DataSet,
  DecisionCard,
  IndicatorSpec,
  OrderIntent,
  PortfolioSnapshot,
  RiskDecision,
  RiskHook,
  StrategyFn,
} from "../../packages/engine/src/types";

export const strategySpecSchema = z.object({
  name: z.string().min(1).max(60),
  type: z.enum(["maTrend", "momentumRotation", "buyHold"]),
  symbols: z.array(z.string().regex(/^\d{6}$/)).min(1).max(10),
  params: z.object({
    maPeriod: z.number().int().min(2).max(250).optional(),
    momentumPeriod: z.number().int().min(2).max(250).optional(),
    maxPositionWeight: z.number().min(0.05).max(1).default(0.5),
    maxTotalExposure: z.number().min(0.1).max(1).default(0.8),
    stopLoss: z.number().min(0.02).max(0.5).optional(),
  }),
  rationale: z.string().max(500).default(""),
});

export type StrategySpec = z.infer<typeof strategySpecSchema>;

function price(bar: { close: number; adjClose?: number }): number {
  return bar.adjClose ?? bar.close;
}

// 风控钩子：basicRiskHook 的可配置版本（那边写死 0.2/0.8）
export function makeRiskHook(maxPerSymbol: number, maxTotalExposure: number): RiskHook {
  return {
    check(intended, state, ctx): RiskDecision {
      const violatedRules: string[] = [];
      const weights = new Map<string, number>();
      const targetOf = (order: OrderIntent): number | undefined =>
        order.targetWeight ?? (order.weightDelta === undefined
          ? undefined
          : (state.positions[order.symbol]?.weight ?? 0) + order.weightDelta);

      const capped = intended.map((order) => {
        const weight = targetOf(order);
        if (weight === undefined) return order;
        let next = weight;
        if (weight > maxPerSymbol) {
          next = maxPerSymbol;
          if (!violatedRules.includes("maxPerSymbol")) violatedRules.push("maxPerSymbol");
        }
        weights.set(order.symbol, Math.max(0, next));
        return { ...order, targetWeight: next };
      });

      const total = [...weights.values()].reduce((sum, value) => sum + value, 0);
      let approved = capped;
      if (total > maxTotalExposure) {
        const scale = maxTotalExposure / total;
        violatedRules.push("maxTotalExposure");
        approved = capped.map((order) =>
          order.targetWeight === undefined
            ? order
            : { ...order, targetWeight: Math.max(0, order.targetWeight) * scale },
        );
      }

      const level = violatedRules.length === 0 ? "pass" : "caution";
      const card: DecisionCard = {
        date: ctx.date,
        symbol: intended[0]?.symbol ?? "*",
        action: level === "pass" ? "allow" : "reduce",
        reason: level === "pass" ? "risk checks passed" : "user risk bounds adjusted target weights",
        violatedRules,
        verdict: level === "pass" ? "allow" : "caution",
      };
      return { approved, rejected: [], level, card };
    },
  };
}

export interface CompiledStrategy {
  fn: StrategyFn;
  indicators: IndicatorSpec[];
}

// 再平衡带宽：目标权重与当前权重差异小于带宽时维持现状，避免每日微调产生换手
const REBALANCE_BAND = 0.02;

function withBand(
  ctx: Parameters<StrategyFn>[0],
  desired: Record<string, number>,
): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const [symbol, target] of Object.entries(desired)) {
    const current = ctx.portfolio.positions[symbol]?.weight ?? 0;
    weights[symbol] = Math.abs(target - current) < REBALANCE_BAND ? current : target;
  }
  return weights;
}

export function compileStrategy(spec: StrategySpec): CompiledStrategy {
  const { symbols } = spec;
  if (spec.type === "maTrend") {
    const period = spec.params.maPeriod ?? 20;
    const key = `sma:${period}`;
    return {
      indicators: [{ type: "sma", period }],
      fn: (ctx) => {
        const weights: Record<string, number> = {};
        const each = 1 / symbols.length;
        for (const symbol of symbols) {
          const ma = ctx.indicator(symbol, key);
          const bars = ctx.history(symbol, 1);
          const last = bars.at(-1);
          weights[symbol] = ma !== undefined && last && price(last) > ma ? each : 0;
        }
        return { kind: "targetWeights", weights: withBand(ctx, weights) };
      },
    };
  }

  if (spec.type === "momentumRotation") {
    const period = spec.params.momentumPeriod ?? 20;
    const key = `rollingReturn:${period}`;
    return {
      indicators: [{ type: "rollingReturn", period }],
      fn: (ctx) => {
        let best: string | null = null;
        let bestMomentum = -Infinity;
        for (const symbol of symbols) {
          const momentum = ctx.indicator(symbol, key);
          if (momentum !== undefined && momentum > bestMomentum) {
            bestMomentum = momentum;
            best = symbol;
          }
        }
        const weights: Record<string, number> = Object.fromEntries(symbols.map((s) => [s, 0]));
        // 动量为负时空仓防御
        if (best && bestMomentum > 0) weights[best] = 1;
        return { kind: "targetWeights", weights: withBand(ctx, weights) };
      },
    };
  }

  return {
    indicators: [],
    fn: (ctx) => ({
      kind: "targetWeights",
      weights: withBand(
        ctx,
        Object.fromEntries(symbols.map((symbol) => [symbol, 1 / symbols.length])),
      ),
    }),
  };
}

export interface BacktestRunOptions {
  startDate?: string;
  endDate?: string;
  initialCash?: number;
}

export interface BacktestRunResult {
  spec: StrategySpec;
  startDate: string;
  endDate: string;
  initialCash: number;
  metrics: BacktestResult["metrics"];
  equityCurve: BacktestResult["equityCurve"];
  benchmarkCurve: { date: string; equity: number }[];
  trades: BacktestResult["trades"];
  decisionCardCount: number;
  notes: string[];
}

// 等权持有全部标的的基准净值（与策略同窗口、同起点资金）
function benchmarkCurve(
  dataset: DataSet,
  symbols: string[],
  days: string[],
  initialCash: number,
): { date: string; equity: number }[] {
  const basePrices = new Map<string, number>();
  const curve: { date: string; equity: number }[] = [];
  for (const day of days) {
    let sum = 0;
    let count = 0;
    for (const symbol of symbols) {
      const bar = dataset.instruments.get(symbol)?.bars.find((item) => item.date === day);
      if (!bar) continue;
      const current = price(bar);
      if (!basePrices.has(symbol)) basePrices.set(symbol, current);
      sum += current / basePrices.get(symbol)!;
      count += 1;
    }
    if (count > 0) curve.push({ date: day, equity: (sum / count) * initialCash });
  }
  return curve;
}

export function runSpecBacktest(
  dataset: DataSet,
  spec: StrategySpec,
  opts: BacktestRunOptions = {},
): BacktestRunResult {
  const missing = spec.symbols.filter((symbol) => !dataset.instruments.has(symbol));
  if (missing.length > 0) {
    throw new Error(`no local data for symbols: ${missing.join(",")}`);
  }

  const startDate = opts.startDate ?? dataset.tradingDays[0]!;
  const endDate = opts.endDate ?? dataset.tradingDays.at(-1)!;
  const initialCash = opts.initialCash ?? 100_000;
  const compiled = compileStrategy(spec);

  const config: BacktestConfig = {
    initialCash,
    cost: { commissionRate: 0.00025, minCommission: 5, slippageBps: 2, stampDutyRate: 0.0005 },
    risk: makeRiskHook(spec.params.maxPositionWeight, spec.params.maxTotalExposure),
    executionPrice: "nextOpen",
    startDate,
    endDate,
    indicators: compiled.indicators,
  };

  const result = runBacktest(dataset, compiled.fn, config);
  const days = dataset.tradingDays.filter((day) => day >= startDate && day <= endDate);
  const notes: string[] = [
    "执行价: 次日开盘价；成本: 佣金0.025%(最低5元)+滑点2bp+卖出印花税0.05%",
  ];
  if (spec.params.stopLoss !== undefined) {
    notes.push(`止损线 ${(spec.params.stopLoss * 100).toFixed(0)}% 仅作为纪律提示，本回测未模拟盘中止损`);
  }

  return {
    spec,
    startDate,
    endDate,
    initialCash,
    metrics: result.metrics,
    equityCurve: result.equityCurve,
    benchmarkCurve: benchmarkCurve(dataset, spec.symbols, days, initialCash),
    trades: result.trades,
    decisionCardCount: result.decisionCards.length,
    notes,
  };
}
