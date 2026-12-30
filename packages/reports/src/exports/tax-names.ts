import {
  bookOnlyPurchase,
  resolveTaxRule,
  STANDARD_TAX_RATE_RULES,
  type CalendarDate,
} from "@niho-finance/ledger";

/**
 * The tax category names of freee and 弥生 (14-reports §11.4). Names change between versions; this
 * is the one place to correct them. freee's are the ones its own screens list.
 */
export const FREEE_TAX_NAMES: Readonly<Record<string, string>> = {
  sales_10: "課税売上10%",
  sales_8r: "課税売上8%（軽）",
  sales_exempt: "非課売上",
  sales_out: "対象外",
  sales_export: "輸出売上",
  purchase_10: "課対仕入10%",
  purchase_8r: "課対仕入8%（軽）",
  purchase_exempt: "非課仕入",
  purchase_out: "対象外",
  na: "対象外",
};

export const YAYOI_TAX_NAMES: Readonly<Record<string, string>> = {
  sales_10: "課税売上10%",
  sales_8r: "課税売上8%(軽)",
  sales_exempt: "非課売上",
  sales_out: "対象外",
  sales_export: "輸出売上",
  purchase_10: "課対仕入10%",
  purchase_8r: "課対仕入8%(軽)",
  purchase_10_ni: "課対仕入10%",
  purchase_8r_ni: "課対仕入8%(軽)",
  purchase_exempt: "非課仕入",
  purchase_out: "対象外",
  na: "対象外",
};

export const TAX_NAME_OUT_OF_SCOPE = "対象外";

const FREEE_TRANSITIONAL_PERCENTS: readonly number[] = [80, 70, 50, 30];
/** By category and rate: only the ones seen in freee (a reduced rate of 1% is not among them). */
const FREEE_TRANSITIONAL_RATES: Readonly<Record<string, string>> = {
  "purchase_10_ni:10": "10%",
  "purchase_8r_ni:8": "8%（軽）",
};

export function freeeTaxName(
  code: string,
  date: CalendarDate,
): { name?: string; deductiblePercent: number | null } {
  if (!isTransitionalPurchase(code)) {
    return {
      name: FREEE_TAX_NAMES[bookOnlyPurchase(code)?.ordinaryCode ?? code] ?? TAX_NAME_OUT_OF_SCOPE,
      deductiblePercent: 100,
    };
  }
  const rule = resolveTaxRule(code, date, STANDARD_TAX_RATE_RULES);
  if (!rule || rule.deductiblePercent === null) return { deductiblePercent: null };
  const { deductiblePercent, ratePercent } = rule;
  const rate = FREEE_TRANSITIONAL_RATES[`${code}:${ratePercent}`];
  return rate && FREEE_TRANSITIONAL_PERCENTS.includes(deductiblePercent)
    ? { name: `課対仕入（控${deductiblePercent}）${rate}`, deductiblePercent }
    : { deductiblePercent };
}

export function yayoiTaxName(code: string): string {
  return YAYOI_TAX_NAMES[bookOnlyPurchase(code)?.ordinaryCode ?? code] ?? TAX_NAME_OUT_OF_SCOPE;
}

/** Purchases without a qualified invoice (経過措置): the ratio cannot be expressed in 弥生's name. */
export function isTransitionalPurchase(code: string): boolean {
  return code === "purchase_10_ni" || code === "purchase_8r_ni";
}
