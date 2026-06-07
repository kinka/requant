import type { PortfolioSnapshot } from "../../../engine/src/types";
import type { VirtualAccount, Suggestion, RealFill } from "../types";

export interface AccountStore {
  createAccount(a: VirtualAccount): Promise<void>;
  getAccount(id: string): Promise<VirtualAccount | null>;
  updateAccount(a: VirtualAccount): Promise<void>;
  listAccounts(): Promise<VirtualAccount[]>;
  saveSuggestion(s: Suggestion): Promise<void>;
  getSuggestion(accountId: string, date: string): Promise<Suggestion | null>;
  saveRealFills(fills: RealFill[]): Promise<void>;
  getRealFills(accountId: string): Promise<RealFill[]>;
  getRealState(accountId: string, date?: string): Promise<PortfolioSnapshot | null>;
}
