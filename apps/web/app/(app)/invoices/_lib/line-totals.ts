import type { InvoiceFormOptions } from "@niho-finance/db";
import { parseQuantity, parseUnitPrice } from "@niho-finance/ledger";
export { draftLineTotals, type DraftLineTotals, type LineValues } from "@/components/line-totals";

export function defaultRevenueAccountId(options: InvoiceFormOptions, partnerId: string): string {
  const preferred = options.partners.find((partner) => partner.id === partnerId)?.defaultAccountId;
  const account = preferred
    ? options.revenueAccounts.find((item) => item.id === preferred)
    : undefined;
  return account?.isActive ? account.id : (options.defaults.revenueAccountId ?? "");
}

/** 18 §8: the account's segment, else the partner's, else 受託 or 共通 (active ones only). */
export function defaultSegmentId(
  options: InvoiceFormOptions,
  accountId: string,
  partnerId: string,
): string {
  const active = new Set(
    options.segments.filter((segment) => segment.isActive).map((segment) => segment.id),
  );
  for (const segmentId of [
    options.revenueAccounts.find((account) => account.id === accountId)?.defaultSegmentId,
    options.partners.find((partner) => partner.id === partnerId)?.defaultSegmentId,
  ]) {
    if (segmentId && active.has(segmentId)) return segmentId;
  }
  return options.defaults.segmentId ?? "";
}

export function lineAmountErrors(quantity: string, price: string) {
  return {
    quantity:
      parseQuantity(quantity) !== null
        ? undefined
        : quantity.trim()
          ? "数量を確認してください（0 より大きく、小数 2 桁まで）"
          : "数量を入力してください",
    unitPrice:
      parseUnitPrice(price) !== null
        ? undefined
        : price.trim()
          ? "単価は小数 2 桁までで入力してください"
          : "単価を入力してください",
  };
}
