import type { RealFill } from "./types";
import type { AccountStore } from "./store/interface";

export async function confirmSuggestion(
  accountId: string,
  date: string,
  fills: RealFill[],
  store: AccountStore
): Promise<void> {
  const suggestion = await store.getSuggestion(accountId, date);
  if (!suggestion) {
    throw new Error(`Suggestion not found for account ${accountId} on date ${date}`);
  }

  suggestion.status = 'confirmed';
  await store.saveSuggestion(suggestion);

  if (fills.length > 0) {
    await store.saveRealFills(fills);
  }
}

export async function skipSuggestion(
  accountId: string,
  date: string,
  store: AccountStore
): Promise<void> {
  const suggestion = await store.getSuggestion(accountId, date);
  if (!suggestion) {
    throw new Error(`Suggestion not found for account ${accountId} on date ${date}`);
  }

  suggestion.status = 'skipped';
  await store.saveSuggestion(suggestion);
}
