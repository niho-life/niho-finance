import type { ConsumptionTaxAssessment } from "./consumption-tax-assessment";
import type { CalendarDate } from "./date";
import type { TaxRateRule } from "./tax";

export const BOOK_ONLY_REASONS = [
  { key: "small", label: "少額特例", limit: 10_000n },
  { key: "public_transport", label: "公共交通機関", limit: 30_000n },
  { key: "vending", label: "自動販売機・自動サービス機", limit: 30_000n },
  { key: "mailbox", label: "郵便切手類のポスト投函", limit: null },
  { key: "business_travel", label: "出張旅費・宿泊費・日当", limit: null },
  { key: "commuting", label: "通勤手当", limit: null },
  { key: "used_goods", label: "古物・質物などの買取り", limit: null },
] as const;

/** 飲食料品 1%: the sales dates of the lowered rate. Its records stay possible afterwards (02 §3). */
export const FOOD_RATE_PERIOD = { from: "2027-04-01", to: "2029-03-31" } as const;

const BOOK_ONLY_START = "2023-10-01";
const SMALL_EXCEPTION_END = "2029-09-30";
const BOOK_ONLY_RATES = [
  { suffix: "10", label: "10%", percent: 10, from: BOOK_ONLY_START },
  { suffix: "8r", label: "8%（軽減）", percent: 8, from: BOOK_ONLY_START },
  { suffix: "1r", label: "1%（飲食料品）", percent: 1, from: FOOD_RATE_PERIOD.from },
] as const;
/** The reasons food and drink can have. */
const FOOD_BOOK_ONLY_REASONS: readonly string[] = ["small", "vending"];

export const BOOK_ONLY_PURCHASES = BOOK_ONLY_REASONS.flatMap((reason, index) =>
  BOOK_ONLY_RATES.filter(
    (rate) => rate.percent !== 1 || FOOD_BOOK_ONLY_REASONS.includes(reason.key),
  ).map((rate, rateIndex) => ({
    code: `purchase_${rate.suffix}_books_${reason.key}` as const,
    name: `課税仕入 ${rate.label}・帳簿のみ特例（${reason.label}）`,
    note: `帳簿のみ特例（${reason.label}）`,
    ordinaryCode: `purchase_${rate.suffix}` as const,
    sortOrder: 170 + index * 10 + rateIndex,
    reason,
    ratePercent: rate.percent,
    effectiveFrom: rate.from,
  })),
);
const BOOK_ONLY_BY_CODE = new Map<string, (typeof BOOK_ONLY_PURCHASES)[number]>(
  BOOK_ONLY_PURCHASES.map((category) => [category.code, category]),
);

export function bookOnlyPurchase(code: string) {
  return BOOK_ONLY_BY_CODE.get(code);
}

export function allowsSmallPurchaseException(assessment: ConsumptionTaxAssessment): boolean {
  return (
    (!assessment.missingBasis &&
      (assessment.basis === null || assessment.basis.annualized <= 100_000_000n)) ||
    (assessment.specific !== null && assessment.specific.sales <= 50_000_000n)
  );
}

export const SMALL_PURCHASE_MISSING_BEFORE =
  "少額特例の対象か判定できません。設定 › 会計期間 の導入前の期を入力してください";

export function bookOnlyPurchaseProblem(
  code: string,
  input: {
    date: CalendarDate;
    gross: bigint;
    taxable: boolean;
    smallEligible: boolean;
    missingBefore?: boolean;
  },
): string | null {
  const purchase = bookOnlyPurchase(code);
  if (!purchase) return null;
  if (!input.taxable) return "帳簿のみ特例は課税事業者の会計期間で選んでください";
  if (input.date < BOOK_ONLY_START) return "帳簿のみ特例は2023年10月1日以降の取引で選んでください";
  if (
    purchase.reason.key === "small" &&
    (input.date > SMALL_EXCEPTION_END || !input.smallEligible)
  ) {
    if (input.missingBefore) return SMALL_PURCHASE_MISSING_BEFORE;
    return "少額特例の対象となる会計期間・取引日を確認してください";
  }
  const limit = purchase.reason.limit;
  if (limit !== null && input.gross >= limit) {
    return `${purchase.reason.label}は1回の取引が税込${limit.toLocaleString("ja-JP")}円未満のときに選べます`;
  }
  return null;
}

export const TAX_CATEGORY_CODES = [
  "sales_10",
  "sales_8r",
  "sales_1r",
  "sales_exempt",
  "sales_out",
  "sales_export",
  "purchase_10",
  "purchase_8r",
  "purchase_1r",
  "purchase_10_ni",
  "purchase_8r_ni",
  "purchase_1r_ni",
  "purchase_exempt",
  "purchase_out",
  ...BOOK_ONLY_PURCHASES.map(({ code }) => code),
  "na",
] as const;
/** Fixed codes = the aggregation buckets of the consumption tax return. */
export type TaxCategoryCode = (typeof TAX_CATEGORY_CODES)[number];

export const TAX_DIRECTIONS = ["sales", "purchase", "none"] as const;
export type TaxDirection = (typeof TAX_DIRECTIONS)[number];

export const TAX_KINDS = ["taxable", "exempt", "out_of_scope", "export", "na"] as const;
/** 課税 / 非課税 / 不課税 / 輸出免税 / 対象外 */
export type TaxKind = (typeof TAX_KINDS)[number];

export interface TaxCategoryDefinition {
  code: TaxCategoryCode;
  name: string;
  direction: TaxDirection;
  kind: TaxKind;
  sortOrder: number;
}

export const TAX_CATEGORIES: readonly TaxCategoryDefinition[] = [
  { code: "sales_10", name: "課税売上 10%", direction: "sales", kind: "taxable", sortOrder: 10 },
  {
    code: "sales_8r",
    name: "課税売上 8%（軽減）",
    direction: "sales",
    kind: "taxable",
    sortOrder: 20,
  },
  {
    code: "sales_1r",
    name: "課税売上 1%（飲食料品）",
    direction: "sales",
    kind: "taxable",
    sortOrder: 25,
  },
  { code: "sales_exempt", name: "非課税売上", direction: "sales", kind: "exempt", sortOrder: 30 },
  {
    code: "sales_out",
    name: "不課税売上",
    direction: "sales",
    kind: "out_of_scope",
    sortOrder: 40,
  },
  { code: "sales_export", name: "輸出免税売上", direction: "sales", kind: "export", sortOrder: 50 },
  {
    code: "purchase_10",
    name: "課税仕入 10%",
    direction: "purchase",
    kind: "taxable",
    sortOrder: 110,
  },
  {
    code: "purchase_8r",
    name: "課税仕入 8%（軽減）",
    direction: "purchase",
    kind: "taxable",
    sortOrder: 120,
  },
  {
    code: "purchase_1r",
    name: "課税仕入 1%（飲食料品）",
    direction: "purchase",
    kind: "taxable",
    sortOrder: 125,
  },
  {
    code: "purchase_10_ni",
    name: "課税仕入 10%（インボイスなし）",
    direction: "purchase",
    kind: "taxable",
    sortOrder: 130,
  },
  {
    code: "purchase_8r_ni",
    name: "課税仕入 8%（軽減・インボイスなし）",
    direction: "purchase",
    kind: "taxable",
    sortOrder: 140,
  },
  {
    code: "purchase_1r_ni",
    name: "課税仕入 1%（飲食料品・インボイスなし）",
    direction: "purchase",
    kind: "taxable",
    sortOrder: 145,
  },
  {
    code: "purchase_exempt",
    name: "非課税仕入",
    direction: "purchase",
    kind: "exempt",
    sortOrder: 150,
  },
  {
    code: "purchase_out",
    name: "不課税仕入",
    direction: "purchase",
    kind: "out_of_scope",
    sortOrder: 160,
  },
  ...BOOK_ONLY_PURCHASES.map(({ code, name, sortOrder }): TaxCategoryDefinition => ({
    code,
    name,
    sortOrder,
    direction: "purchase",
    kind: "taxable",
  })),
  { code: "na", name: "対象外", direction: "none", kind: "na", sortOrder: 900 },
];

const TAX_CATEGORY_BY_CODE: ReadonlyMap<string, TaxCategoryDefinition> = new Map(
  TAX_CATEGORIES.map((category) => [category.code, category]),
);

export function isTaxCategoryCode(value: unknown): value is TaxCategoryCode {
  return typeof value === "string" && TAX_CATEGORY_BY_CODE.has(value);
}

export function getTaxCategory(code: string): TaxCategoryDefinition | undefined {
  return TAX_CATEGORY_BY_CODE.get(code);
}

/** 10% (and the reduced 8%) took effect on this date. */
const RATE_10_START = "2019-10-01";
/** Qualified invoice system (インボイス制度) start: transitional credit for purchases without an invoice. */
export const INVOICE_SYSTEM_START = BOOK_ONLY_START;

/** Purchases without a qualified invoice: credit ratio by period (経過措置). */
const NO_INVOICE_SCHEDULE = [
  { from: INVOICE_SYSTEM_START, to: "2026-09-30", deductiblePercent: 80 },
  { from: "2026-10-01", to: "2028-09-30", deductiblePercent: 70 },
  { from: "2028-10-01", to: "2030-09-30", deductiblePercent: 50 },
  { from: "2030-10-01", to: "2031-09-30", deductiblePercent: 30 },
  { from: "2031-10-01", to: null, deductiblePercent: 0 },
] as const;

/** The periods of the schedule that reach past the start of the 1% rate. */
const FOOD_NO_INVOICE_SCHEDULE = NO_INVOICE_SCHEDULE.filter(
  (period) => period.to === null || period.to >= FOOD_RATE_PERIOD.from,
).map((period) => ({
  ...period,
  from: period.from > FOOD_RATE_PERIOD.from ? period.from : FOOD_RATE_PERIOD.from,
}));

export const STANDARD_TAX_RATE_RULES: readonly TaxRateRule[] = [
  ...BOOK_ONLY_PURCHASES.map(({ code, ratePercent, effectiveFrom }): TaxRateRule => ({
    taxCategoryCode: code,
    effectiveFrom,
    // New postings enforce eligibility. The rate stays resolvable for later reversals.
    effectiveTo: null,
    ratePercent,
    deductiblePercent: 100,
    enabled: true,
  })),
  {
    taxCategoryCode: "sales_10",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 10,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "sales_8r",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 8,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "sales_1r",
    effectiveFrom: FOOD_RATE_PERIOD.from,
    // No end: 2029-04 以後の返品・取消 and purchases at the seller's rate (02 §3).
    effectiveTo: null,
    ratePercent: 1,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "sales_exempt",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 0,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "sales_out",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 0,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "sales_export",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 0,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "purchase_10",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 10,
    deductiblePercent: 100,
    enabled: true,
  },
  {
    taxCategoryCode: "purchase_8r",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 8,
    deductiblePercent: 100,
    enabled: true,
  },
  {
    taxCategoryCode: "purchase_1r",
    effectiveFrom: FOOD_RATE_PERIOD.from,
    effectiveTo: null,
    ratePercent: 1,
    deductiblePercent: 100,
    enabled: true,
  },
  ...NO_INVOICE_SCHEDULE.map((period): TaxRateRule => ({
    taxCategoryCode: "purchase_10_ni",
    effectiveFrom: period.from,
    effectiveTo: period.to,
    ratePercent: 10,
    deductiblePercent: period.deductiblePercent,
    enabled: true,
  })),
  ...NO_INVOICE_SCHEDULE.map((period): TaxRateRule => ({
    taxCategoryCode: "purchase_8r_ni",
    effectiveFrom: period.from,
    effectiveTo: period.to,
    ratePercent: 8,
    deductiblePercent: period.deductiblePercent,
    enabled: true,
  })),
  ...FOOD_NO_INVOICE_SCHEDULE.map((period): TaxRateRule => ({
    taxCategoryCode: "purchase_1r_ni",
    effectiveFrom: period.from,
    effectiveTo: period.to,
    ratePercent: 1,
    deductiblePercent: period.deductiblePercent,
    enabled: true,
  })),
  {
    taxCategoryCode: "purchase_exempt",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 0,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "purchase_out",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 0,
    deductiblePercent: null,
    enabled: true,
  },
  {
    taxCategoryCode: "na",
    effectiveFrom: RATE_10_START,
    effectiveTo: null,
    ratePercent: 0,
    deductiblePercent: null,
    enabled: true,
  },
];
