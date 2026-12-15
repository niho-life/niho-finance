export interface CounterpartWalletOption {
  id: string;
  isActive: boolean;
}

/** A settled entry defaults to an active wallet; an explicit initial value still takes precedence. */
export function defaultSimpleEntryCounterpart(
  wallets: readonly CounterpartWalletOption[],
  initial?: string,
): string {
  if (initial !== undefined) return initial;
  const firstWallet = wallets.find((wallet) => wallet.isActive);
  return firstWallet ? `wallet:${firstWallet.id}` : "";
}
