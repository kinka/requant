import type { Bar, CostModel, OrderIntent, TradeRecord } from "./types";

const LOT_SIZE = 100;

function round(value: number, digits = 8): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function roundLot(qty: number): number {
  if (!Number.isFinite(qty) || qty <= 0) {
    return 0;
  }
  // DECISION: enable A-share-style 100-share lots for deterministic MVP fills.
  return Math.floor(qty / LOT_SIZE) * LOT_SIZE;
}

export function fill(order: OrderIntent, execBar: Bar, cost: CostModel): TradeRecord {
  if (order.qty === undefined) {
    throw new Error("broker.fill requires an absolute qty order");
  }
  const qty = roundLot(order.qty);
  const slippageRate = cost.slippageBps / 10_000;
  const price =
    order.side === "buy" ? execBar.open * (1 + slippageRate) : execBar.open * (1 - slippageRate);
  const roundedPrice = round(price, 6);
  const gross = round(roundedPrice * qty);
  const commission = qty === 0 ? 0 : round(Math.max(cost.minCommission, gross * cost.commissionRate));
  const stampDuty = order.side === "sell" ? round(gross * (cost.stampDutyRate ?? 0)) : 0;
  const totalCost = round(commission + stampDuty);
  const cashDelta = order.side === "buy" ? round(-(gross + totalCost)) : round(gross - totalCost);
  const slippage = round(Math.abs(roundedPrice - execBar.open) * qty);

  return {
    date: execBar.date,
    symbol: order.symbol,
    side: order.side,
    qty,
    price: roundedPrice,
    gross,
    commission,
    stampDuty,
    slippage,
    totalCost,
    cashDelta,
    reason: order.reason,
    intended: order,
  };
}
