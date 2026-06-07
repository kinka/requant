import type { RuleResult, OrderAmendment } from "./types";
import type { OrderIntent, PortfolioSnapshot } from "../../engine/src/types";

export function resolve(
  results: RuleResult[],
  intended: OrderIntent[],
  current?: PortfolioSnapshot
): {
  approved: OrderIntent[];
  rejected: { order: OrderIntent; rule: string; reason: string }[];
  level: "pass" | "caution" | "block";
  appliedAmendments: OrderAmendment[];
} {
  // 1. Determine level: highest severity triggered wins
  let level: "pass" | "caution" | "block" = "pass";
  if (results.some(r => r.severity === "block" && r.triggered)) {
    level = "block";
  } else if (results.some(r => r.severity === "caution" && r.triggered)) {
    level = "caution";
  }

  const rejected: { order: OrderIntent; rule: string; reason: string }[] = [];

  // 2. Gather amendments and group by symbol
  const amendmentsBySymbol = new Map<string, OrderAmendment[]>();
  for (const r of results) {
    if (r.triggered && r.amendments) {
      for (const a of r.amendments) {
        if (!amendmentsBySymbol.has(a.symbol)) {
          amendmentsBySymbol.set(a.symbol, []);
        }
        amendmentsBySymbol.get(a.symbol)!.push(a);
      }
    }
  }

  // 3. Resolve conflicts on amendments (take most restrictive)
  const combinedAmendments = new Map<string, OrderAmendment>();
  const sortedSymbols = [...amendmentsBySymbol.keys()].sort(); // alphabetical order for determinism
  
  for (const sym of sortedSymbols) {
    const amends = amendmentsBySymbol.get(sym)!;
    let drop = false;
    let minWeight: number | undefined;
    let reason = "";

    for (const a of amends) {
      if (a.drop) {
        drop = true;
      }
      if (a.newTargetWeight !== undefined) {
        if (minWeight === undefined || a.newTargetWeight < minWeight) {
          minWeight = a.newTargetWeight;
        }
      }
      reason = reason ? `${reason}; ${a.reason}` : a.reason;
    }

    combinedAmendments.set(sym, {
      symbol: sym,
      drop,
      newTargetWeight: minWeight,
      reason
    });
  }

  // 4. Handle block rules
  const globalBlockRules = results.filter(r => r.severity === "block" && r.triggered);
  // An account-level, strategy-level or behavior-level block triggers a global buy freeze
  const hasGlobalBlock = globalBlockRules.some(r => 
    r.ruleId.startsWith("account.") || 
    r.ruleId.startsWith("strategy.") || 
    r.ruleId.startsWith("behavior.")
  );

  const approved: OrderIntent[] = [];

  for (const order of intended) {
    const sym = order.symbol;
    const amend = combinedAmendments.get(sym);

    // Check if the order is effectively a buy / adding position
    const curWeight = current?.positions[sym]?.weight ?? 0;
    const tgtWeight = order.targetWeight ?? curWeight;
    const isBuy = order.side === "buy" || tgtWeight > curWeight;

    // A. Global block: rejects all buy orders, let sell orders pass
    if (hasGlobalBlock && isBuy) {
      const blockingRule = globalBlockRules.find(r => 
        r.ruleId.startsWith("account.") || 
        r.ruleId.startsWith("strategy.") || 
        r.ruleId.startsWith("behavior.")
      )!;
      rejected.push({
        order,
        rule: blockingRule.ruleId,
        reason: blockingRule.message
      });
      continue;
    }

    // B. Specific drop amendment
    if (amend?.drop) {
      rejected.push({
        order,
        rule: "amendment.drop",
        reason: amend.reason
      });
      continue;
    }

    // C. Specific rule blocking this specific asset
    const specificBlock = results.find(r => 
      r.severity === "block" && 
      r.triggered && 
      r.amendments?.some(a => a.symbol === sym && a.drop)
    );
    if (specificBlock) {
      rejected.push({
        order,
        rule: specificBlock.ruleId,
        reason: specificBlock.message
      });
      continue;
    }

    // D. Apply amendments to target weight & side
    let updatedOrder = { ...order };
    if (amend && amend.newTargetWeight !== undefined) {
      updatedOrder.targetWeight = amend.newTargetWeight;
      if (current) {
        const curW = current.positions[sym]?.weight ?? 0;
        updatedOrder.side = amend.newTargetWeight > curW ? "buy" : "sell";
      }
    }

    approved.push(updatedOrder);
  }

  return {
    approved,
    rejected,
    level,
    appliedAmendments: [...combinedAmendments.values()]
  };
}
