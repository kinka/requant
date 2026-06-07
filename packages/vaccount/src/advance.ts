import type { VirtualAccount, Suggestion, NewsBasisRef } from "./types";
import type { AccountStore } from "./store/interface";
import type { DataSet, StrategyFn, RiskHook } from "../../engine/src/types";
import { step as engineStep } from "../../engine/src/engine";

export interface AdvanceDeps {
  store: AccountStore;
  dataset: DataSet;
  strategy: StrategyFn;
  risk: RiskHook;
  newsProvider?: (symbol: string, date: string) => { direction: string; realizationRisk: string; tier: string } | undefined;
}

export async function advanceOneDay(
  accountId: string,
  date: string,
  deps: AdvanceDeps
): Promise<Suggestion> {
  const account = await deps.store.getAccount(accountId);
  if (!account) {
    throw new Error(`Account not found: ${accountId}`);
  }

  if (account.status !== 'active') {
    throw new Error(`Cannot advance account that is not active: current status is ${account.status}`);
  }

  const calendar = deps.dataset.tradingDays;
  const currentIdx = calendar.indexOf(account.lastAdvancedDate);
  const targetIdx = calendar.indexOf(date);

  if (targetIdx < 0) {
    throw new Error(`Date ${date} is not a valid trading day in the calendar`);
  }

  // Ensure consecutive daily progression (no skipping, no going backwards)
  if (currentIdx >= 0 && targetIdx !== currentIdx + 1) {
    throw new Error(`Invalid date sequence: cannot advance from ${account.lastAdvancedDate} to ${date}. Next expected day is ${calendar[currentIdx + 1]}`);
  }

  // 1. Run single day engine step
  const stepInput = {
    date,
    index: targetIdx,
    dataset: deps.dataset,
    state: account.state,
    strategy: deps.strategy,
    risk: deps.risk,
    config: {
      initialCash: account.initialCash,
      cost: {
        commissionRate: 0.0003,
        minCommission: 5,
        slippageBps: 10,
        stampDutyRate: 0.001,
      },
    },
  };

  // Find current peak equity for drawdown tracking
  const currentPeak = account.equityCurve.reduce((max, pt) => Math.max(max, pt.equity), account.initialCash);

  // Call engine.step()
  const result = engineStep(stepInput, undefined, currentPeak);

  // 2. Fetch optional newsBasis from expectation gap provider
  const newsBasis: NewsBasisRef[] = [];
  if (deps.newsProvider) {
    for (const order of result.intendedOrders) {
      const gap = deps.newsProvider(order.symbol, date);
      if (gap) {
        newsBasis.push({
          symbol: order.symbol,
          summary: `披露了近期业绩，评定方向为: ${gap.direction}，兑现风险分级为: ${gap.realizationRisk}`,
          expectationGap: gap,
        });
      }
    }
  }

  // 3. Update shadow/virtual account state
  // Virtual account always advances automatically following the strategy's ground truth nextState
  account.state = result.nextState;
  account.lastAdvancedDate = date; // Signal day
  account.equityCurve.push({
    date: result.nextState.date,
    equity: result.nextState.equity,
    drawdown: result.equityPoint.drawdown,
  });

  await deps.store.updateAccount(account);

  // 4. Create and save pending Suggestion
  const suggestion: Suggestion = {
    accountId,
    date,
    intendedOrders: result.intendedOrders,
    riskDecision: result.riskDecision,
    decisionCards: result.decisionCards,
    newsBasis: newsBasis.length > 0 ? newsBasis : undefined,
    status: 'pending',
  };

  await deps.store.saveSuggestion(suggestion);
  return suggestion;
}

/**
 * Sequential helper to advance the account across multiple days up to a target date.
 */
export async function advanceTo(
  accountId: string,
  targetDate: string,
  deps: AdvanceDeps
): Promise<Suggestion[]> {
  const account = await deps.store.getAccount(accountId);
  if (!account) {
    throw new Error(`Account not found: ${accountId}`);
  }

  const calendar = deps.dataset.tradingDays;
  const startIdx = calendar.indexOf(account.lastAdvancedDate);
  const endIdx = calendar.indexOf(targetDate);

  if (endIdx < 0) {
    throw new Error(`Target date ${targetDate} is not a valid trading day in the calendar`);
  }

  if (endIdx <= startIdx) {
    return []; // Already advanced up to or beyond targetDate
  }

  const suggestions: Suggestion[] = [];
  for (let idx = startIdx + 1; idx <= endIdx; idx++) {
    const day = calendar[idx]!;
    // Note: step() requires target index to be today's index in the full backtesting calendar,
    // so we must pass the index of the signal day 'day' in dataset.tradingDays.
    // However, engine.step() executes the orders on nextOpen (index + 1).
    // If index + 1 is beyond the calendar, step() throws an error.
    // Therefore, signal day 'day' cannot be the very last day of the calendar.
    if (idx === calendar.length - 1) {
      break; // Cannot generate signals on the last day of the calendar because there's no nextOpen to execute fills
    }
    const sug = await advanceOneDay(accountId, day, deps);
    suggestions.push(sug);
  }

  return suggestions;
}
