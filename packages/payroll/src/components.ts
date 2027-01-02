import { prorate, type Proration } from "./proration";
import { type CalendarDate, type Money } from "@niho-finance/ledger";
import { splitCommute, type Commuting } from "./commuting";
import type { WageSnapshot } from "./wage";
import type { AttendanceInput } from "./attendance";

export interface AllowanceAmount {
  id: string;
  name: string;
  kind: "payment" | "deduction";
  fixed: boolean;
  taxable: boolean;
  socialInsurance: boolean;
  employmentInsurance: boolean;
  amount: Money;
}

export interface PayrollBreakdown {
  basePay: Money;
  commutePay: Money;
  taxableCommute?: Money;
  taxablePay: Money;
  nonTaxablePay: Money;
  postTaxDeductions: Money;
  employmentWages: Money;
  socialRemuneration: Money;
  fixedRemuneration: Money;
  proration: Proration;
  allowances: AllowanceAmount[];
  attendanceNotes?: string[];
  attendance?: AttendanceInput;
  wage?: WageSnapshot;
}

export function payrollBreakdown(
  base: Money,
  commute: Money,
  allowances: readonly AllowanceAmount[],
  proration: Proration,
  wage?: WageSnapshot & { comparable: Money; comparableCommute: Money },
  commuting?: { paymentDate: CalendarDate; terms: Commuting },
): PayrollBreakdown {
  const basePay = wage ? base : prorate(base, proration);
  const commutePay = wage?.commuteDaily ? commute : prorate(commute, proration);
  const items = allowances.map((item) => ({
    ...item,
    amount: item.fixed ? prorate(item.amount, proration) : item.amount,
  }));
  const split = commuting && splitCommute(commutePay, commuting.paymentDate, commuting.terms);
  let taxablePay = basePay + (split?.taxable ?? 0n);
  let nonTaxablePay = split?.nonTaxable ?? commutePay;
  let postTaxDeductions = 0n;
  let employmentWages = basePay + commutePay;
  let socialRemuneration = basePay + commutePay;
  // The contracted monthly amounts identify fixed wage changes independently of proration.
  let fixedRemuneration = wage ? wage.comparable + wage.comparableCommute : base + commute;
  for (const [index, item] of items.entries()) {
    const direction = item.kind === "deduction" ? -1n : 1n;
    const amount = item.amount * direction;
    if (item.taxable) taxablePay += amount;
    else if (item.kind === "payment") nonTaxablePay += amount;
    else postTaxDeductions += item.amount;
    if (item.employmentInsurance) employmentWages += amount;
    if (item.socialInsurance) {
      socialRemuneration += amount;
      if (item.fixed) fixedRemuneration += allowances[index]!.amount * direction;
    }
  }
  return {
    basePay,
    commutePay,
    taxableCommute: split?.taxable ?? 0n,
    taxablePay,
    nonTaxablePay,
    postTaxDeductions,
    employmentWages,
    socialRemuneration,
    fixedRemuneration,
    proration,
    allowances: items,
  };
}
