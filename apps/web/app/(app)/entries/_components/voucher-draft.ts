import type { JournalEntryDetail } from "@niho-finance/db";
import { formatYen, type CalendarDate, type EntryKind } from "@niho-finance/ledger";
import type { VoucherDraft } from "./voucher-form";

export function voucherDraft(detail: JournalEntryDetail, kind: EntryKind, entryDate: CalendarDate) {
  const includeIds = detail.lines.flatMap((line) =>
    [line.accountId, line.taxCategoryCode, line.subAccountId, line.segmentId, line.partnerId]
      .filter((value): value is string => value !== null)
      .concat(line.memoTags.map((tag) => tag.id)),
  );
  const memoTagIds = (detail.lines[0]?.memoTags ?? [])
    .map((tag) => tag.id)
    .filter((id) => detail.lines.every((line) => line.memoTags.some((tag) => tag.id === id)));
  const initial: VoucherDraft = {
    kind,
    entryDate,
    description: detail.description,
    partnerId: "",
    memoTagIds,
    lines: detail.lines.map((line) => ({
      key: `line-${line.lineNo}`,
      side: line.side,
      accountId: line.accountId,
      subAccountId: line.subAccountId ?? "",
      amount: formatYen(line.amount),
      taxCategoryCode: line.taxCategoryCode,
      segmentId: line.segmentId ?? "",
      partnerId: line.partnerId ?? "",
      description: line.description ?? "",
      memoTagIds: line.memoTags.map((tag) => tag.id).filter((id) => !memoTagIds.includes(id)),
      edited: { taxCategoryCode: false, segmentId: false },
    })),
  };
  const original = {
    accountingMethod: detail.fiscalYear.accountingMethod,
    rows: detail.lines.map((line) => ({
      side: line.side,
      accountId: line.accountId,
      subAccountId: line.subAccountId ?? "",
      amount: line.amount.toString(),
      taxCategoryCode: line.taxCategoryCode,
      taxAmount: line.taxAmount.toString(),
    })),
  };
  return { initial, original, includeIds };
}
