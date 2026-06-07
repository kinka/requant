import type { VirtualAccount, Suggestion, OrderDraft, RealFill, Deviation } from "./types";
import type { AccountStore } from "./store/interface";
import type { DataSet, StrategyFn, RiskHook } from "../../engine/src/types";
import { createVirtualAccount, setAccountStatus } from "./account";
import { advanceTo } from "./advance";
import { buildOrderDraft } from "./draft";
import { confirmSuggestion, skipSuggestion } from "./execution";
import { computeDeviation } from "./deviation";
import { compile as compileDSL } from "../../dsl/src/compile";

export class VAccountEngine {
  private store: AccountStore;
  private dataset: DataSet;
  private newsProvider?: (symbol: string, date: string) => any;
  private strategyRegistry = new Map<string, { strategy: StrategyFn; risk: RiskHook }>();

  constructor(deps: {
    store: AccountStore;
    dataset: DataSet;
    newsProvider?: (symbol: string, date: string) => any;
  }) {
    this.store = deps.store;
    this.dataset = deps.dataset;
    this.newsProvider = deps.newsProvider;
  }

  /**
   * Registers a Strategy DSL by mapping its ID to compiled executable functions.
   */
  registerStrategy(strategyId: string, dsl: any) {
    const compiled = compileDSL(dsl);
    this.strategyRegistry.set(strategyId, {
      strategy: compiled.strategy,
      risk: compiled.risk,
    });
  }

  /**
   * Direct registration of pre-compiled Strategy and Risk Hook functions.
   */
  registerCompiledStrategy(strategyId: string, strategy: StrategyFn, risk: RiskHook) {
    this.strategyRegistry.set(strategyId, { strategy, risk });
  }

  /**
   * Create a new strategy virtual account.
   */
  async create(opts: {
    id: string;
    name: string;
    strategyId: string;
    strategySource: 'self_built' | 'advisory';
    initialCash: number;
    createdAt: string;
  }): Promise<VirtualAccount> {
    return createVirtualAccount(
      opts,
      this.store,
      this.dataset.tradingDays
    );
  }

  /**
   * Update the status of a virtual account (pause, resume, stop).
   */
  async setStatus(id: string, status: 'active' | 'paused' | 'stopped'): Promise<VirtualAccount> {
    return setAccountStatus(id, status, this.store);
  }

  /**
   * Chronologically advances the virtual account up to targetDate.
   */
  async advanceTo(accountId: string, targetDate: string): Promise<Suggestion[]> {
    const account = await this.store.getAccount(accountId);
    if (!account) {
      throw new Error(`Account not found: ${accountId}`);
    }

    const compiled = this.strategyRegistry.get(account.strategyId);
    if (!compiled) {
      throw new Error(`Strategy ${account.strategyId} has not been registered in this VAccountEngine`);
    }

    return advanceTo(accountId, targetDate, {
      store: this.store,
      dataset: this.dataset,
      strategy: compiled.strategy,
      risk: compiled.risk,
      newsProvider: this.newsProvider,
    });
  }

  /**
   * Generates a lot-aligned OrderDraft for a given suggestion date.
   */
  async getDraft(accountId: string, date: string, estPrices?: Record<string, number>): Promise<OrderDraft> {
    const account = await this.store.getAccount(accountId);
    if (!account) {
      throw new Error(`Account not found: ${accountId}`);
    }

    const suggestion = await this.store.getSuggestion(accountId, date);
    if (!suggestion) {
      throw new Error(`Suggestion not found for account ${accountId} on date ${date}`);
    }

    return buildOrderDraft(suggestion, account, {
      dataset: this.dataset,
      estPrices,
    });
  }

  /**
   * Confirm the execution of a suggestion, recording physical fills in the real account state.
   */
  async confirm(accountId: string, date: string, fills: RealFill[]): Promise<void> {
    await confirmSuggestion(accountId, date, fills, this.store);
  }

  /**
   * Skip a suggestion, recording user non-alignment but keeping virtual ground-truth.
   */
  async skip(accountId: string, date: string): Promise<void> {
    await skipSuggestion(accountId, date, this.store);
  }

  /**
   * Computes the multi-dimensional holdings, return and exposure deviations on a given date.
   */
  async deviation(accountId: string, date: string): Promise<Deviation> {
    return computeDeviation(accountId, date, this.store, this.dataset);
  }

  /**
   * Retrieves a comprehensive summary of the virtual account state, valuation metrics and latest deviation.
   */
  async summary(accountId: string): Promise<{
    account: VirtualAccount;
    realState: any;
    latestDeviation: Deviation | null;
  }> {
    const account = await this.store.getAccount(accountId);
    if (!account) {
      throw new Error(`Account not found: ${accountId}`);
    }

    const realState = await this.store.getRealState(accountId);
    let latestDeviation: Deviation | null = null;
    if (account.lastAdvancedDate) {
      latestDeviation = await this.deviation(accountId, account.lastAdvancedDate);
    }

    return {
      account,
      realState,
      latestDeviation,
    };
  }
}
