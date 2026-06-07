import type { Deviation } from "./types";
import type { AccountStore } from "./store/interface";
import type { DataSet } from "../../engine/src/types";

export async function computeDeviation(
  accountId: string,
  date: string,
  store: AccountStore,
  dataset?: DataSet
): Promise<Deviation> {
  const account = await store.getAccount(accountId);
  if (!account) {
    throw new Error(`Account not found: ${accountId}`);
  }

  // Get virtual state (ground truth following the strategy)
  const vState = account.state;

  // Get real state (reconstructed from confirmed fills)
  const rState = await store.getRealState(accountId, date);
  if (!rState) {
    throw new Error(`Real state could not be reconstructed for account ${accountId}`);
  }

  // Combine all symbols across both virtual and real states
  const allSymbols = Array.from(new Set([
    ...Object.keys(vState.positions),
    ...Object.keys(rState.positions)
  ])).sort((a, b) => a.localeCompare(b));

  let holdingOverlap = 0;
  let weightDeviation = 0;
  const topContributors: Deviation['topContributors'] = [];

  const vTotalExposure = allSymbols.reduce((sum, sym) => sum + (vState.positions[sym]?.weight ?? 0), 0);
  const rTotalExposure = allSymbols.reduce((sum, sym) => sum + (rState.positions[sym]?.weight ?? 0), 0);

  for (const symbol of allSymbols) {
    const vWeight = vState.positions[symbol]?.weight ?? 0;
    const rWeight = rState.positions[symbol]?.weight ?? 0;

    holdingOverlap += Math.min(vWeight, rWeight);
    const diff = Math.abs(vWeight - rWeight);
    weightDeviation += diff;

    if (diff > 1e-5) {
      let reason = "";
      if (vWeight > rWeight) {
        reason = rWeight === 0 ? "策略已建仓，真实账户未买入" : "真实账户配置不足";
      } else {
        reason = vWeight === 0 ? "策略已清仓，真实账户未卖出" : "真实账户超配";
      }
      topContributors.push({
        symbol,
        reason,
        magnitude: diff
      });
    }
  }

  // Sort top contributors descending by magnitude, alphabetical by symbol as tiebreaker
  topContributors.sort((a, b) => {
    if (Math.abs(a.magnitude - b.magnitude) > 1e-5) {
      return b.magnitude - a.magnitude;
    }
    return a.symbol.localeCompare(b.symbol);
  });

  // If both portfolios are empty (100% cash), holding overlap is 1.0 (perfect cash alignment)
  if (allSymbols.length === 0) {
    holdingOverlap = 1.0;
  }

  const exposureDeviation = Math.abs(vTotalExposure - rTotalExposure);

  const vReturn = (vState.equity - account.initialCash) / account.initialCash;
  const rReturn = (rState.equity - account.initialCash) / account.initialCash;
  const returnDeviation = rReturn - vReturn; // real return minus virtual return

  // Find max drawdowns
  const vPt = account.equityCurve.find(pt => pt.date === date);
  const vDrawdown = vPt?.drawdown ?? 0;
  
  // Real drawdown approximation
  const rDrawdown = 0; // standard mock for MVP deviation
  const drawdownDeviation = rDrawdown - vDrawdown;

  // Determine recommendation and rationale based on weight deviation
  let recommendation: Deviation['recommendation'] = 'aligned';
  let rationale = "真实账户与虚拟策略账户高度一致，无需调整。";

  if (weightDeviation >= 0.60) {
    recommendation = 'stop';
    rationale = `当前真实账户收益已严重偏离策略收益 (权重偏离 ${(weightDeviation * 100).toFixed(0)}%)。主要偏离原因：${topContributors.slice(0, 2).map(c => `${c.symbol}(${c.reason})`).join("、")}。建议停止跟踪并重建虚拟账户。`;
  } else if (weightDeviation >= 0.10) {
    recommendation = 'rebalance';
    rationale = `当前真实账户出现中等偏离 (权重偏离 ${(weightDeviation * 100).toFixed(0)}%)。主要偏离自：${topContributors.slice(0, 2).map(c => `${c.symbol}(${c.reason})`).join("、")}。可一键生成补齐调仓订单草稿以重新对齐。`;
  }

  return {
    accountId,
    date,
    holdingOverlap,
    weightDeviation,
    exposureDeviation,
    returnDeviation,
    drawdownDeviation,
    topContributors: topContributors.slice(0, 3), // return top 3 contributors
    recommendation,
    rationale,
  };
}
