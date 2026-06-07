import type { PortfolioSnapshot } from "../../engine/src/types";
import type { RiskContext } from "./types";

export function riskScore(
  state: PortfolioSnapshot,
  ctx: RiskContext
): { score: number; breakdown: Record<string, number> } {
  const accountConfig = ctx.config.risk?.account;
  const portfolioConfig = ctx.config.risk?.portfolio;
  const behaviorConfig = ctx.config.risk?.behavior;
  const weightsConfig = ctx.config.risk?.scoreWeights;

  const weights = {
    exposure: weightsConfig?.exposure ?? 0.25,
    drawdown: weightsConfig?.drawdown ?? 0.30,
    concentration: weightsConfig?.concentration ?? 0.20,
    behavior: weightsConfig?.behavior ?? 0.15,
    volatility: weightsConfig?.volatility ?? 0.10
  };

  // 1. Exposure Score
  let totalPositionValue = 0;
  for (const pos of Object.values(state.positions)) {
    totalPositionValue += pos.marketValue;
  }
  const exposure = totalPositionValue / (state.equity || 1.0);
  const exposureLimit = accountConfig?.totalExposureLimit ?? 0.8;
  const exposureScore = exposure >= exposureLimit ? 100 : Math.max(0, (exposure / exposureLimit) * 100);

  // 2. Drawdown Score
  let peak = 0;
  for (const pt of ctx.equityHistory) {
    if (pt.equity > peak) {
      peak = pt.equity;
    }
  }
  const drawdown = peak === 0 ? 0 : 1.0 - state.equity / peak;
  const drawdownLimit = accountConfig?.maxDrawdownStop ?? 0.15;
  const drawdownScore = drawdown >= drawdownLimit ? 100 : Math.max(0, (drawdown / drawdownLimit) * 100);

  // 3. Concentration Score
  const sortedWeights = Object.values(state.positions)
    .map(p => p.weight)
    .sort((a, b) => b - a);
  const top3Sum = sortedWeights.slice(0, 3).reduce((sum, w) => sum + w, 0);
  const concentrationLimit = portfolioConfig?.concentrationLimit ?? 0.60;
  const concentrationScore = top3Sum >= concentrationLimit ? 100 : Math.max(0, (top3Sum / concentrationLimit) * 100);

  // 4. Behavior Score
  const consecutiveLosses = ctx.behaviorState?.consecutiveLosses ?? 0;
  const maxLosses = behaviorConfig?.consecutiveLossThreshold ?? 5;
  const isCooldown = ctx.behaviorState?.cooldownUntil && ctx.date <= ctx.behaviorState.cooldownUntil;
  let behaviorScore = 0;
  if (isCooldown) {
    behaviorScore = 100;
  } else {
    behaviorScore = consecutiveLosses >= maxLosses ? 100 : Math.max(0, (consecutiveLosses / maxLosses) * 100);
  }

  // 5. Volatility Score
  let highVolShare = 0;
  if (ctx.getHistoricalBars) {
    let highVolWeightSum = 0;
    for (const [symbol, pos] of Object.entries(state.positions)) {
      const bars = ctx.getHistoricalBars(symbol, 20);
      if (bars.length >= 5) {
        const returns: number[] = [];
        for (let i = 1; i < bars.length; i++) {
          const prev = bars[i - 1]!.close;
          const curr = bars[i]!.close;
          if (prev > 0) {
            returns.push(curr / prev - 1);
          }
        }
        if (returns.length >= 3) {
          const mean = returns.reduce((sum, val) => sum + val, 0) / returns.length;
          const variance = returns.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / (returns.length - 1);
          const dailyVol = Math.sqrt(variance);
          const annVol = dailyVol * Math.sqrt(244);
          if (annVol > 0.30) {
            highVolWeightSum += pos.weight;
          }
        }
      }
    }
    const highVolLimit = portfolioConfig?.highVolShareLimit ?? 0.30;
    highVolShare = highVolWeightSum >= highVolLimit ? 100 : Math.max(0, (highVolWeightSum / highVolLimit) * 100);
  }

  // Synthesis
  const totalWeight = weights.exposure + weights.drawdown + weights.concentration + weights.behavior + weights.volatility;
  const score = (
    exposureScore * weights.exposure +
    drawdownScore * weights.drawdown +
    concentrationScore * weights.concentration +
    behaviorScore * weights.behavior +
    highVolShare * weights.volatility
  ) / (totalWeight || 1.0);

  const breakdown = {
    exposure: Math.round(exposureScore),
    drawdown: Math.round(drawdownScore),
    concentration: Math.round(concentrationScore),
    behavior: Math.round(behaviorScore),
    volatility: Math.round(highVolShare)
  };

  return {
    score: Math.round(score),
    breakdown
  };
}
