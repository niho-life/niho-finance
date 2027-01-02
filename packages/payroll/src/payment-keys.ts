export const PAYROLL_PAYMENT_CATEGORIES = [
  "withholding",
  "resident_tax",
  "social_insurance",
] as const;
export type PayrollPaymentCategory = (typeof PAYROLL_PAYMENT_CATEGORIES)[number];

export const PAYROLL_PAYMENT_CATEGORY_LABELS: Readonly<Record<PayrollPaymentCategory, string>> = {
  withholding: "源泉所得税",
  resident_tax: "住民税",
  social_insurance: "社会保険料",
};

/** Calendar items made by pay runs have rule keys starting with this (07 §4 keeps clear of it). */
export const PAYROLL_RULE_KEY_PREFIX = "payroll.";

/** The category of a pay run's calendar item, or `null` for a rule key not made by pay runs. */
export function paymentCategoryOfRuleKey(ruleKey: string): PayrollPaymentCategory | null {
  if (!ruleKey.startsWith(PAYROLL_RULE_KEY_PREFIX)) return null;
  const rest = ruleKey.slice(PAYROLL_RULE_KEY_PREFIX.length);
  return PAYROLL_PAYMENT_CATEGORIES.find((category) => rest.startsWith(`${category}.`)) ?? null;
}
