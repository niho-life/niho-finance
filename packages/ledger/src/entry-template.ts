import type { CalendarDate } from "./date";
import { taxCategoryCodeOn } from "./food-tax";
import { TAX_LINE_ACCOUNT_CODES } from "./simple-entry";
import { resolveTaxRule, type TaxRateRule } from "./tax";
import type { AccountingMethod, Side } from "./types";

/** 取引テンプレート (11 §6.3). Amounts are digits; `null` = left blank. */
export interface EntryTemplateLine {
  side: Side;
  accountId: string;
  subAccountId: string | null;
  taxCategoryCode: string;
  partnerId: string | null;
  segmentId: string | null;
  description: string | null;
  amount: string | null;
  /** The entry's tax of a saved amount: recomputing it can differ by a few yen. */
  taxAmount: string | null;
}

export interface EntryTemplateBody {
  description: string;
  /** The method and the date of the entry the amounts came from. */
  accountingMethod: AccountingMethod;
  entryDate: CalendarDate;
  lines: EntryTemplateLine[];
}

export interface EntryTemplateContext {
  fiscalYears: readonly {
    startDate: CalendarDate;
    endDate: CalendarDate;
    accountingMethod: AccountingMethod;
  }[];
  accounts: readonly { id: string; code: string }[];
  taxRules: readonly TaxRateRule[];
}

function methodOn(date: CalendarDate, { fiscalYears }: EntryTemplateContext): AccountingMethod {
  return (
    fiscalYears.find((year) => year.startDate <= date && date <= year.endDate)?.accountingMethod ??
    "tax_inclusive"
  );
}

interface DatedLine {
  side: Side;
  accountId: string;
  taxCategoryCode: string;
  /** Chosen by hand in the form: another date keeps it. */
  taxChosen?: boolean | undefined;
}

/**
 * Lines written for `from`, on another date, with the tax category of that date. Amounts of a
 * tax-exclusive year are net and come with the tax lines, so they stay only while the method and the
 * rates are the same; otherwise the amounts are blank, and a tax-inclusive year takes no tax lines.
 */
function linesOn<T extends DatedLine>(
  written: readonly T[],
  from: { accountingMethod: AccountingMethod; entryDate: CalendarDate },
  date: CalendarDate,
  context: EntryTemplateContext,
): { lines: readonly T[]; amounts: boolean; taxes: boolean } {
  const method = methodOn(date, context);
  const lines = written.map((line) => {
    if (line.taxChosen) return line;
    const taxCategoryCode = taxCategoryCodeOn(line.taxCategoryCode, {
      date,
      origin: from.entryDate,
      accountCode: context.accounts.find((account) => account.id === line.accountId)?.code,
    });
    return taxCategoryCode === line.taxCategoryCode ? line : { ...line, taxCategoryCode };
  });
  const taxes =
    method === from.accountingMethod &&
    written.every(({ taxCategoryCode }, index) => {
      const before = resolveTaxRule(taxCategoryCode, from.entryDate, context.taxRules);
      const after = resolveTaxRule(
        lines[index]?.taxCategoryCode ?? taxCategoryCode,
        date,
        context.taxRules,
      );
      return (
        before?.ratePercent === after?.ratePercent &&
        before?.deductiblePercent === after?.deductiblePercent
      );
    });
  if (taxes || (method === from.accountingMethod && method === "tax_inclusive"))
    return { lines, amounts: true, taxes };
  const taxAccounts = new Set(
    context.accounts
      .filter((account) => TAX_LINE_ACCOUNT_CODES.includes(account.code))
      .map((account) => account.id),
  );
  const rest = lines.filter((line) => !taxAccounts.has(line.accountId));
  const usable =
    method === "tax_inclusive" &&
    rest.some((line) => line.side === "debit") &&
    rest.some((line) => line.side === "credit");
  return { lines: usable ? rest : lines, amounts: false, taxes };
}

/** The template for an entry on `date`. */
export function entryTemplateOn(
  body: EntryTemplateBody,
  context: EntryTemplateContext,
  date: CalendarDate,
): EntryTemplateBody {
  const { lines, amounts, taxes } = linesOn(body.lines, body, date, context);
  return {
    ...body,
    lines: lines.map((line) => ({
      ...line,
      amount: amounts ? line.amount : null,
      taxAmount: taxes ? line.taxAmount : null,
    })),
  };
}

/** The rows of a form opened from a template, moved from the date they were written for to `date`. */
export function moveTemplateRows<T extends DatedLine & { amount: string }>(
  rows: readonly T[],
  from: { accountingMethod: AccountingMethod; entryDate: CalendarDate },
  date: CalendarDate,
  context: EntryTemplateContext,
): T[] {
  const { lines, amounts } = linesOn(rows, from, date, context);
  return lines.map((line) => (amounts ? line : { ...line, amount: "" }));
}

type Choice = { id: string; isActive: boolean };

/** Empties the references that are no longer in use, and names them in `unavailable`. */
export function resolveEntryTemplate(
  body: EntryTemplateBody,
  options: {
    accounts: readonly Choice[];
    partners: readonly Choice[];
    segments: readonly Choice[];
    subAccounts: readonly (Choice & { accountId: string })[];
    taxCategories: readonly { code: string; isActive: boolean }[];
  },
) {
  return {
    ...body,
    lines: body.lines.map((line) => {
      const accountId = options.accounts.some((item) => item.id === line.accountId && item.isActive)
        ? line.accountId
        : "";
      const resolved = {
        ...line,
        accountId,
        subAccountId: options.subAccounts.some(
          (item) => item.id === line.subAccountId && item.accountId === accountId && item.isActive,
        )
          ? line.subAccountId
          : null,
        partnerId: options.partners.some((item) => item.id === line.partnerId && item.isActive)
          ? line.partnerId
          : null,
        segmentId: options.segments.some((item) => item.id === line.segmentId && item.isActive)
          ? line.segmentId
          : null,
        taxCategoryCode: options.taxCategories.some(
          (item) => item.code === line.taxCategoryCode && item.isActive,
        )
          ? line.taxCategoryCode
          : "",
      };
      const unavailable = (
        ["accountId", "subAccountId", "partnerId", "segmentId", "taxCategoryCode"] as const
      ).filter((field) => line[field] && !resolved[field]);
      return { ...resolved, unavailable };
    }),
  };
}
