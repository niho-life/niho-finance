import type { Feature } from "./features/types";
type BookExpenses = NonNullable<Feature["bookExpenses"]>;
import { features } from "./features";
import { SettingsError } from "./errors";

export function requireBookExpenses() {
  const operations = features.find((feature) => feature.bookExpenses)?.bookExpenses;
  if (!operations) throw new SettingsError("帳簿を入にしてください");
  return operations;
}

export const submitExpenseClaimForWait: BookExpenses["submitExpenseClaimForWait"] = (...args) =>
  requireBookExpenses().submitExpenseClaimForWait(...args);
export const postSimpleEntryWithDocument: BookExpenses["postSimpleEntryWithDocument"] = (...args) =>
  requireBookExpenses().postSimpleEntryWithDocument(...args);
