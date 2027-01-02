import { loadPriorPay } from "./prior-pay";
import { attendanceInput } from "./attendance";
import { addDays, daysBetween, type CalendarDate } from "@niho-finance/ledger";
import { addMonthsClamped } from "@niho-finance/ledger";
import { parseYearMonth, wageCertificatePeriods, type YearMonth } from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { syncStaffReminders } from "./payroll-absences";
import { toStoredRun } from "./payroll";
import { toStoredBonusRun } from "./payroll-yearend";
import {
  booleanField,
  integerInRange,
  optionalIntegerInRange,
  optionalText,
  requiredDate,
} from "./schemas/fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { postedYearEndDelta } from "./year-end-self-service";

const rosterInput = z.object({
  sex: optionalText("性別", 24),
  history: optionalText("履歴", 600),
  work: optionalText("従事する業務", 220),
  leavingReason: optionalText("退職の事由", 220),
  address: optionalText("住所", 250),
  separationRequested: booleanField("離職票の交付希望"),
});
const storedRoster = rosterInput.omit({ separationRequested: true });
const periodInput = z.object({
  startsOn: requiredDate("賃金計算の開始日"),
  endsOn: requiredDate("賃金計算の終了日"),
  basisDays: integerInRange("賃金支払基礎日数", 0, 62),
  basisMinutes: optionalIntegerInRange("賃金支払基礎時間（分）", 0, 89280),
  workMinutes: optionalIntegerInRange("労働時間（分）", 0, 89280),
});

export async function workerRosterFields(
  db: Db,
  employeeId: string,
  actor: string,
  mode: "view" | "export",
) {
  const row = await db.employee.findFirst({
    where: { payrollReady: true, id: employeeId, kind: "employee" },
    include: { laborRoster: true, profile: { select: { addressEncrypted: true } } },
  });
  if (!row?.birthDate) throw new SettingsError("労働者を選んでください");
  const target = { field: "labor_roster" as const, id: employeeId };
  const details = row.laborRoster
    ? storedRoster.parse(
        JSON.parse(personalDataCipher().decrypt(row.laborRoster.encrypted, target)),
      )
    : storedRoster.parse({});
  const addressTarget = { id: employeeId, field: "employee_address" as const };
  const envelope = row.profile?.addressEncrypted;
  let address = details.address ?? "";
  if (!address && envelope) {
    const decoded = z
      .object({
        postalCode: z.string().optional(),
        municipality: z.string().optional(),
        street: z.string().optional(),
      })
      .parse(JSON.parse(personalDataCipher().decrypt(envelope, addressTarget)));
    address = [decoded.postalCode, decoded.municipality, decoded.street].filter(Boolean).join(" ");
    await auditPersonalDataAccess(db, actor, mode, addressTarget);
  }
  await auditPersonalDataAccess(db, actor, mode, target);
  return {
    details,
    address,
    separationRequested: row.laborRoster?.separationRequested ?? false,
    name: row.name,
    birthDate: fromDbDate(row.birthDate),
    hiredOn: fromDbDateOrNull(row.hiredOn),
    leftOn: fromDbDateOrNull(row.leftOn),
  };
}

export async function syncSeparationReminder(
  tx: Tx,
  employee: { id: string; employmentInsured: boolean; leftOn: CalendarDate | null },
  actor: string,
) {
  const row = await tx.laborRoster.findUnique({
    where: { employeeId: employee.id },
    select: { separationRequested: true },
  });
  if (!row) return;
  const prefix = `payroll.labor.${employee.id}.`;
  await syncStaffReminders(
    tx,
    prefix,
    row.separationRequested && employee.employmentInsured && employee.leftOn
      ? [
          {
            key: prefix + "separation",
            title: "雇用保険 被保険者離職証明書（離職票の交付希望あり）",
            date: addDays(employee.leftOn, 11),
          },
        ]
      : [],
    actor,
  );
}

export async function saveLaborRoster(db: Db, employeeId: string, raw: unknown, actor: string) {
  const { separationRequested, ...details } = rosterInput.parse(raw);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findFirst({
      where: { payrollReady: true, id: employeeId, kind: "employee" },
    });
    if (!employee) throw new SettingsError("労働者を選んでください");
    const encrypted = personalDataCipher().encrypt(JSON.stringify(details), {
      id: employeeId,
      field: "labor_roster",
    });
    await tx.laborRoster.upsert({
      where: { employeeId },
      create: { employeeId, encrypted, separationRequested },
      update: { encrypted, separationRequested },
    });
    await syncSeparationReminder(
      tx,
      { ...employee, leftOn: fromDbDateOrNull(employee.leftOn) },
      actor,
    );
    await appendAuditLog(tx, {
      actor,
      action: "labor_roster.save",
      entity: "labor_roster",
      entityId: employeeId,
    });
  });
}

export async function saveWagePeriod(
  db: Db,
  employeeId: string,
  month: string,
  raw: unknown,
  actor: string,
) {
  const payMonth = parseYearMonth(month);
  const { startsOn, endsOn, basisDays, basisMinutes, workMinutes } = periodInput.parse(raw);
  const days = daysBetween(startsOn, endsOn) + 1;
  if (days < 1 || days > 62 || basisDays > days)
    throw new SettingsError("賃金支払基礎日数と対象期間を確かめてください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const run = await tx.payrollRun.findUnique({ where: { payMonth } });
    if (
      !run ||
      !toStoredRun(run).items.some(
        (item) => item.employeeId === employeeId && item.kind === "employee",
      )
    )
      throw new SettingsError("労働者の確定給与を選んでください");
    const overlap = await tx.wagePeriod.findFirst({
      where: {
        employeeId,
        payMonth: { not: payMonth },
        startsOn: { lte: toDbDate(endsOn) },
        endsOn: { gte: toDbDate(startsOn) },
      },
    });
    if (overlap) throw new SettingsError("別の給与と賃金計算期間が重なっています");
    const data = {
      startsOn: toDbDate(startsOn),
      endsOn: toDbDate(endsOn),
      basisDays,
      basisMinutes,
      workMinutes,
    };
    await tx.wagePeriod.upsert({
      where: { employeeId_payMonth: { employeeId, payMonth } },
      create: { ...data, employeeId, payMonth },
      update: data,
    });
    await appendAuditLog(tx, {
      actor,
      action: "wage_period.save",
      entity: "wage_period",
      entityId: employeeId,
      after: { payMonth },
    });
  });
}

async function wageRows(db: Db, employeeId: string, from: YearMonth, to: YearMonth) {
  const range = { gte: from, lte: to };
  const [runs, periods, attendance] = await Promise.all([
    db.payrollRun.findMany({ where: { payMonth: range }, orderBy: { payMonth: "asc" } }),
    db.wagePeriod.findMany({ where: { employeeId, payMonth: range } }),
    db.attendanceSummary.findMany({ where: { employeeId, payMonth: range } }),
  ]);
  const periodByMonth = new Map(periods.map((row) => [row.payMonth, row]));
  const attendanceByMonth = new Map(attendance.map((row) => [row.payMonth, attendanceInput(row)]));
  return runs.flatMap((row) => {
    const run = toStoredRun(row);
    const item = run.items.find(
      (candidate) => candidate.employeeId === employeeId && candidate.kind === "employee",
    );
    if (!item) return [];
    const period = periodByMonth.get(row.payMonth);
    const detail = item.input.breakdown?.attendance ?? attendanceByMonth.get(row.payMonth);
    return [{ run, item, period, detail }];
  });
}

function wageAllowances(item: Awaited<ReturnType<typeof wageRows>>[number]["item"]) {
  return (
    item.input.breakdown?.allowances
      .filter(({ kind }) => kind === "payment")
      .map(({ name, amount }) => `${name} ${amount}`)
      .join(" / ") ?? ""
  );
}

export async function wageCertificateFor(db: Db, employeeId: string, cutoff: CalendarDate) {
  const from = parseYearMonth(addMonthsClamped(cutoff, -24).slice(0, 7));
  const to = parseYearMonth(addMonthsClamped(cutoff, 1).slice(0, 7));
  const raw = await wageRows(db, employeeId, from, to);
  const details = new Map(
    raw.flatMap(({ run, item, detail, period }) => {
      const breakdown = item.input.breakdown;
      if (!breakdown?.wage) return [];
      return [
        [
          run.payMonth,
          {
            base: breakdown.basePay,
            allowances: wageAllowances(item),
            commute: breakdown.commutePay,
            workMinutes: period?.workMinutes ?? detail?.workedMinutes ?? null,
          },
        ] as const,
      ];
    }),
  );
  const confirmed = raw.flatMap(({ run, item, period }) =>
    period
      ? [
          {
            startsOn: fromDbDate(period.startsOn),
            endsOn: fromDbDate(period.endsOn),
            basisDays: period.basisDays,
            basisMinutes: period.basisMinutes,
            payMonth: run.payMonth,
            paymentDate: run.paymentDate,
            wages: item.input.breakdown?.employmentWages ?? item.result.grossPay,
          },
        ]
      : [],
  );
  const selected = wageCertificatePeriods(confirmed, cutoff);
  const unconfirmed = raw.filter(
    ({ period, run }) => !period && run.payMonth <= cutoff.slice(0, 7),
  );
  return { ...selected, unconfirmed, details };
}

export async function workerWageLedger(db: Db, employeeId: string, year: number) {
  const from = parseYearMonth(`${year}-01`);
  const to = parseYearMonth(`${year}-12`);
  const [prior, employee, monthly, bonuses] = await Promise.all([
    loadPriorPay(db, { employeeId, year }),
    db.employee.findUnique({
      where: { payrollReady: true, id: employeeId },
      select: { name: true, kind: true },
    }),
    wageRows(db, employeeId, from, to),
    db.payrollBonusRun.findMany({ where: { payMonth: { gte: from, lte: to } } }),
  ]);
  const salaryRows = await Promise.all(
    monthly.map(async ({ run, item, period, detail }) => {
      const delta = await postedYearEndDelta(db, "monthly", run.row.id, employeeId);
      return {
        kind: "monthly" as const,
        month: run.payMonth,
        date: run.paymentDate,
        type: "給与",
        taxablePay: item.input.taxablePay,
        taxableCommute: item.input.breakdown?.taxableCommute ?? 0n,
        name: item.name,
        from: period ? fromDbDate(period.startsOn) : null,
        through: period ? fromDbDate(period.endsOn) : null,
        basisDays: period?.basisDays ?? null,
        basisMinutes: period?.basisMinutes ?? null,
        workDays: detail?.workedDays ?? detail?.attendedDays ?? null,
        workMinutes:
          period?.workMinutes ??
          (item.input.breakdown?.wage ? (detail?.workedMinutes ?? null) : null),
        suggestedWorkMinutes: detail?.workedMinutes ?? null,
        overtime: detail ? detail.overtimeMinutes + detail.withinMinutes : null,
        holiday: detail?.holidayMinutes ?? null,
        night: detail?.nightMinutes ?? null,
        base: item.input.breakdown?.basePay ?? item.input.taxablePay,
        allowances: wageAllowances(item),
        deductionItems:
          item.input.breakdown?.allowances
            .filter(({ kind }) => kind === "deduction")
            .map(
              ({ name, amount, taxable }) =>
                `${name} ${amount}（${taxable ? "課税支給額から控除" : "非課税控除"}）`,
            )
            .join(" / ") ?? "",
        commute: item.input.breakdown?.commutePay ?? item.input.nonTaxablePay,
        social: item.result.socialInsuranceEmployeeTotal,
        employment: item.result.employmentInsurance?.employee ?? 0n,
        incomeTax: item.result.incomeTaxTotal,
        residentTax: item.result.residentTax,
        gross: item.result.grossPay,
        deduction: item.result.totalDeductions + delta,
        net: item.result.netPay - delta,
        settlement: delta,
      };
    }),
  );
  const bonusRows = await Promise.all(
    bonuses.map(async (row) => {
      const run = toStoredBonusRun(row);
      const item = run.items.find(
        (candidate) => candidate.employeeId === employeeId && candidate.kind === "employee",
      );
      if (!item) return null;
      const delta = await postedYearEndDelta(db, "bonus", run.row.id, employeeId);
      return {
        kind: "bonus" as const,
        month: run.payMonth,
        date: run.paymentDate,
        type: row.title,
        taxablePay: item.result.bonus,
        taxableCommute: 0n,
        name: item.name,
        from: null,
        through: null,
        basisDays: null,
        basisMinutes: null,
        workDays: null,
        workMinutes: null,
        suggestedWorkMinutes: null,
        overtime: null,
        holiday: null,
        night: null,
        base: 0n,
        allowances: `賞与 ${item.result.bonus}`,
        deductionItems: "",
        commute: 0n,
        social: item.result.socialInsurance.employeeTotal,
        employment: item.result.employmentInsurance?.employee ?? 0n,
        incomeTax: item.result.incomeTax,
        residentTax: 0n,
        gross: item.result.bonus,
        deduction: item.result.totalDeductions + delta,
        net: item.result.netPay - delta,
        settlement: delta,
      };
    }),
  );
  const imported = prior
    .filter((p) => !p.fromMonth && employee?.kind === "employee")
    .map((p) => {
      const gross = p.taxablePay + p.nonTaxablePay;
      const deduction = p.socialInsurance + p.employmentInsurance + p.withheld + p.residentTax;
      return {
        kind: p.kind,
        month: p.payMonth,
        date: p.paymentDate,
        type: p.kind === "bonus" ? "導入前 賞与" : "導入前 給与",
        taxablePay: p.taxablePay,
        taxableCommute: 0n,
        name: employee!.name,
        from: p.startsOn,
        through: p.endsOn,
        basisDays: p.basisDays,
        basisMinutes: null,
        workDays: p.workDays,
        workMinutes: p.workMinutes,
        suggestedWorkMinutes: null,
        overtime: p.overtime,
        holiday: p.holiday,
        night: p.night,
        base: 0n,
        allowances:
          p.kind === "bonus"
            ? `賞与 ${p.taxablePay}`
            : `課税支給 ${p.taxablePay} / 非課税支給 ${p.nonTaxablePay}`,
        deductionItems: "",
        commute: 0n,
        social: p.socialInsurance,
        employment: p.employmentInsurance,
        incomeTax: p.withheld,
        residentTax: p.residentTax,
        gross,
        deduction,
        net: gross - deduction,
        settlement: 0n,
        prior: true,
      };
    });
  const rows = [...salaryRows, ...bonusRows.filter((row) => row !== null), ...imported].sort(
    (a, b) => a.date.localeCompare(b.date),
  );
  return {
    rows,
    totals: rows.reduce(
      (sum, row) => ({
        gross: sum.gross + row.gross,
        deduction: sum.deduction + row.deduction,
        net: sum.net + row.net,
      }),
      { gross: 0n, deduction: 0n, net: 0n },
    ),
  };
}
