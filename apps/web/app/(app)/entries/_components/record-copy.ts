import type { EntryKind } from "@niho-finance/ledger";

export function canCopyEntry(kind: EntryKind): kind is "normal" | "adjusting" | "transfer" {
  return kind === "normal" || kind === "adjusting" || kind === "transfer";
}

export function recordCopyHref(id: string): string {
  return `/record?type=voucher&copy=${encodeURIComponent(id)}`;
}
