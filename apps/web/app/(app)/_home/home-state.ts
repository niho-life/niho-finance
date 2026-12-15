export type HomeState = "empty" | "setup" | "normal";

/** The home shows report cards only after a posted entry exists, and prioritizes setup until both
 * an active wallet and a posted entry exist. Active cash and owner wallets count as accounts. */
export function classifyHomeState(input: {
  hasActiveWallets: boolean;
  hasPostedEntries: boolean;
}): HomeState {
  if (!input.hasPostedEntries) return "empty";
  if (!input.hasActiveWallets) return "setup";
  return "normal";
}
