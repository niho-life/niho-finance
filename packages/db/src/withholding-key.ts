import { FEE_WITHHOLDING_CALENDAR_PREFIX } from "@niho-finance/ledger";
import { PAYROLL_RULE_KEY_PREFIX, withholdingSlipPeriod } from "@niho-finance/payroll";
export const withholdingPrefix = PAYROLL_RULE_KEY_PREFIX + "withholding.";

export function withholdingSlipValueFromRuleKey(ruleKey: string | null) {
  if (!ruleKey) return null;
  const prefix = [withholdingPrefix, FEE_WITHHOLDING_CALENDAR_PREFIX].find((candidate) =>
    ruleKey.startsWith(candidate),
  );
  const value = prefix ? ruleKey.slice(prefix.length) : "";
  return withholdingSlipPeriod(value)?.value ?? null;
}
