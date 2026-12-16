import type { PremiumTiming } from "@niho-finance/payroll";

/** One person's amounts as typed (the master data stays on the server). */
export interface RunItemDraft {
  employeeId: string;
  allowances: { id: string; amount: string }[];
  taxablePay: string;
  commuteAllowance: string;
  residentTax: string;
  salaryCorrection: string;
  incomeTaxAdjustment: string;
  socialInsuranceAdjustment: string;
  adjustmentNote: string;
}

export interface RunDraft {
  paymentDate: string;
  wageCutoffDate: string;
  daysOff: string;
  extraWorkdays: string;
  premiumTiming: PremiumTiming;
  /** "" = 未払金〔給与〕. */
  payFromWalletId: string;
  withholdingSpecialDue: boolean;
  residentTaxSpecialDue: boolean;
  /** One per active employee, in the order of `employees`. */
  items: RunItemDraft[];
}

function dayList(input: string) {
  return input
    .normalize("NFKC")
    .split(/[,、\s]+/)
    .filter(Boolean)
    .map(Number);
}

export function toInput(payMonth: string, draft: RunDraft) {
  return {
    payMonth,
    paymentDate: draft.paymentDate,
    wageCutoffDate: draft.wageCutoffDate,
    daysOff: dayList(draft.daysOff),
    extraWorkdays: dayList(draft.extraWorkdays),
    premiumTiming: draft.premiumTiming,
    payFromWalletId: draft.payFromWalletId,
    withholdingSpecialDue: draft.withholdingSpecialDue,
    residentTaxSpecialDue: draft.residentTaxSpecialDue,
    items: draft.items.map((item) => ({ ...item })),
  };
}
