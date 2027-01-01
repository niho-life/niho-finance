import { z } from "zod";
import {
  addDays,
  bookOnlyPurchase,
  bookValueFloor,
  isDepreciableAccount,
  ACCOUNT_KINDS,
  ACCOUNTING_METHODS,
  checkDepreciationChoice,
  computeInvoiceTotals,
  CONSUMPTION_TAX_METHODS,
  DEPRECIATION_METHODS,
  ENTRY_KINDS,
  exclusiveTaxAmount,
  findTemplateAccount,
  FISCAL_YEAR_STATUSES,
  getTaxCategory,
  inclusiveTaxAmount,
  INVOICE_ROUNDINGS,
  parseQuantity,
  parseUnitPrice,
  planDepreciation,
  resolveTaxRule,
  SALES_TAX_CATEGORY_CODES,
  SIDES,
  STANDARD_TAX_RATE_RULES,
  TAX_CATEGORY_CODES,
  validateEntry,
  type CalendarDate,
  type TaxRateRule,
  type LedgerError,
} from "@niho-finance/ledger";
import { InputError, date, defineOperation, text, yen, type Basis, type Part } from "../operation";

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
  OUT_OF_FISCAL_YEAR: "entryDate",
  PERIOD_LOCKED: "entryDate",
  FISCAL_YEAR_CLOSED: "entryDate",
  FISCAL_YEAR_CLOSING: "kind",
  UNBALANCED: "lines",
  INTERNAL_UNBALANCED: "lines",
};
const taxCategory = z.enum(TAX_CATEGORY_CODES).describe("税区分");
const rounding = z.enum(INVOICE_ROUNDINGS).default("truncate").describe("1 円未満の端数");
const fiscalYear = z
  .strictObject({
    startDate: date,
    endDate: date,
    lockedThrough: date.nullable().default(null).describe("月次の締めをした最後の日"),
    status: z.enum(FISCAL_YEAR_STATUSES).default("open"),
    consumptionTax: z.enum(CONSUMPTION_TAX_METHODS),
    accountingMethod: z.enum(ACCOUNTING_METHODS),
  })
  .describe("会計期間");

const basisOf = (rule: TaxRateRule): Basis => ({
  id: `${rule.taxCategoryCode}-${rule.effectiveFrom}`,
  title:
    `${getTaxCategory(rule.taxCategoryCode)?.name ?? rule.taxCategoryCode}: 税率 ${rule.ratePercent}%` +
    (rule.deductiblePercent === null ? "" : `、控除 ${rule.deductiblePercent}%`),
  from: rule.effectiveFrom,
  to: rule.effectiveTo,
});
const rulesOn = (codes: Iterable<string>, on: CalendarDate) =>
  [...new Set(codes)].flatMap((code) => {
    const rule = resolveTaxRule(code, on, STANDARD_TAX_RATE_RULES);
    return rule ? [rule] : [];
  });

const validate = defineOperation({
  name: "validate-entry",
  title: "仕訳の検証（貸借・期間・科目・税区分）",
  input: z.strictObject({
    fiscalYear,
    accounts: z
      .array(
        z.strictObject({
          code: text,
          kind: z.enum(ACCOUNT_KINDS),
          isActive: z.boolean().default(true),
        }),
      )
      .optional()
      .describe("勘定科目。省くと標準の科目"),
    entry: z.strictObject({
      entryDate: date,
      description: text,
      kind: z.enum(ENTRY_KINDS).default("normal"),
      reversalOf: text.nullish().describe("取り消す仕訳の番号。反対仕訳（reversal）だけに要る"),
      lines: z.array(
        z.strictObject({
          side: z.enum(SIDES),
          account: text.describe("勘定科目コード"),
          amount: yen,
          taxCategoryCode: taxCategory.default("na"),
          taxAmount: yen.default(0n).describe("行に含まれる消費税額"),
          segment: text.optional().describe("部門。収益と費用の行に要る"),
        }),
      ),
    }),
  }),
  run({ fiscalYear: year, accounts, entry: { reversalOf, ...entry } }) {
    const known = (code: string) =>
      accounts ? accounts.find((row) => row.code === code) : findTemplateAccount(code);
    const check = validateEntry(
      {
        ...entry,
        sourceKind: "import",
        reversalOfId: reversalOf ?? null,
        lines: entry.lines.map(({ account, segment, ...line }) => ({
          ...line,
          accountId: account,
          segmentId: segment ?? null,
        })),
      },
      {
        fiscalYear: year,
        accounts: new Map(
          entry.lines.flatMap(({ account: code }) => {
            const account = known(code);
            return account ? [[code, { ...account, id: code }]] : [];
          }),
        ),
      },
    );
    const sum = (side: "debit" | "credit") =>
      entry.lines.reduce((total, line) => total + (line.side === side ? line.amount : 0n), 0n);
    return {
      result: {
        valid: check.ok,
        debit: sum("debit"),
        credit: sum("credit"),
        errors: check.ok
          ? []
          : check.errors.map(({ code, message, lineIndex, field }) => ({
              code,
              message,
              ...(lineIndex === undefined ? {} : { line: lineIndex }),
              field:
                "entry." +
                (lineIndex === undefined ? "" : `lines.${lineIndex}.`) +
                (field ?? entryFields[code] ?? "lines"),
            })),
      },
    };
  },
});

const tax = defineOperation({
  name: "consumption-tax",
  title: "1 つの金額の消費税と、控除できる額",
  input: z.strictObject({
    date: date.describe("取引日。税率と控除割合を決める"),
    amount: yen.describe("金額"),
    includesTax: z.boolean().describe("金額が税込なら true"),
    taxCategoryCode: taxCategory,
    rounding,
  }),
  run(input) {
    if (bookOnlyPurchase(input.taxCategoryCode))
      throw new InputError(
        "帳簿のみ特例の控除には金額・日付・事業者の条件の確認が必要です",
        "taxCategoryCode",
      );
    const rule = resolveTaxRule(input.taxCategoryCode, input.date, STANDARD_TAX_RATE_RULES);
    if (!rule) throw new InputError("取引日の税率がありません", "date", "UNSUPPORTED_PERIOD");
    const taxAmount = (input.includesTax ? inclusiveTaxAmount : exclusiveTaxAmount)(
      input.amount,
      rule.ratePercent,
      input.rounding,
    );
    const amountExclusive = input.includesTax ? input.amount - taxAmount : input.amount;
    return {
      result: {
        ratePercent: rule.ratePercent,
        amountExclusive,
        taxAmount,
        amountInclusive: amountExclusive + taxAmount,
        deductiblePercent: rule.deductiblePercent,
        deductibleTax:
          rule.deductiblePercent === null
            ? null
            : (taxAmount * BigInt(rule.deductiblePercent)) / 100n,
      },
      basis: [basisOf(rule)],
    };
  },
});

const decimal = /^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]{1,2})?$/;
const invoice = defineOperation({
  name: "invoice-totals",
  title: "請求書の税率ごとの合計",
  input: z.strictObject({
    issueDate: date,
    revenueDate: date.nullish().describe("売上の日。税率を決める。省くと発行日"),
    pricesIncludeTax: z.boolean().describe("単価が税込なら true"),
    rounding,
    lines: z
      .array(
        z.strictObject({
          quantity: text
            .transform((value, context) => {
              const parsed = decimal.test(value) ? parseQuantity(value) : null;
              if (parsed !== null) return parsed;
              context.addIssue("数量は 0 より大きい数で、小数は 2 桁までにしてください");
              return z.NEVER;
            })
            .describe("数量（半角。小数 2 桁まで、カンマは 3 桁ごと）"),
          unitPrice: text
            .transform((value, context) => {
              const parsed = decimal.test(value.replace(/^-/, "")) ? parseUnitPrice(value) : null;
              if (parsed !== null) return parsed;
              context.addIssue("単価は円で、小数は 2 桁までにしてください");
              return z.NEVER;
            })
            .describe("単価（半角。小数 2 桁まで、カンマは 3 桁ごと。値引きは負）"),
          taxCategoryCode: z.enum(SALES_TAX_CATEGORY_CODES),
        }),
      )
      .min(1),
  }),
  run({ lines, ...options }) {
    const on = options.revenueDate ?? options.issueDate;
    return {
      result: computeInvoiceTotals(lines, { ...options, taxRules: STANDARD_TAX_RATE_RULES }),
      basis: rulesOn(
        lines.map((line) => line.taxCategoryCode),
        on,
      ).map(basisOf),
    };
  },
});

const DEPRECIATION: Basis = {
  id: "depreciation-2012-04",
  title: "減価償却の償却率（平成 24 年 4 月 1 日以後に取得した資産）",
  from: "2012-04-01",
  to: null,
};
const depreciation = defineOperation({
  name: "depreciation-plan",
  title: "固定資産の償却予定",
  input: z.strictObject({
    asset: z.strictObject({
      method: z.enum(DEPRECIATION_METHODS),
      cost: yen.describe("取得価額"),
      acquisitionDate: date.describe("事業に使い始めた日"),
      usefulLifeYears: z.int().nullable().default(null).describe("耐用年数（2〜50）"),
      disposedOn: date.nullish().describe("除却・売却した日"),
      account: text.default("1510").describe("勘定科目コード。定率法を使えるかを決める"),
    }),
    periods: z
      .array(
        z.strictObject({
          startDate: date,
          endDate: date,
          posted: yen.nullish().describe("実際に計上した償却費"),
        }),
      )
      .min(1)
      .describe("会計期間。古い順に続けて指定する"),
    project: z.boolean().default(true).describe("償却が終わるまで 12 か月の期を足す"),
  }),
  run({ asset: { account, ...asset }, periods, project }) {
    if (asset.acquisitionDate < DEPRECIATION.from)
      throw new InputError(
        "取得日の償却率がありません",
        "asset.acquisitionDate",
        "UNSUPPORTED_PERIOD",
      );
    const template = findTemplateAccount(account);
    if (!template || !isDepreciableAccount({ ...template, standardChart: true }))
      throw new InputError("償却できる科目を選んでください", "asset.account");
    if (asset.disposedOn && asset.disposedOn < asset.acquisitionDate)
      throw new InputError("除却日は取得日以降にしてください", "asset.disposedOn");
    const problems = checkDepreciationChoice({
      ...asset,
      accountCode: account,
      standardChart: true,
    });
    if (problems.length)
      throw new InputError(problems.map((row) => ({ ...row, field: "asset." + row.field })));
    if (asset.acquisitionDate < periods[0]!.startDate)
      throw new InputError("取得日を含む期から指定してください", "periods.0.startDate");
    periods.forEach((period, index) => {
      const previous = periods[index - 1];
      if (period.endDate < period.startDate)
        throw new InputError("終了日は開始日以降にしてください", `periods.${index}.endDate`);
      if (previous && addDays(previous.endDate, 1) !== period.startDate)
        throw new InputError("前期の翌日から始めてください", `periods.${index}.startDate`);
    });
    const rows = planDepreciation(asset, periods, { project });
    const floor = bookValueFloor(asset.method);
    periods.forEach(({ startDate, posted }, index) => {
      // The plan has no row for a period that ends before the acquisition.
      const row = rows.find((candidate) => candidate.startDate === startDate);
      if (
        posted !== null &&
        posted !== undefined &&
        (posted < 0n || (posted > 0n && (!row || posted > row.opening - floor)))
      )
        throw new InputError(
          "計上額は 0 円以上、期首簿価から残す簿価を引いた額までです",
          `periods.${index}.posted`,
        );
    });
    return {
      result: { rows },
      basis: [DEPRECIATION],
    };
  },
});

export const ledgerPart: Part = {
  name: "ledger",
  title: "帳簿・消費税・償却の計算",
  version: "1.0.0",
  operations: [validate, tax, invoice, depreciation],
  periods: [...STANDARD_TAX_RATE_RULES.filter((rule) => rule.enabled).map(basisOf), DEPRECIATION],
};
