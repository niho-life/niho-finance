import { priorFields, priorPayAliases, type PriorField } from "@niho-finance/payroll";

export const PRIOR_LABELS = Object.fromEntries(
  priorFields.map((key) => [key, priorPayAliases[key][0]]),
) as Record<PriorField, string>;

export const PANEL = "min-w-0 space-y-3 rounded-card border border-border bg-surface p-4 text-sm";

export const TOTAL_NOTICE = "合計は賃金台帳・算定基礎に使えません";
