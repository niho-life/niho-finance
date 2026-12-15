import {
  FEE_WITHHOLDING_CALENDAR_PREFIX,
  PAYABLE_ACCOUNT_CODE,
  lastDayOfMonth,
} from "@niho-finance/ledger";
import {
  PAYROLL_RULE_KEY_PREFIX,
  summarizeWithholdingPayments,
  withholdingSlipPeriod,
  withholdingSlipTotals,
  withholdingSlot,
  yearMonthParts,
  type WithholdingSlipPayment,
} from "@niho-finance/payroll";
import type { Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";
import { loadPayrollPayments, toStoredRun } from "./payroll";
import { toStoredBonusRun } from "./payroll-yearend";

const withholdingPrefix = PAYROLL_RULE_KEY_PREFIX + "withholding.";

export async function loadWithholdingSlipValues(db: Db, value: string) {
  const period = withholdingSlipPeriod(value);
  if (!period) return null;
  const { from, to, special } = period;
  const monthRange = { gte: from, lte: to };
  const first = toDbDate(`${from}-01`);
  const end = yearMonthParts(to);
  const last = toDbDate(lastDayOfMonth(end.year, end.month));
  const [monthly, bonuses, retirees, fees, settlements, schedule] = await Promise.all([
    db.payrollRun.findMany({ where: { payMonth: monthRange, withholdingSpecialDue: special } }),
    db.payrollBonusRun.findMany({
      where: { payMonth: monthRange, withholdingSpecialDue: special },
    }),
    db.retirementPayment.findMany({
      where: {
        paidOn: { gte: first, lte: last },
        withholdingSpecialDue: special,
        journalEntry: { status: "posted" },
      },
    }),
    db.feeWithholdingPayment.findMany({
      where: {
        calendarItem: { ruleKey: FEE_WITHHOLDING_CALENDAR_PREFIX + value },
        entry: { status: "posted", reversalOfId: null },
      },
      select: {
        amount: true,
        registrationEntryId: true,
        withholding: { select: { kind: true } },
        entry: {
          select: {
            entryDate: true,
            lines: {
              where: { side: "debit", account: { code: PAYABLE_ACCOUNT_CODE } },
              select: { amount: true, partnerId: true },
            },
          },
        },
      },
    }),
    db.payrollYearEnd.findMany({
      where: {
        difference: { not: 0n },
        settlementEntry: { status: "posted" },
        OR: [
          {
            settledBonusRunId: null,
            settledRun: { payMonth: monthRange, withholdingSpecialDue: special },
          },
          { settledBonusRun: { payMonth: monthRange, withholdingSpecialDue: special } },
        ],
      },
      select: { difference: true },
    }),
    loadPayrollPayments(db),
  ]);
  const entryIds = [...monthly, ...bonuses].map((row) => row.payEntryId);
  const entries = entryIds.length
    ? await db.journalEntry.findMany({
        where: { id: { in: entryIds }, status: "posted", reversalOfId: null },
        select: { id: true },
      })
    : [];
  const posted = new Set(entries.map(({ id }) => id));
  const paidMonthly = monthly.filter((row) => posted.has(row.payEntryId));
  const paidBonuses = bonuses.filter((row) => posted.has(row.payEntryId));
  const payments: WithholdingSlipPayment[] = [
    ...paidMonthly.flatMap((row) => {
      const run = toStoredRun(row);
      return run.items
        .filter(({ result }) => result.grossPay > 0n || result.incomeTaxTotal !== 0n)
        .map((item) => ({
          kind: "salary" as const,
          recipient: item.employeeId,
          paidOn: run.paymentDate,
          pay: item.input.taxablePay,
          gross: item.result.grossPay,
          tax: item.result.incomeTaxTotal,
        }));
    }),
    ...paidBonuses.flatMap((row) => {
      const run = toStoredBonusRun(row);
      return run.items
        .filter(({ result }) => result.bonus > 0n || result.incomeTax !== 0n)
        .map((item) => ({
          kind: item.kind === "officer" ? ("officerBonus" as const) : ("bonus" as const),
          recipient: item.employeeId,
          paidOn: run.paymentDate,
          pay: item.result.bonus,
          tax: item.result.incomeTax,
        }));
    }),
    ...retirees.map((row) => ({
      kind: "retirement" as const,
      recipient: row.employeeId,
      paidOn: fromDbDate(row.paidOn),
      pay: row.amount,
      tax: row.incomeTax,
    })),
  ];
  const judicial: WithholdingSlipPayment[] = [];
  for (const fee of fees) {
    const lines = fee.entry.lines;
    const line = lines[0];
    const payment = {
      kind: fee.withholding.kind === "creative" ? ("other" as const) : ("professional" as const),
      recipient: line?.partnerId ?? fee.registrationEntryId,
      paidOn: fromDbDate(fee.entry.entryDate),
      pay: lines.reduce((sum, item) => sum + item.amount, 0n),
      tax: fee.amount,
    };
    payments.push(payment);
    if (fee.withholding.kind === "judicial_scrivener") judicial.push(payment);
  }
  const rows = summarizeWithholdingPayments(payments, special);
  const professional = rows.find(({ kind }) => kind === "professional")!;
  const other = rows.find(({ kind }) => kind === "other")!;
  const payrollTax = rows
    .filter(({ kind }) => kind !== "other" && kind !== "professional")
    .reduce((sum, row) => sum + row.tax, 0n);
  const delta = settlements.map(({ difference }) => difference);
  const slot = withholdingSlot(from, special);
  const scheduled = schedule.amounts.get(slot.ruleKey);
  // A zero-tax pay run can be present without a historical calendar item.
  const afterSettlement =
    payrollTax + delta.reduce((sum, value) => sum + value, 0n) - (scheduled?.refundApplied ?? 0n);
  const totals = withholdingSlipTotals(
    payrollTax,
    professional.tax,
    delta,
    afterSettlement > 0n ? afterSettlement : 0n,
  );
  return {
    period,
    rows: rows.filter(({ kind }) => kind !== "other"),
    other,
    totals,
    date: slot.dueDate,
    carry: scheduled?.refundCarried ?? 0n,
    judicial: summarizeWithholdingPayments(judicial, special).find(
      ({ kind }) => kind === "professional",
    )!,
    hasPayments: payments.length > 0 || settlements.length > 0,
    confirmCashDate: [...paidMonthly, ...paidBonuses].some((row) => row.payFromWalletId === null),
    // The approval/payment date of an officer bonus is maintained with the officer pay decision.
    confirmOfficerDate: paidBonuses.some((row) =>
      toStoredBonusRun(row).items.some((item) => item.kind === "officer"),
    ),
  };
}

export function withholdingSlipValueFromRuleKey(ruleKey: string | null) {
  if (!ruleKey) return null;
  const prefix = [withholdingPrefix, FEE_WITHHOLDING_CALENDAR_PREFIX].find((candidate) =>
    ruleKey.startsWith(candidate),
  );
  const value = prefix ? ruleKey.slice(prefix.length) : "";
  return withholdingSlipPeriod(value)?.value ?? null;
}
