import { parsePayrollRunItems, yearMonthOf } from "@niho-finance/payroll";
import type { Db } from "./audit";
import { auditPersonalDataAccess } from "./crypto";
import { todayInJapan } from "./dates";
import { listEmployeeAbsences } from "./payroll-absences";
import { toEmployeeRecord } from "./payroll-employee";
import { postedYearEndDelta } from "./year-end-self-service";

// A confirmed run stores all employees in one JSON array.
async function employeePayments(db: Db, employeeId: string) {
  const rows = await db.$queryRaw<{ id: string; month: string; item: unknown }[]>`
    SELECT run.id, run.pay_month AS month, item.value AS item
    FROM payroll_run AS run
    CROSS JOIN LATERAL jsonb_array_elements(run.items) AS item(value)
    WHERE item.value ->> 'employeeId' = ${employeeId}
    ORDER BY run.pay_month DESC
    LIMIT 12
  `;
  return Promise.all(
    rows.map(async ({ id, month, item }) => {
      const { result } = parsePayrollRunItems([item])[0]!;
      // 年末調整の精算を含めて、明細と同じ差引支給にする。
      const delta = await postedYearEndDelta(db, "monthly", id, employeeId);
      return { id, month, grossPay: result.grossPay, netPay: result.netPay - delta };
    }),
  );
}

export async function loadEmployeeDetail(
  db: Db,
  id: string,
  actor: string,
  today = todayInJapan(),
) {
  const month = yearMonthOf(today);
  const row = await db.employee.findUnique({
    where: { payrollReady: true, id },
    include: {
      profile: {
        select: {
          employmentType: true,
          addressMunicipality: true,
          bankMasked: true,
          defaultSegment: { select: { name: true } },
        },
      },
      onboarding: { select: { status: true } },
      allowances: {
        where: { allowance: { fixed: true, isActive: true } },
        select: { amount: true, allowance: { select: { name: true, kind: true } } },
        orderBy: { allowance: { name: "asc" } },
      },
      standardRemunerations: {
        where: { effectiveMonth: { lte: month } },
        orderBy: { effectiveMonth: "desc" },
        take: 1,
        select: { effectiveMonth: true, health: true, pension: true },
      },
    },
  });
  if (!row) return null;
  const employee = toEmployeeRecord(row);
  const [notice, revision, absences, retirement, payments] = await Promise.all([
    employee.kind === "employee"
      ? db.laborNotice.findFirst({
          where: { employeeId: id },
          orderBy: { version: "desc" },
          select: { issuedAt: true, consentAt: true },
        })
      : null,
    employee.kind === "officer"
      ? db.officerPayRevision.findFirst({
          where: { employeeId: id, firstPayMonth: { lte: month } },
          orderBy: { firstPayMonth: "desc" },
          select: { firstPayMonth: true, amount: true },
        })
      : null,
    listEmployeeAbsences(db, id),
    employee.leftOn
      ? db.retirementPayment.findFirst({
          where: { employeeId: id, journalEntry: { status: "posted" } },
          select: { paidOn: true },
        })
      : null,
    employeePayments(db, id),
  ]);
  if (row.profile) {
    await auditPersonalDataAccess(db, actor, "view", { id, field: "employee_profile" });
  }
  return {
    employee,
    profile: row.profile,
    onboarding: row.onboarding?.status ?? null,
    allowances: row.allowances,
    remuneration: row.standardRemunerations[0] ?? null,
    notice,
    revision,
    absences: absences.filter(({ through }) => through >= today),
    retirement,
    payments,
  };
}

export type EmployeeDetail = NonNullable<Awaited<ReturnType<typeof loadEmployeeDetail>>>;
