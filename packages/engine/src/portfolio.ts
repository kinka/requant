import type { PortfolioSnapshot, Position, TradeRecord } from "./types";

function round(value: number, digits = 8): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function rebuild(date: string, cash: number, positions: Record<string, Position>): PortfolioSnapshot {
  const sortedPositions = Object.fromEntries(
    Object.entries(positions)
      .filter(([, position]) => position.qty > 0)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([symbol, position]) => [
        symbol,
        {
          ...position,
          qty: round(position.qty),
          avgCost: round(position.avgCost),
          marketValue: round(position.marketValue),
          weight: 0,
        },
      ]),
  );
  const roundedCash = round(cash);
  const equity = round(
    roundedCash + Object.values(sortedPositions).reduce((sum, position) => sum + position.marketValue, 0),
  );
  for (const position of Object.values(sortedPositions)) {
    position.weight = equity === 0 ? 0 : position.marketValue / equity;
  }
  return {
    date,
    cash: roundedCash,
    equity,
    positions: sortedPositions,
  };
}

export function createPortfolio(date: string, cash: number): PortfolioSnapshot {
  return rebuild(date, cash, {});
}

export function applyFill(state: PortfolioSnapshot, fill: TradeRecord): PortfolioSnapshot {
  const positions: Record<string, Position> = Object.fromEntries(
    Object.entries(state.positions).map(([symbol, position]) => [symbol, { ...position }]),
  );
  const current = positions[fill.symbol];

  if (fill.side === "buy") {
    const currentQty = current?.qty ?? 0;
    const nextQty = currentQty + fill.qty;
    const avgCost =
      nextQty === 0 ? 0 : ((current?.avgCost ?? 0) * currentQty + fill.price * fill.qty) / nextQty;
    positions[fill.symbol] = {
      symbol: fill.symbol,
      qty: nextQty,
      avgCost,
      marketValue: nextQty * fill.price,
      weight: 0,
    };
  } else if (current) {
    const nextQty = Math.max(0, current.qty - fill.qty);
    if (nextQty === 0) {
      delete positions[fill.symbol];
    } else {
      positions[fill.symbol] = {
        ...current,
        qty: nextQty,
        marketValue: nextQty * fill.price,
        weight: 0,
      };
    }
  }

  return rebuild(fill.date, state.cash + fill.cashDelta, positions);
}

export function markToMarket(
  state: PortfolioSnapshot,
  date: string,
  prices: Record<string, number>,
): PortfolioSnapshot {
  const positions: Record<string, Position> = {};
  for (const [symbol, position] of Object.entries(state.positions)) {
    const price = prices[symbol];
    positions[symbol] = {
      ...position,
      marketValue: Number.isFinite(price) ? position.qty * price : position.marketValue,
      weight: 0,
    };
  }
  return rebuild(date, state.cash, positions);
}
