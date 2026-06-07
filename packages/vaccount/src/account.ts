import type { VirtualAccount } from "./types";
import type { AccountStore } from "./store/interface";
import type { PortfolioSnapshot } from "../../engine/src/types";

export interface CreateAccountInput {
  id: string;
  name: string;
  strategyId: string;
  strategySource: 'self_built' | 'advisory'; // advisory should be rejected
  initialCash: number;
  createdAt: string; // asOf date
}

export async function createVirtualAccount(
  input: CreateAccountInput,
  store: AccountStore,
  calendar?: string[]
): Promise<VirtualAccount> {
  if (input.strategySource !== 'self_built') {
    throw new Error("合规红线：禁止使用外部投顾/外部建议策略来源创建虚拟账户 (only 'self_built' strategySource is allowed)");
  }

  // Find last advanced date (day before createdAt/asOf in A-share trading days)
  let lastAdvancedDate = "";
  if (calendar && calendar.includes(input.createdAt)) {
    const idx = calendar.indexOf(input.createdAt);
    if (idx > 0) {
      lastAdvancedDate = calendar[idx - 1]!;
    } else {
      // Deduce by subtracting 1 day
      const d = new Date(input.createdAt);
      d.setDate(d.getDate() - 1);
      lastAdvancedDate = d.toISOString().split("T")[0]!;
    }
  } else {
    const d = new Date(input.createdAt);
    d.setDate(d.getDate() - 1);
    lastAdvancedDate = d.toISOString().split("T")[0]!;
  }

  const initialPortfolio: PortfolioSnapshot = {
    date: lastAdvancedDate,
    cash: input.initialCash,
    equity: input.initialCash,
    positions: {},
  };

  const account: VirtualAccount = {
    id: input.id,
    name: input.name,
    strategyId: input.strategyId,
    strategySource: 'self_built',
    createdAt: input.createdAt,
    initialCash: input.initialCash,
    state: initialPortfolio,
    equityCurve: [{ date: lastAdvancedDate, equity: input.initialCash, drawdown: 0 }],
    lastAdvancedDate,
    status: 'active',
    executionChannel: 'broker_confirm',
  };

  await store.createAccount(account);
  return account;
}

export async function setAccountStatus(
  id: string,
  status: 'active' | 'paused' | 'stopped',
  store: AccountStore
): Promise<VirtualAccount> {
  const account = await store.getAccount(id);
  if (!account) {
    throw new Error(`Account not found: ${id}`);
  }

  if (account.status === 'stopped') {
    throw new Error(`Cannot change status of a stopped account: ${id}`);
  }

  account.status = status;
  await store.updateAccount(account);
  return account;
}
