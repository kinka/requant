import type { PortfolioSnapshot } from "../../../engine/src/types";
import type { VirtualAccount, Suggestion, RealFill } from "../types";
import type { AccountStore } from "./interface";

export class MemoryAccountStore implements AccountStore {
  private accounts = new Map<string, VirtualAccount>();
  private suggestions = new Map<string, Suggestion>(); // key is accountId:date
  private fills = new Map<string, RealFill[]>();       // key is accountId

  async createAccount(a: VirtualAccount): Promise<void> {
    if (this.accounts.has(a.id)) {
      throw new Error(`Account already exists: ${a.id}`);
    }
    this.accounts.set(a.id, { ...a });
  }

  async getAccount(id: string): Promise<VirtualAccount | null> {
    const acc = this.accounts.get(id);
    if (!acc) return null;
    return { ...acc };
  }

  async updateAccount(a: VirtualAccount): Promise<void> {
    if (!this.accounts.has(a.id)) {
      throw new Error(`Account not found: ${a.id}`);
    }
    this.accounts.set(a.id, { ...a });
  }

  async listAccounts(): Promise<VirtualAccount[]> {
    return Array.from(this.accounts.values()).map(acc => ({ ...acc }));
  }

  async saveSuggestion(s: Suggestion): Promise<void> {
    const key = `${s.accountId}:${s.date}`;
    this.suggestions.set(key, { ...s });
  }

  async getSuggestion(accountId: string, date: string): Promise<Suggestion | null> {
    const key = `${accountId}:${date}`;
    const sug = this.suggestions.get(key);
    if (!sug) return null;
    return { ...sug };
  }

  async saveRealFills(fills: RealFill[]): Promise<void> {
    if (fills.length === 0) return;
    const accountId = fills[0].accountId;
    const current = this.fills.get(accountId) || [];
    current.push(...fills.map(f => ({ ...f })));
    this.fills.set(accountId, current);
  }

  async getRealFills(accountId: string): Promise<RealFill[]> {
    return (this.fills.get(accountId) || []).map(f => ({ ...f }));
  }

  async getRealState(accountId: string, date?: string): Promise<PortfolioSnapshot | null> {
    const acc = await this.getAccount(accountId);
    if (!acc) return null;

    const allFills = await this.getRealFills(accountId);
    const filteredFills = date 
      ? allFills.filter(f => f.date <= date)
      : allFills;

    // Stable sort by date to replay in correct order
    filteredFills.sort((a, b) => a.date.localeCompare(b.date));

    // Start with all-cash state
    let cash = acc.initialCash;
    const positions: Record<string, { symbol: string; qty: number; avgCost: number; marketValue: number; weight: number }> = {};

    for (const fill of filteredFills) {
      const { symbol, side, qty, price } = fill;
      if (side === 'buy') {
        const cost = qty * price;
        cash -= cost;
        if (positions[symbol]) {
          const pos = positions[symbol]!;
          const nextQty = pos.qty + qty;
          const nextAvgCost = (pos.avgCost * pos.qty + price * qty) / nextQty;
          positions[symbol] = {
            symbol,
            qty: nextQty,
            avgCost: nextAvgCost,
            marketValue: nextQty * price, // default to latest fill price for valuation
            weight: 0,
          };
        } else {
          positions[symbol] = {
            symbol,
            qty,
            avgCost: price,
            marketValue: qty * price,
            weight: 0,
          };
        }
      } else {
        const revenue = qty * price;
        cash += revenue;
        if (positions[symbol]) {
          const pos = positions[symbol]!;
          const nextQty = pos.qty - qty;
          if (nextQty <= 1e-8) {
            delete positions[symbol];
          } else {
            positions[symbol] = {
              symbol,
              qty: nextQty,
              avgCost: pos.avgCost,
              marketValue: nextQty * price,
              weight: 0,
            };
          }
        }
      }
    }

    // Recompute total equity and weights
    let totalPositionValue = 0;
    for (const pos of Object.values(positions)) {
      totalPositionValue += pos.marketValue;
    }
    const equity = cash + totalPositionValue;

    for (const symbol of Object.keys(positions)) {
      const pos = positions[symbol]!;
      pos.weight = equity > 0 ? pos.marketValue / equity : 0;
    }

    return {
      date: date || acc.lastAdvancedDate || acc.createdAt,
      cash,
      equity,
      positions: positions as any,
    };
  }
}
