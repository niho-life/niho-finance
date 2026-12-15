import { addDays, dateParts, type CalendarDate, type Money } from "@niho-finance/ledger";
import { addMonthsClamped } from "./leave";
import { yearMonthOf } from "./month";
import {
  PAYROLL_SUB_ACCOUNTS,
  residentTaxSlot,
  withholdingSlot,
  type PayrollEntryLine,
  type PayrollEntryPlan,
  type PayrollRunSummary,
} from "./run";

export const RETIREMENT_EXPENSE_CODES = { employee: "5240", officer: "5250" } as const;
export const RETIREMENT_RESIDENT_SUB = { accountCode: "2300", name: "退職所得の住民税" };

export function retirementServiceYears(from: CalendarDate, through: CalendarDate) {
  if (from > through) throw new RangeError("勤続期間の終了日が開始日より前です");
  const years = dateParts(through).year - dateParts(from).year;
  const completed = addMonthsClamped(from, years * 12);
  return Math.max(1, addDays(through, 1) > completed ? years + 1 : years);
}

export interface RetirementInput {
  amount: Money;
  years: number;
  officer: boolean;
  disability: boolean;
  declared: boolean;
}

const TAX_BRACKETS = [
  [40_000_000n, 45n, 4_796_000n],
  [18_000_000n, 40n, 2_796_000n],
  [9_000_000n, 33n, 1_536_000n],
  [6_950_000n, 23n, 636_000n],
  [3_300_000n, 20n, 427_500n],
  [1_950_000n, 10n, 97_500n],
  [0n, 5n, 0n],
] as const;

export function retirementTax(input: RetirementInput) {
  const { amount, years, officer, disability, declared } = input;
  const deduction =
    (years <= 20
      ? BigInt(Math.max(2, years)) * 400_000n
      : 8_000_000n + BigInt(years - 20) * 700_000n) + (disability ? 1_000_000n : 0n);
  const remainder = amount > deduction ? amount - deduction : 0n;
  const category = years > 5 ? "general" : officer ? "officer" : "short";
  const half =
    category === "officer"
      ? 0n
      : category === "short" && remainder > 3_000_000n
        ? 3_000_000n
        : remainder;
  const taxable = ((remainder - half + half / 2n) / 1000n) * 1000n;
  const [, rate, offset] =
    TAX_BRACKETS.find(([threshold]) => taxable >= threshold) ?? TAX_BRACKETS[6];
  const incomeTax = declared
    ? ((taxable * rate - offset * 100n) * 1021n) / 100_000n
    : (amount * 2042n) / 10_000n;
  const municipalTax = ((taxable * 6n) / 10_000n) * 100n;
  const prefecturalTax = ((taxable * 4n) / 10_000n) * 100n;
  return { category, deduction, taxable, incomeTax, municipalTax, prefecturalTax } as const;
}

export type RetirementTax = ReturnType<typeof retirementTax>;

export function retirementEntry(
  amount: Money,
  tax: RetirementTax,
  kind: "employee" | "officer",
): PayrollEntryPlan {
  const net = amount - tax.incomeTax - tax.municipalTax - tax.prefecturalTax;
  const target = (
    accountCode: string,
    subAccountName: string | null,
  ): PayrollEntryLine["target"] => ({ kind: "account", accountCode, subAccountName });
  const income = PAYROLL_SUB_ACCOUNTS.withholdingTax;
  const local = RETIREMENT_RESIDENT_SUB;
  const lines: PayrollEntryLine[] = [
    {
      side: "debit",
      target: target(RETIREMENT_EXPENSE_CODES[kind], null),
      amount,
      taxCategoryCode: "na",
    },
    { side: "credit", target: { kind: "wallet" }, amount: net, taxCategoryCode: "na" },
    {
      side: "credit",
      target: target(income.accountCode, income.name),
      amount: tax.incomeTax,
      taxCategoryCode: "na",
    },
    {
      side: "credit",
      target: target(local.accountCode, local.name),
      amount: tax.municipalTax + tax.prefecturalTax,
      taxCategoryCode: "na",
    },
  ];
  return {
    description: kind === "officer" ? "役員退職慰労金の支給" : "退職手当の支給",
    lines: lines.filter((line) => line.amount > 0n),
  };
}

export function retirementDeadlines(
  paidOn: CalendarDate,
  leftOn: CalendarDate,
  specialDue: boolean,
) {
  const month = yearMonthOf(paidOn);
  return {
    income: withholdingSlot(month, specialDue),
    resident: residentTaxSlot(month, false).dueDate,
    certificate: addMonthsClamped(leftOn, 1),
  };
}

export function summarizeRetirement(
  paidOn: CalendarDate,
  incomeTax: Money,
  specialDue: boolean,
): PayrollRunSummary {
  const payMonth = yearMonthOf(paidOn);
  return {
    kind: "retirement",
    payMonth,
    premiumMonth: payMonth,
    withholdingSpecialDue: specialDue,
    residentTaxSpecialDue: false,
    headcount: 1,
    grossPay: 0n,
    totalDeductions: 0n,
    netPay: 0n,
    incomeTax,
    residentTax: 0n,
    socialInsuranceEmployee: 0n,
    socialInsuranceEmployer: 0n,
    employmentInsuranceEmployee: 0n,
  };
}
