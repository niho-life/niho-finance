import type { JournalEntryDetail } from "@niho-finance/db";
import {
  entryTemplateOn,
  formatYen,
  resolveEntryTemplate,
  type CalendarDate,
  type EntryKind,
  type EntryTemplateBody,
  type EntryTemplateContext,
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

type TemplateOptions = Parameters<typeof resolveEntryTemplate>[1] & EntryTemplateContext;

export function templateVoucherDraft(
  body: EntryTemplateBody,
  options: TemplateOptions,
  date: CalendarDate,
): VoucherDraft {
  const { description, lines } = resolveEntryTemplate(
    entryTemplateOn(body, options, date),
    options,
  );
  return {
    kind: "normal",
    entryDate: date,
    description,
    partnerId: "",
    memoTagIds: [],
    lines: lines.map(({ taxAmount: _taxAmount, ...line }, index) => ({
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

/** The taxes saved with the amounts, for the rows still as the template has them. */
export function templateTaxes(
  body: EntryTemplateBody,
  date: CalendarDate,
  options: EntryTemplateContext,
) {
  return {
    accountingMethod: body.accountingMethod,
    rows: entryTemplateOn(body, options, date).lines.flatMap((line) =>
      line.amount === null || line.taxAmount === null
        ? []
        : [
            {
              side: line.side,
              accountId: line.accountId,
              subAccountId: line.subAccountId ?? "",
              amount: line.amount,
              taxCategoryCode: line.taxCategoryCode,
              taxAmount: line.taxAmount,
            },
          ],
    ),
  };
}
