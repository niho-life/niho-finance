import { z } from "zod";
import {
  ACCOUNT_GROUPS,
  ACCOUNT_KINDS,
  ACCOUNTING_METHODS,
  CHART_TEMPLATE,
  CONSUMPTION_TAX_METHODS,
  ENTRY_KINDS,
  LedgerValidationError,
  isAccountGroupOf,
  SIDES,
  TAX_CATEGORIES,
  TAX_CATEGORY_CODES,
  validateEntry,
  type LedgerError,
} from "@niho-finance/ledger";
import {
  buildGeneralLedger,
  buildMonthlyTrend,
  buildTrialBalance,
  resolveReportPeriod,
  type ReportAccount,
  type ReportPeriod,
  type ReportSource,
  type StatementRow,
} from "@niho-finance/reports";
import { InputError, date, defineOperation, text, yen, type Part } from "../operation";

const account = z.strictObject({
  code: text,
  name: text,
  kind: z.enum(ACCOUNT_KINDS),
  group: z.enum(ACCOUNT_GROUPS).describe("決算書の表示区分"),
  isCashLike: z.boolean().default(false).describe("現金・預金"),
});
const named = z.strictObject({ code: text, name: text });

const book = z
  .strictObject({
    fiscalYears: z
      .array(
        z.strictObject({
          no: z.int().min(1).describe("第何期か"),
          startDate: date,
          endDate: date,
          consumptionTax: z.enum(CONSUMPTION_TAX_METHODS).default("exempt"),
          accountingMethod: z.enum(ACCOUNTING_METHODS).default("tax_inclusive"),
        }),
      )
      .min(1),
    accounts: z.array(account).optional().describe("勘定科目。省くと標準の科目"),
    segments: z.array(named).default([]).describe("部門。省くと部門なしで集計する"),
    entries: z.array(
      z.strictObject({
        no: z.int().min(1),
        date,
        description: text,
        kind: z.enum(ENTRY_KINDS).default("normal"),
        reversalOf: z
          .strictObject({ fiscalYear: z.int().min(1), no: z.int().min(1) })
          .optional()
          .describe("反対仕訳の取消元"),
        lines: z.array(
          z.strictObject({
            side: z.enum(SIDES),
            account: text.describe("勘定科目コード"),
            amount: yen,
            taxCategoryCode: z.enum(TAX_CATEGORY_CODES).default("na"),
            taxAmount: yen.default(0n),
            segment: text.optional(),
            description: text.optional(),
          }),
        ),
      }),
    ),
  })
  .describe("帳簿");

const entryFields: Partial<Record<LedgerError["code"], string>> = {
  INVALID_REVERSAL_LINK: "reversalOf",
  DESCRIPTION_REQUIRED: "description",
  TOO_FEW_LINES: "lines",
  NON_POSITIVE_AMOUNT: "amount",
  INVALID_TAX_AMOUNT: "taxAmount",
  TAX_AMOUNT_NOT_ALLOWED: "taxAmount",
  UNKNOWN_ACCOUNT: "account",
  ACCOUNT_INACTIVE: "account",
  SEGMENT_REQUIRED: "segment",
};
const standardAccounts = CHART_TEMPLATE.map(({ code, name, kind, group, isCashLike }) => ({
  code,
  name,
  kind,
  group,
  isCashLike,
}));

/** The ids inside a book are the codes the caller uses. Every entry has to pass the ledger's rules. */
function toSource(input: z.output<typeof book>): ReportSource {
  const accounts = new Map<string, ReportAccount>();
  for (const [index, row] of (input.accounts ?? standardAccounts).entries()) {
    if (accounts.has(row.code))
      throw new InputError("科目コードが重複しています", `book.accounts.${index}.code`);
    if (!isAccountGroupOf(row.kind, row.group))
      throw new InputError(
        "科目の種類に合う表示区分を選んでください",
        `book.accounts.${index}.group`,
      );
    accounts.set(row.code, {
      ...row,
      id: row.code,
      isActive: true,
      sortOrder: accounts.size,
      standardChart: !input.accounts,
    });
  }
  const segments = new Set<string>();
  input.segments.forEach(({ code }, index) => {
    if (segments.has(code))
      throw new InputError("部門コードが重複しています", `book.segments.${index}.code`);
    segments.add(code);
  });
  const years = new Set<number>();
  input.fiscalYears.forEach((year, index) => {
    const field = `book.fiscalYears.${index}`;
    if (years.has(year.no)) throw new InputError("期の番号が重複しています", field + ".no");
    years.add(year.no);
    if (year.endDate < year.startDate)
      throw new InputError("終了日は開始日以降にしてください", field + ".endDate");
    if (
      input.fiscalYears
        .slice(0, index)
        .some((other) => other.startDate <= year.endDate && year.startDate <= other.endDate)
    )
      throw new InputError("会計期間が重なっています", field + ".startDate");
  });
  const errors: LedgerError[] = [];
  const fiscalYears = [...input.fiscalYears]
    .sort((a, b) => a.no - b.no)
    .map((year) => ({
      ...year,
      id: String(year.no),
      lockedThrough: null,
      status: "open" as const,
    }));
  const ids = new Map<string, string>();
  const entryYears = input.entries.map((entry, index) => {
    const year = fiscalYears.find(
      (row) => row.startDate <= entry.date && entry.date <= row.endDate,
    );
    if (year) {
      const key = `${year.no}:${entry.no}`;
      if (ids.has(key))
        throw new InputError("同じ期の仕訳番号が重複しています", `book.entries.${index}.no`);
      ids.set(key, String(index));
    }
    return year;
  });
  const entries = input.entries.map((entry, index) => {
    const year = entryYears[index];
    const ref = entry.reversalOf;
    if (entry.kind === "reversal" && !ref)
      throw new InputError(
        "反対仕訳には取消元を指定してください",
        `book.entries.${index}.reversalOf`,
      );
    const reversalOfId = ref ? (ids.get(`${ref.fiscalYear}:${ref.no}`) ?? null) : null;
    if (
      ref &&
      (entry.kind !== "reversal" || reversalOfId === null || reversalOfId === String(index))
    )
      throw new InputError(
        entry.kind === "reversal"
          ? "取消元の仕訳を確かめてください"
          : "取消元は反対仕訳だけに指定してください",
        `book.entries.${index}.reversalOf`,
      );
    const lines = entry.lines.map((line, lineIndex) => {
      if (line.segment !== undefined && !segments.has(line.segment))
        errors.push({
          code: "SEGMENT_REQUIRED",
          field: `book.entries.${index}.lines.${lineIndex}.segment`,
          message: `部門「${line.segment}」は segments にありません`,
        });
      return {
        lineNo: lineIndex + 1,
        side: line.side,
        accountId: line.account,
        subAccountId: null,
        amount: line.amount,
        taxCategoryCode: line.taxCategoryCode,
        taxAmount: line.taxAmount,
        segmentId: line.segment ?? null,
        partnerId: null,
        description: line.description ?? null,
        memoTagIds: [],
      };
    });
    if (!year) {
      errors.push({
        code: "OUT_OF_FISCAL_YEAR",
        field: `book.entries.${index}.date`,
        message: `No.${entry.no} の日付は、どの会計期間にも入りません`,
      });
    } else {
      const check = validateEntry(
        {
          entryDate: entry.date,
          description: entry.description,
          kind: entry.kind,
          reversalOfId,
          sourceKind: "import",
          // A book without segments is added up as a whole.
          lines: lines.map((line) => ({
            ...line,
            segmentId: line.segmentId ?? (segments.size ? null : "whole"),
          })),
        },
        { fiscalYear: year, accounts },
      );
      if (!check.ok)
        errors.push(
          ...check.errors.map((error) => ({
            ...error,
            field:
              `book.entries.${index}` +
              (error.lineIndex === undefined ? "" : `.lines.${error.lineIndex}`) +
              (entryFields[error.code] ? "." + entryFields[error.code] : ""),
            message: `No.${entry.no}: ${error.message}`,
          })),
        );
    }
    return {
      id: String(index),
      fiscalYearId: year?.id ?? "",
      no: entry.no,
      entryDate: entry.date,
      description: entry.description,
      kind: entry.kind,
      sourceKind: "import" as const,
      status: "posted" as const,
      reversalOfId,
      replacedById: null,
      voidReason: null,
      lines,
    };
  });
  if (errors.length) throw new LedgerValidationError(errors);
  return {
    company: { name: "", foundedOn: fiscalYears[0]!.startDate },
    fiscalYears,
    accounts: [...accounts.values()],
    subAccounts: [],
    segments: input.segments.map((row, sortOrder) => ({
      ...row,
      id: row.code,
      isActive: true,
      sortOrder,
    })),
    partners: [],
    taxCategories: TAX_CATEGORIES,
    memoTags: [],
    wallets: [],
    entries,
  };
}

const range = {
  book,
  fiscalYear: z.int().min(1).describe("第何期か"),
  from: date.optional().describe("省くと期の初日"),
  to: date.optional().describe("省くと期の末日"),
  segment: text.optional().describe("部門。損益だけを絞る"),
};

function periodOf(
  source: ReportSource,
  input: {
    fiscalYear: number;
    from?: ReportPeriod["from"];
    to?: ReportPeriod["to"];
    segment?: string;
  },
): ReportPeriod {
  const year = source.fiscalYears.find((row) => row.no === input.fiscalYear);
  if (!year) throw new InputError("会計期間がありません", "fiscalYear");
  const { from = year.startDate, to = year.endDate, segment } = input;
  if (from > to || from < year.startDate || to > year.endDate)
    throw new InputError(
      "会計期間内の日付を順に指定してください",
      from < year.startDate || from > year.endDate ? "from" : "to",
    );
  if (segment !== undefined && !source.segments.some((row) => row.id === segment))
    throw new InputError("部門がありません", "segment");
  return resolveReportPeriod(
    { fy: year.no, period: "custom", from, to, segment: segment ?? null },
    source.fiscalYears,
    from,
  )!;
}

const rowOf = <T>({ kind, label, level, code, group, value }: StatementRow<T>) => ({
  kind,
  ...(code === undefined ? {} : { code }),
  ...(group === undefined ? {} : { group }),
  label,
  level,
  value,
});

const trialBalance = defineOperation({
  name: "trial-balance",
  title: "合計残高試算表（貸借対照表と損益計算書）",
  input: z.strictObject(range),
  run(input) {
    const source = toSource(input.book);
    const period = periodOf(source, input);
    const report = buildTrialBalance(source, period);
    return {
      result: {
        from: period.from,
        to: period.to,
        balanceSheet: report.balanceSheet.rows.map(rowOf),
        incomeStatement: report.incomeStatement.rows.map(rowOf),
        netIncome: report.incomeStatement.netIncome,
        netIncomeToDate: report.incomeStatement.netIncomeToDate,
        check: report.check,
      },
    };
  },
});

const generalLedger = defineOperation({
  name: "general-ledger",
  title: "総勘定元帳（1 科目）",
  input: z.strictObject({ ...range, account: text.describe("勘定科目コード") }),
  run(input) {
    const source = toSource(input.book);
    const period = periodOf(source, input);
    if (!source.accounts.some((row) => row.id === input.account))
      throw new InputError("勘定科目がありません", "account");
    const report = buildGeneralLedger(source, period, { accountId: input.account });
    return {
      result: {
        from: period.from,
        to: period.to,
        account: { code: report.account.code, name: report.account.name },
        opening: report.opening,
        rows: report.rows.map((row) => ({
          no: row.no,
          date: row.entryDate,
          description: row.description,
          lineDescription: row.lineDescription,
          counterpart: row.counterpart,
          debit: row.debit,
          credit: row.credit,
          balance: row.balance,
        })),
        debitTotal: report.debitTotal,
        creditTotal: report.creditTotal,
        closing: report.closing,
      },
    };
  },
});

const monthly = defineOperation({
  name: "monthly",
  title: "損益の月次推移",
  input: z.strictObject(range),
  run(input) {
    const source = toSource(input.book);
    const report = buildMonthlyTrend(source, periodOf(source, input));
    return {
      result: {
        months: report.columns.map(({ key, from, to }) => ({ month: key, from, to })),
        rows: report.rows.map((row) => {
          const { value, ...rest } = rowOf(row);
          return { ...rest, amounts: value.slice(0, -1), total: value.at(-1)! };
        }),
      },
    };
  },
});

export const reportsPart: Part = {
  name: "reports",
  title: "仕訳からの帳票",
  version: "1.0.0",
  operations: [trialBalance, generalLedger, monthly],
  periods: [],
};
