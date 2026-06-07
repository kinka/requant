import type { Suggestion, VirtualAccount, OrderDraft } from "./types";
import type { DataSet } from "../../engine/src/types";

export interface DraftDeps {
  dataset?: DataSet;
  estPrices?: Record<string, number>;
}

export function buildOrderDraft(
  suggestion: Suggestion,
  account: VirtualAccount,
  deps?: DraftDeps
): OrderDraft {
  const passedRiskCheck = suggestion.riskDecision.level !== 'block';
  const blockedReasons: string[] = [];

  if (!passedRiskCheck) {
    blockedReasons.push(`风控等级为 block (决策卡理由: ${suggestion.riskDecision.card.reason})，拒绝生成可执行订单草稿`);
  }

  // Record blocked rule messages
  for (const rej of suggestion.riskDecision.rejected) {
    blockedReasons.push(`订单 ${rej.order.side} ${rej.order.symbol} 被规则 ${rej.rule} 拒绝: ${rej.reason}`);
  }

  const orders: OrderDraft['orders'] = [];

  if (passedRiskCheck) {
    const approvedIntents = suggestion.riskDecision.approved;

    for (const intent of approvedIntents) {
      const symbol = intent.symbol;
      
      // Determine estimated price
      let estPrice = 1.0;
      if (deps?.estPrices && deps.estPrices[symbol] !== undefined) {
        estPrice = deps.estPrices[symbol]!;
      } else if (deps?.dataset) {
        // Find close price on the suggestion date
        const bars = deps.dataset.instruments.get(symbol)?.bars;
        const bar = bars?.find(b => b.date === suggestion.date);
        if (bar) {
          estPrice = bar.adjClose ?? bar.close;
        }
      }

      // Convert target weight to qty if qty is not specified
      let qty = intent.qty ?? 0;
      if (qty <= 0 && intent.targetWeight !== undefined) {
        // Approximate qty based on total equity
        const currentQty = account.state.positions[symbol]?.qty ?? 0;
        const targetValue = account.state.equity * intent.targetWeight;
        const deltaValue = targetValue - currentQty * estPrice;
        qty = estPrice > 0 ? Math.abs(deltaValue) / estPrice : 0;
      }

      // Lot alignment: round to nearest 100 shares for buy orders
      let alignedQty = qty;
      if (intent.side === 'buy') {
        alignedQty = Math.floor(qty / 100) * 100;
        if (alignedQty < 100) alignedQty = 100; // minimum 1 lot
      } else {
        // For sell orders, if we are selling more than our current position, cap at current qty
        const currentQty = account.state.positions[symbol]?.qty ?? 0;
        if (qty >= currentQty - 1e-5) {
          alignedQty = currentQty; // full liquidation
        } else {
          alignedQty = Math.floor(qty / 100) * 100; // partial sell
        }
      }

      if (alignedQty <= 0) continue;

      // Estimate transaction costs
      const gross = alignedQty * estPrice;
      const commission = Math.max(5, gross * 0.0003); // 3 bps, min 5
      const stampDuty = intent.side === 'sell' ? gross * 0.001 : 0; // 10 bps stamp duty on sell
      const slippage = gross * 0.001; // 10 bps slippage
      const estCost = commission + stampDuty + slippage;

      const weightBefore = account.state.positions[symbol]?.weight ?? 0;
      const weightAfter = intent.targetWeight ?? (intent.side === 'buy' 
        ? weightBefore + (gross / account.state.equity)
        : Math.max(0, weightBefore - (gross / account.state.equity)));

      orders.push({
        symbol,
        side: intent.side,
        qty: alignedQty,
        estPrice,
        estCost,
        weightBefore,
        weightAfter,
        reason: intent.reason || suggestion.riskDecision.card.reason || "调仓再平衡",
      });
    }
  }

  return {
    accountId: account.id,
    date: suggestion.date,
    orders: passedRiskCheck ? orders : [],
    passedRiskCheck,
    blockedReasons: blockedReasons.length > 0 ? blockedReasons : undefined,
  };
}
