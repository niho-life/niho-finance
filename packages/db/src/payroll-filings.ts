import { attendanceInput } from "./attendance";
import { loadPriorPay } from "./prior-pay";
import { dateParts, lastDayOfMonth, type Money } from "@niho-finance/ledger";
import {
  filingGrade,
  findEmploymentInsuranceTable,
  PayrollTableMissingError,
  payRevisionCandidate,
  shiftYearMonth,
  yearMonthParts,
  type MonthlyRemuneration,
  type PayrollRunItem,
  type YearMonth,
} from "@niho-finance/payroll";
import type { ActionItem } from "./action-center";
import type { Db } from "./audit";
import { fromDbDate, todayInJapan } from "./dates";
import { employeeCoverage, loadRuns, toEmployeeRecord, type StoredRun } from "./payroll";
import { getPayrollSettings } from "./payroll-settings";
import { toStoredBonusRun } from "./payroll-yearend";

type Basis = { month: YearMonth; employeeId: string; input: MonthlyRemuneration };

async function activeRuns(db: Db, runs: readonly StoredRun[]) {
  const entries = await db.journalEntry.findMany({
    where: { id: { in: runs.map(({ row }) => row.payEntryId) }, status: "posted" },
    select: { id: true },
  });
  const posted = new Set(entries.map(({ id }) => id));
  return runs.filter(({ row }) => posted.has(row.payEntryId));
}

export async function filingRemuneration(
  db: Db,
  monthly: readonly { payMonth: YearMonth; items: PayrollRunItem[] }[],
) {
  const [attendance, employees] = await Promise.all([
    db.attendanceSummary.findMany({
      where: { payMonth: { in: monthly.map(({ payMonth }) => payMonth) } },
    }),
    db.employee.findMany({ include: { profile: { select: { employmentType: true } } } }),
  ]);
  const daysOf = new Map(
    attendance.map((row) => [`${row.payMonth}:${row.employeeId}`, attendanceInput(row)]),
  );
  const typeOf = new Map(employees.map(({ id, profile }) => [id, profile?.employmentType ?? null]));
  const employeeOf = new Map(employees.map((row) => [row.id, toEmployeeRecord(row)]));
  const basis: Basis[] = [];
  for (const { payMonth: month, items } of monthly) {
    const { year, month: number } = yearMonthParts(month);
    const calendarDays = dateParts(lastDayOfMonth(year, number)).day;
    for (const { employeeId, kind, input } of items) {
      const employee = employeeOf.get(employeeId);
      if (!employee) continue;
      const coverage = employeeCoverage(employee, month);
      if (!coverage.health && !coverage.pension) continue;
      const summary = daysOf.get(`${month}:${employeeId}`);
      const type = typeOf.get(employeeId);
      const prorated = Boolean(
        input.breakdown && input.breakdown.proration.days < input.breakdown.proration.total,
      );
      // An attendance count alone cannot distinguish paid leave or the denominator for salary.
      const baseDays =
        ((!input.breakdown?.wage && type === "permanent" && summary?.absentDays === 0) ||
          kind === "officer") &&
        !prorated
          ? calendarDays
          : null;
      basis.push({
        month,
        employeeId,
        input: {
          month,
          baseDays,
          prorated,
          total: input.breakdown?.socialRemuneration ?? input.taxablePay + input.nonTaxablePay,
          fixed: input.breakdown?.fixedRemuneration ?? null,
          health: coverage.health ? input.standardRemuneration.health : 0n,
          pension: coverage.pension ? input.standardRemuneration.pension : 0n,
        },
      });
    }
  }
  return basis;
}

export async function payrollRevisionCandidates(
  db: Db,
  month: YearMonth,
  runs: readonly StoredRun[],
  draft?: PayrollRunItem[],
) {
  const { kenpoPrefecture } = await getPayrollSettings(db);
  const posted = await activeRuns(
    db,
    runs.filter(({ payMonth }) => payMonth >= shiftYearMonth(month, -3) && payMonth <= month),
  );
  const basis = await filingRemuneration(
    db,
    draft ? [...posted, { payMonth: month, items: draft }] : posted,
  );
  const prior = await loadPriorPay(db, { month: shiftYearMonth(month, -3) });
  const names = new Map(
    (draft ?? posted.find(({ payMonth }) => payMonth === month)?.items ?? []).map(
      ({ employeeId, name }) => [employeeId, name],
    ),
  );
  return [...names].flatMap(([employeeId, name]) => {
    const rows = basis.filter((row) => row.employeeId === employeeId).map(({ input }) => input);
    const previous = prior.find(
      (p) => p.employeeId === employeeId && p.kind === "monthly" && !p.fromMonth,
    );
    const imported =
      previous &&
      previous.fixedPay !== null &&
      (previous.healthSmr || previous.pensionSmr) &&
      !rows.some((row) => row.month === previous.payMonth);
    if (imported)
      rows.push({
        month: previous.payMonth,
        baseDays: previous.basisDays,
        prorated: false,
        total: previous.taxablePay + previous.nonTaxablePay,
        fixed: previous.fixedPay,
        health: previous.healthSmr ?? 0n,
        pension: previous.pensionSmr ?? 0n,
      });
    const found = payRevisionCandidate(month, rows, kenpoPrefecture);
    return found ? [{ employeeId, name, ...found, prior: Boolean(imported) }] : [];
  });
}

export async function loadPayrollFilings(db: Db, year: number) {
  const settings = await getPayrollSettings(db);
  const all = await activeRuns(db, await loadRuns(db));
  const april = `${year}-04`;
  const june = `${year}-06`;
  const september = `${year}-09` as YearMonth;
  const target = all.filter(({ payMonth }) => payMonth >= april && payMonth <= june);
  const basis = await filingRemuneration(db, target);
  const employees = await db.employee.findMany({
    where: { socialInsured: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      healthSmr: true,
      pensionSmr: true,
      insuredFrom: true,
      leftOn: true,
    },
  });
  const review = employees
    .filter(
      ({ id, insuredFrom, leftOn }) =>
        insuredFrom &&
        fromDbDate(insuredFrom) < `${year}-06-01` &&
        (!leftOn || fromDbDate(leftOn) >= `${year}-07-01`) &&
        basis.some(({ employeeId }) => employeeId === id),
    )
    .map((employee) => {
      const months = basis
        .filter(({ employeeId }) => employeeId === employee.id)
        .map(({ input }) => input);
      const usable = months.filter(
        ({ baseDays, prorated }) => !prorated && (baseDays === null || baseDays >= 17),
      );
      const average = usable.length
        ? usable.reduce((sum, { total }) => sum + total, 0n) / BigInt(usable.length)
        : null;
      const current = months.at(-1);
      return {
        name: employee.name,
        employeeId: employee.id,
        average,
        months,
        currentHealth: current?.health ?? employee.healthSmr,
        currentPension: current?.pension ?? employee.pensionSmr,
        grade: average === null ? null : filingGrade(september, average, settings.kenpoPrefecture),
        baseDaysMissing: months.some(({ baseDays }) => baseDays === null),
      };
    });
  const applied = await db.employeeStandardRemuneration.findMany({
    where: { effectiveMonth: september },
    select: { employeeId: true, health: true, pension: true },
  });
  const appliedById = new Map(applied.map((row) => [row.employeeId, row]));
  const revisionRows = (
    await Promise.all(
      all
        .filter(({ payMonth }) => payMonth.startsWith(`${year}-`))
        .map(async ({ payMonth }) => ({
          payMonth,
          candidates: await payrollRevisionCandidates(db, payMonth, all),
        })),
    )
  ).filter(({ candidates }) => candidates.length > 0);
  const revisionEmployeeIds = [
    ...new Set(
      revisionRows.flatMap(({ candidates }) => candidates.map(({ employeeId }) => employeeId)),
    ),
  ];
  const revisionMonths = [
    ...new Set(
      revisionRows.flatMap(({ candidates }) => candidates.map(({ effective }) => effective)),
    ),
  ];
  const appliedRevisions =
    revisionEmployeeIds.length && revisionMonths.length
      ? await db.employeeStandardRemuneration.findMany({
          where: {
            employeeId: { in: revisionEmployeeIds },
            effectiveMonth: { in: revisionMonths },
          },
          select: { employeeId: true, effectiveMonth: true, health: true, pension: true },
        })
      : [];
  const appliedRevisionByKey = new Map(
    appliedRevisions.map((row) => [`${row.employeeId}:${row.effectiveMonth}`, row]),
  );
  const revisionRowsWithApplied = revisionRows.map(({ payMonth, candidates }) => ({
    payMonth,
    candidates: candidates.map((candidate) => {
      const grade = candidate.computed;
      const applied = appliedRevisionByKey.get(`${candidate.employeeId}:${candidate.effective}`);
      return {
        ...candidate,
        applied: Boolean(
          grade && applied?.health === grade.health.smr && applied.pension === grade.pension.smr,
        ),
      };
    }),
  }));
  const start = `${year - 1}-04`;
  const end = `${year}-03`;
  const bonuses = await db.payrollBonusRun.findMany({
    where: { payMonth: { gte: start, lte: end } },
  });
  const entries = await db.journalEntry.findMany({
    where: { id: { in: bonuses.map(({ payEntryId }) => payEntryId) }, status: "posted" },
    select: { id: true },
  });
  const allowed = new Set(entries.map(({ id }) => id));
  const labor = new Map<string, { name: string; pay: Money; employment: Money }>();
  function include(id: string, name: string, amount: Money, employment: boolean) {
    const row = labor.get(id) ?? { name, pay: 0n, employment: 0n };
    row.pay += amount;
    if (employment) row.employment += amount;
    labor.set(id, row);
  }
  for (const run of all.filter(({ payMonth }) => start <= payMonth && payMonth <= end)) {
    for (const { employeeId, name, input, kind } of run.items) {
      if (kind === "officer") continue;
      include(
        employeeId,
        name,
        input.breakdown?.employmentWages ?? input.taxablePay + input.nonTaxablePay,
        input.coverage.employment,
      );
    }
  }
  for (const stored of bonuses.filter(({ payEntryId }) => allowed.has(payEntryId))) {
    for (const { employeeId, name, input, kind } of toStoredBonusRun(stored).items) {
      if (kind === "employee") include(employeeId, name, input.bonus, input.coverage.employment);
    }
  }
  let employmentTable = null;
  if (settings.employmentInsuranceBusiness) {
    try {
      employmentTable = findEmploymentInsuranceTable(
        start as YearMonth,
        settings.employmentInsuranceBusiness,
      );
    } catch (error) {
      if (!(error instanceof PayrollTableMissingError)) throw error;
    }
  }
  return {
    settings,
    employmentTable,
    juneReady: target.some(({ payMonth }) => payMonth === june),
    review,
    appliedById,
    revisionRows: revisionRowsWithApplied,
    labor: [...labor.values()].sort((a, b) => a.name.localeCompare(b.name, "ja")),
  };
}

export async function payrollRevisionActionItems(
  db: Db,
  today = todayInJapan(),
): Promise<ActionItem[]> {
  const month = today.slice(0, 7) as YearMonth;
  const runs = await loadRuns(db);
  const current = [...runs].reverse().find(({ payMonth }) => payMonth <= month);
  if (!current || current.payMonth < shiftYearMonth(month, -1)) return [];
  const candidates = await payrollRevisionCandidates(db, current.payMonth, runs);
  return candidates.length
    ? [
        {
          key: `payroll_revision:${current.payMonth}`,
          date: current.paymentDate,
          kind: "problem",
          category: "payment",
          title: `月額変更の候補 ${candidates.length} 人`,
          status: "3か月目の給与支払後、速やかに提出",
          label: "候補を確かめる",
          href: `/payroll/annual/filings?year=${current.payMonth.slice(0, 4)}`,
        },
      ]
    : [];
}
