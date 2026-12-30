import type { UsableEntryTemplate, JournalEntryDetail } from "@niho-finance/db";
import {
  formatYen,
  type CalendarDate,
  type EntryKind,
  type JournalLineInput,
} from "@niho-finance/ledger";
import type { VoucherDraft } from "./voucher-form";

export function voucherDraft(
  detail: JournalEntryDetail,
  kind: EntryKind,
  entryDate: CalendarDate,
  copiedLines?: readonly JournalLineInput[],
) {
  const lines =
    copiedLines ??
    detail.lines.map((line) => ({
      ...line,
      memoTagIds: line.memoTags.map((tag) => tag.id),
    }));
  const includeIds = lines.flatMap((line) =>
    [line.accountId, line.taxCategoryCode, line.subAccountId, line.segmentId, line.partnerId]
      .filter((value): value is string => typeof value === "string")
      .concat(line.memoTagIds ?? []),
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
    lines: lines.map((line, index) => ({
      key: `line-${index + 1}`,
      side: line.side,
      accountId: line.accountId,
      subAccountId: line.subAccountId ?? "",
      amount: formatYen(line.amount),
      taxCategoryCode: line.taxCategoryCode,
      segmentId: line.segmentId ?? "",
      partnerId: line.partnerId ?? "",
      description: line.description ?? "",
      memoTagIds: (line.memoTagIds ?? []).filter((id) => !memoTagIds.includes(id)),
      edited: { taxCategoryCode: false, segmentId: false },
    })),
  };
  const original = {
    accountingMethod: detail.fiscalYear.accountingMethod,
    rows: lines.map((line) => ({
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

export function templateVoucherDraft(
  body: UsableEntryTemplate["body"],
  today: CalendarDate,
): VoucherDraft {
  return {
    kind: "normal",
    entryDate: today,
    description: body.description,
    partnerId: "",
    memoTagIds: [],
    lines: body.lines.map((line, index) => ({
      ...line,
      key: `line-${index + 1}`,
      amount: line.amount === null ? "" : formatYen(BigInt(line.amount)),
      subAccountId: line.subAccountId ?? "",
      segmentId: line.segmentId ?? "",
      partnerId: line.partnerId ?? "",
      description: line.description ?? "",
      edited: { taxCategoryCode: true, segmentId: true },
    })),
  };
}
