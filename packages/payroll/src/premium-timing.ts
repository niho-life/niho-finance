import type { CalendarDate } from "@niho-finance/ledger";
/** 社会保険料の控除の月: 翌月控除 (the previous month's premium, the default) or 当月控除. */
export const PREMIUM_TIMINGS = ["next_month", "same_month"] as const;
export type PremiumTiming = (typeof PREMIUM_TIMINGS)[number];

export interface PayrollFilingSlot {
  /** `payroll.bonus_report.<支給月>` */
  ruleKey: string;
  title: string;
  dueDate: CalendarDate;
}
