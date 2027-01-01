import type { DocumentLinkEntry } from "@niho-finance/db";

export function hasRecordedLink(links: readonly DocumentLinkEntry[]) {
  return links.some(
    (link) =>
      (link.kind === "journal_entry" && link.status === "posted") ||
      (link.kind === "wallet_transaction" && link.status === "registered"),
  );
}

export function registrationActions({
  canRegisterEntry,
  canRegisterPayable,
  primaryPayable,
  readFirst,
  recordedPayment,
}: {
  canRegisterEntry: boolean;
  canRegisterPayable: boolean;
  primaryPayable: boolean;
  readFirst: boolean;
  recordedPayment: boolean;
}) {
  const entryInMenu = primaryPayable || readFirst || recordedPayment;
  return {
    entry: canRegisterEntry && !entryInMenu,
    payable: primaryPayable,
    menuEntry: canRegisterEntry && entryInMenu,
    menuPayable: canRegisterPayable && !primaryPayable,
  };
}
