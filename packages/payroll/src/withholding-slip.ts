import type { CalendarDate, Money } from "@niho-finance/ledger";
import { parseYearMonth, shiftYearMonth, yearMonthOf, type YearMonth } from "./month";

export const WITHHOLDING_SLIP_LABELS = {
  salary: "俸給・給料等",
  bonus: "賞与（役員賞与を除く）",
  retirement: "退職手当等",
  professional: "税理士等の報酬",
  officerBonus: "役員賞与",
  other: "報酬・料金等",
} as const;
export type WithholdingSlipKind = keyof typeof WITHHOLDING_SLIP_LABELS;

export function withholdingSlipPeriod(value: string) {
  if (!/^[2-9]\d{3}-(H[12]|0[1-9]|1[012])$/.test(value) || value.startsWith("9999-")) return null;
  if (value.includes("-H")) {
    const from = parseYearMonth(value.slice(0, 4) + (value.endsWith("1") ? "-01" : "-07"));
    return { value, from, to: shiftYearMonth(from, 5), special: true };
  }
  const month = parseYearMonth(value);
  return { value, from: month, to: month, special: false };
}

export interface WithholdingSlipPayment {
  kind: WithholdingSlipKind;
  recipient: string;
  paidOn: CalendarDate;
  pay: Money;
  tax: Money;
  gross?: Money;
}

export function summarizeWithholdingPayments(
  payments: readonly WithholdingSlipPayment[],
  special: boolean,
) {
  return (Object.keys(WITHHOLDING_SLIP_LABELS) as WithholdingSlipKind[]).map((kind) => {
    const people = new Map<YearMonth, Set<string>>();
    const rows = payments
      .filter((row) => row.kind === kind)
      .sort((a, b) => a.paidOn.localeCompare(b.paidOn));
    let pay = 0n;
    let gross = 0n;
    let tax = 0n;
    for (const row of rows) {
      if ((row.gross ?? row.pay) > 0n) {
        const month = yearMonthOf(row.paidOn);
        const members = people.get(month) ?? new Set<string>();
        members.add(row.recipient);
        people.set(month, members);
      }
      pay += row.pay;
      gross += row.gross ?? row.pay;
      tax += row.tax;
    }
    const paid = rows.filter((row) => (row.gross ?? row.pay) > 0n);
    return {
      kind,
      pay,
      gross,
      tax,
      first: special ? (paid[0]?.paidOn ?? null) : null,
      last: paid.at(-1)?.paidOn ?? null,
      headcount: [...people.values()].reduce((total, members) => total + members.size, 0),
    };
  });
}

export function withholdingSlipTotals(
  payrollTax: Money,
  feeTax: Money,
  settlements: readonly Money[],
  scheduledPayrollTax: Money,
) {
  const shortage = settlements
    .filter((value) => value > 0n)
    .reduce((total, value) => total + value, 0n);
  const excess = -settlements
    .filter((value) => value < 0n)
    .reduce((total, value) => total + value, 0n);
  const applied =
    payrollTax + shortage > scheduledPayrollTax ? payrollTax + shortage - scheduledPayrollTax : 0n;
  return { shortage, excess, applied, taxDue: scheduledPayrollTax + feeTax };
}
