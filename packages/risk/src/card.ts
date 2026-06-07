import type { DecisionCard, OrderIntent, PortfolioSnapshot } from "../../engine/src/types";
import type { RuleResult, RiskContext } from "./types";

export function buildCard(
  symbol: string,
  intended: OrderIntent[],
  results: RuleResult[],
  resolved: { approved: OrderIntent[]; rejected: { order: OrderIntent; rule: string; reason: string }[] },
  current: PortfolioSnapshot,
  ctx: RiskContext
): DecisionCard {
  const origOrder = intended.find(o => o.symbol === symbol);
  const appOrder = resolved.approved.find(o => o.symbol === symbol);
  const rejOrder = resolved.rejected.find(r => r.order.symbol === symbol);

  let action = "hold";
  if (origOrder) {
    action = origOrder.side;
  }

  const curWeight = current.positions[symbol]?.weight ?? 0;
  const intendedWeight = origOrder?.targetWeight ?? curWeight;
  const resultingWeight = appOrder ? (appOrder.targetWeight ?? curWeight) : (rejOrder ? 0 : curWeight);

  // Filter rules triggered that are either global or mention this symbol
  const relevantResults = results.filter(r => {
    if (!r.triggered) return false;
    
    // Global rules always apply to individual cards as context
    if (
      r.ruleId.startsWith("account.") || 
      r.ruleId.startsWith("strategy.") || 
      r.ruleId.startsWith("behavior.")
    ) {
      // For behavior or account rules, only include if they actually blocked/cautioned buy order of this symbol,
      // or if it is a major warning.
      return true;
    }

    // Specific rules that have amendments for this symbol
    if (r.amendments?.some(a => a.symbol === symbol)) {
      return true;
    }

    return false;
  });

  const violatedRules = relevantResults.map(r => r.message);

  let verdict: "allow" | "caution" | "block" = "allow";
  if (rejOrder || relevantResults.some(r => r.severity === "block")) {
    verdict = "block";
  } else if (relevantResults.some(r => r.severity === "caution")) {
    verdict = "caution";
  }

  let actionStr = "allow";
  if (verdict === "block") {
    actionStr = "block";
  } else if (resultingWeight < intendedWeight - 1e-6) {
    actionStr = "reduce";
  } else {
    actionStr = action;
  }

  // Worst case loss estimation
  const stopLossPct = ctx.config.risk?.instrument?.stopLossPct ?? 0.08;
  const positionValue = resultingWeight * current.equity;
  const worstCaseLoss = positionValue > 0 ? -Number((positionValue * stopLossPct).toFixed(2)) : undefined;

  const originalReason = origOrder?.reason ?? "信号指示";
  const reasonSummary = verdict === "allow"
    ? "风控检查通过"
    : `信号: ${originalReason}; 风控: ${violatedRules.join("; ")}`;

  return {
    date: ctx.date,
    symbol,
    action: actionStr,
    reason: reasonSummary,
    intendedWeight: origOrder ? Number(intendedWeight.toFixed(4)) : undefined,
    resultingWeight: origOrder ? Number(resultingWeight.toFixed(4)) : undefined,
    worstCaseLoss,
    violatedRules,
    verdict
  };
}

export function buildAccountCard(
  results: RuleResult[],
  resolved: { level: "pass" | "caution" | "block" },
  ctx: RiskContext
): DecisionCard {
  const globalResults = results.filter(r => 
    r.triggered && 
    (r.ruleId.startsWith("account.") || r.ruleId.startsWith("strategy.") || r.ruleId.startsWith("behavior."))
  );

  const violatedRules = globalResults.map(r => r.message);
  const verdict = resolved.level === "pass" ? "allow" : resolved.level;

  return {
    date: ctx.date,
    symbol: "__ACCOUNT__",
    action: verdict === "block" ? "block" : (verdict === "caution" ? "caution" : "allow"),
    reason: verdict === "allow" ? "账户全局风控通过" : `账户风控激活: ${violatedRules.join("; ")}`,
    violatedRules,
    verdict: verdict as "allow" | "caution" | "block"
  };
}
