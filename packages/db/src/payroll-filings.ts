import {
  assessRemuneration,
  assessmentExclusion,
  filingGrade,
  joinedPartway,
  payRevisionCandidate,
  paymentBasisDays,
  periodCalendarDays,
  shiftYearMonth,
  yearMonthOf,
  yearMonthParts,
  type MonthlyRemuneration,
  type PayrollRunItem,
  type YearMonth,
} from "@niho-finance/payroll";
import { lastDayOfMonth, type CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import type { ActionItem } from "./action-center";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { employeeCoverage, loadRuns, toEmployeeRecord, type StoredRun } from "./payroll";
import { getPayrollSettings } from "./payroll-settings-read";
import { loadPriorPay, type PriorPayment } from "./prior-pay";
import { idField } from "./schemas/fields";
import { yearMonthField } from "./schemas/payroll";
import { lockSettings, runInTransaction } from "./transaction";

type Basis = { month: YearMonth; employeeId: string; input: MonthlyRemuneration };

export async function activeRuns(db: Db, runs: readonly StoredRun[]) {
  const entries = await db.journalEntry.findMany({
    where: { id: { in: runs.map(({ row }) => row.payEntryId) }, status: "posted" },
    select: { id: true },
  });
  const posted = new Set(entries.map(({ id }) => id));
  return runs.filter(({ row }) => posted.has(row.payEntryId));
}

const lastDayOf = (value: YearMonth) => {
  const { year, month } = yearMonthParts(value);
  return lastDayOfMonth(year, month);
};

/** Months paid before the app count too: they carry their own days. */
export async function filingRemuneration(
  db: Db,
  monthly: readonly {
    payMonth: YearMonth;
    items: PayrollRunItem[];
    row?: Pick<StoredRun["row"], "wageCutoffDate">;
  }[],
  prior: readonly PriorPayment[] = [],
  history: readonly PriorPayment[] = prior,
) {
  const payMonth = { in: [...monthly, ...prior].map((row) => row.payMonth) };
  const [corrections, periods, employees] = await Promise.all([
    db.assessmentDays.findMany({ where: { payMonth } }),
    db.wagePeriod.findMany({ where: { payMonth } }),
    db.employee.findMany({ where: { payrollReady: true } }),
  ]);
  const key = (row: { payMonth: string; employeeId: string }) =>
    `${row.payMonth}:${row.employeeId}`;
  const corrected = new Map(corrections.filter((row) => !row.unpaid).map((row) => [key(row), row]));
  const periodOf = new Map(periods.map((row) => [key(row), row]));
  const paidIn = new Set(
    history
      .filter((row) => row.kind === "monthly" && row.taxablePay + row.nonTaxablePay > 0n)
      .map(key),
  );
  const joined = (
    {
      id: employeeId,
      hiredOn,
      insuredFrom,
    }: { id: string; hiredOn: CalendarDate | null; insuredFrom: CalendarDate | null },
    month: YearMonth,
    cutoff: CalendarDate | null,
  ) => {
    const from = hiredOn ?? insuredFrom;
    if (from === null || !joinedPartway(from, month, cutoff)) return false;
    // Without the period two months are possible: paid the month before, that was the first one.
    return cutoff !== null || !paidIn.has(key({ payMonth: shiftYearMonth(month, -1), employeeId }));
  };
  const employeeOf = new Map(employees.map((row) => [row.id, toEmployeeRecord(row)]));
  const basis: Basis[] = [];
  for (const { payMonth: month, items, row } of monthly) {
    const closing = fromDbDateOrNull(row?.wageCutoffDate ?? null);
    const calendarDays = periodCalendarDays(closing ?? lastDayOf(month));
    for (const { employeeId, kind, input } of items) {
      const employee = employeeOf.get(employeeId);
      if (!employee) continue;
      const coverage = employeeCoverage(employee, month);
      if (!coverage.health && !coverage.pension) continue;
      const { breakdown } = input;
      const id = key({ payMonth: month, employeeId });
      const answer = corrected.get(id);
      const period = periodOf.get(id);
      const payType = breakdown?.wage?.payType ?? "monthly";
      const total = breakdown?.socialRemuneration ?? input.taxablePay + input.nonTaxablePay;
      const partway = joined(employee, month, period ? fromDbDate(period.endsOn) : closing);
      basis.push({
        month,
        employeeId,
        input: {
          month,
          baseDays:
            answer?.days.toNumber() ??
            (total === 0n ? 0 : null) ??
            period?.basisDays ??
            (breakdown || kind === "officer"
              ? paymentBasisDays(payType, calendarDays, breakdown?.attendance)
              : null),
          shortTime: input.shortTime ?? employee.shortTime,
          corrected: Boolean(answer),
          suggestedDays: breakdown?.wage ? undefined : calendarDays,
          ...(breakdown
            ? {
                prorated:
                  breakdown.proration.days < breakdown.proration.total ||
                  (payType !== "monthly" && partway),
              }
            : { prorated: partway ? (answer?.prorated ?? null) : false, joined: partway }),
          total,
          fixed: breakdown?.fixedRemuneration ?? null,
          health: coverage.health ? input.standardRemuneration.health : 0n,
          pension: coverage.pension ? input.standardRemuneration.pension : 0n,
        },
      });
    }
  }
  const paid = new Set(basis.map(({ month, employeeId }) => key({ payMonth: month, employeeId })));
  for (const row of prior) {
    const id = key(row);
    const employee = employeeOf.get(row.employeeId);
    // A sum of several months has no monthly amount to average.
    if (!employee || row.kind !== "monthly" || row.fromMonth || paid.has(id)) continue;
    const coverage = employeeCoverage(employee, row.payMonth);
    if (!coverage.health && !coverage.pension) continue;
    const answer = corrected.get(id);
    const total = row.taxablePay + row.nonTaxablePay;
    const partway = joined(employee, row.payMonth, row.endsOn);
    basis.push({
      month: row.payMonth,
      employeeId: row.employeeId,
      input: {
        month: row.payMonth,
        baseDays: answer?.days.toNumber() ?? (total === 0n ? 0 : row.basisDays),
        shortTime: employee.shortTime,
        corrected: Boolean(answer),
        suggestedDays:
          employee.payType === "monthly"
            ? periodCalendarDays(row.endsOn ?? lastDayOf(row.payMonth))
            : undefined,
        prorated: partway ? (answer?.prorated ?? null) : false,
        joined: partway,
        total,
        fixed: row.fixedPay,
        health: coverage.health ? (row.healthSmr ?? employee.healthSmr ?? 0n) : 0n,
        pension: coverage.pension ? (row.pensionSmr ?? employee.pensionSmr ?? 0n) : 0n,
      },
    });
  }
  return basis;
}

async function remunerationBetween(
  db: Db,
  runs: readonly StoredRun[],
  from: YearMonth,
  to: YearMonth,
  draft?: { payMonth: YearMonth; items: PayrollRunItem[] },
) {
  const within = ({ payMonth }: { payMonth: YearMonth }) => payMonth >= from && payMonth <= to;
  const posted = await activeRuns(db, runs.filter(within));
  const history = await loadPriorPay(db);
  const prior = history.filter(within);
  return {
    posted,
    prior,
    basis: await filingRemuneration(db, draft ? [...posted, draft] : posted, prior, history),
  };
}

export async function payrollRevisionCandidates(
  db: Db,
  month: YearMonth,
  runs: readonly StoredRun[],
  draft?: PayrollRunItem[],
) {
  const { kenpoPrefecture } = await getPayrollSettings(db);
  const { posted, prior, basis } = await remunerationBetween(
    db,
    runs,
    shiftYearMonth(month, -3),
    month,
    draft && { payMonth: month, items: draft },
  );
  const names = new Map(
    (draft ?? posted.find(({ payMonth }) => payMonth === month)?.items ?? []).map(
      ({ employeeId, name }) => [employeeId, name],
    ),
  );
  const before = draft
    ? []
    : prior.filter((row) => row.payMonth === month && !names.has(row.employeeId));
  for (const row of await db.employee.findMany({
    where: { payrollReady: true, id: { in: before.map(({ employeeId }) => employeeId) } },
    select: { id: true, name: true },
  }))
    names.set(row.id, row.name);
  return [...names].flatMap(([employeeId, name]) => {
    const rows = basis.filter((row) => row.employeeId === employeeId).map(({ input }) => input);
    const found = payRevisionCandidate(month, rows, kenpoPrefecture);
    return found
      ? [{ employeeId, name, ...found, prior: prior.some((row) => row.employeeId === employeeId) }]
      : [];
  });
}

export async function loadPayrollFilings(db: Db, year: number, today = todayInJapan()) {
  const settings = await getPayrollSettings(db);
  const all = await activeRuns(db, await loadRuns(db));
  const quarter = [4, 5, 6].map((month) => `${year}-0${month}` as YearMonth);
  const september = `${year}-09` as YearMonth;
  const { posted, basis } = await remunerationBetween(db, all, quarter[0]!, quarter[2]!);
  const unpaid = new Set(
    (await db.assessmentDays.findMany({ where: { unpaid: true, payMonth: { in: quarter } } })).map(
      (row) => `${row.payMonth}:${row.employeeId}`,
    ),
  );
  // Until June is paid the gaps are only months to come. A June without any payment is over at its
  // end, or once someone said so.
  const juneReady =
    today > `${year}-06-30` ||
    basis.some(({ month }) => month === quarter[2]) ||
    [...unpaid].some((key) => key.startsWith(`${quarter[2]}:`));
  const employees = await db.employee.findMany({
    where: {
      payrollReady: true,
      socialInsured: true,
      insuredFrom: { lte: toDbDate(`${year}-07-01` as CalendarDate) },
      OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(`${year}-04-01` as CalendarDate) } }],
    },
    orderBy: { name: "asc" },
    include: {
      revisionNotices: { where: { year } },
      standardRemunerations: {
        where: { effectiveMonth: { in: [`${year}-07`, `${year}-08`] } },
        orderBy: { effectiveMonth: "asc" },
      },
    },
  });
  const applied = await db.employeeStandardRemuneration.findMany({
    where: { effectiveMonth: september },
    select: { employeeId: true, health: true, pension: true },
  });
  const appliedById = new Map(applied.map((row) => [row.employeeId, row]));
  const paidIn = new Set(
    all.flatMap(({ payMonth, items }) => items.map((item) => `${payMonth}:${item.employeeId}`)),
  );
  const registered = new Map(
    (
      await db.employee.findMany({
        where: { payrollReady: true },
        select: { id: true, healthSmr: true, pensionSmr: true },
      })
    ).map((row) => [row.id, row]),
  );
  const paidMonths = new Set(
    [...all, ...(await loadPriorPay(db)).filter(({ kind }) => kind === "monthly")]
      .map(({ payMonth }) => payMonth)
      .filter((month) => month.startsWith(`${year}-`)),
  );
  const revisionRows = (
    await Promise.all(
      [...paidMonths].sort().map(async (payMonth) => ({
        payMonth,
        candidates: (await payrollRevisionCandidates(db, payMonth, all)).filter((candidate) => {
          // Changed before the app came into use: the register may have the result already.
          const row = registered.get(candidate.employeeId);
          return (
            paidIn.has(`${payMonth}:${candidate.employeeId}`) ||
            (row?.healthSmr ?? candidate.computed.health.smr) !== candidate.computed.health.smr ||
            (row?.pensionSmr ?? candidate.computed.pension.smr) !== candidate.computed.pension.smr
          );
        }),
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
          !candidate.baseDaysMissing &&
          grade &&
          applied?.health === grade.health.smr &&
          applied.pension === grade.pension.smr,
        ),
      };
    }),
  }));
  const excluded: { employeeId: string; name: string; reason: string; notice: number | null }[] =
    [];
  const review = employees.flatMap((employee) => {
    const { id: employeeId, name, leftOn } = employee;
    const insuredFrom = fromDbDate(employee.insuredFrom!);
    const notice = employee.revisionNotices[0]?.month ?? null;
    const revised = employee.standardRemunerations[0]?.effectiveMonth;
    const reason = assessmentExclusion(
      year,
      insuredFrom,
      leftOn && fromDbDate(leftOn),
      revised ? Number(revised.slice(5)) : null,
      notice,
    );
    if (reason) {
      excluded.push({ employeeId, name, reason, notice: reason.includes("申出") ? notice : null });
      return [];
    }
    const recorded = basis
      .filter((row) => row.employeeId === employeeId)
      .map(({ input }) => input)
      .sort((a, b) => a.month.localeCompare(b.month));
    const joinedOn = employee.hiredOn ? fromDbDate(employee.hiredOn) : insuredFrom;
    const absent = quarter.filter((month) => {
      if (month < yearMonthOf(insuredFrom) || recorded.some((row) => row.month === month))
        return false;
      const run = posted.find(({ payMonth }) => payMonth === month);
      // Joined after the closing day: that month had nothing to pay.
      return !run || (fromDbDateOrNull(run.row.wageCutoffDate) ?? run.paymentDate) >= joinedOn;
    });
    // A month without a record is a gap until someone says that nothing was paid.
    const unrecorded = absent.filter((month) => !unpaid.has(`${month}:${employeeId}`));
    const months = [
      ...recorded,
      ...absent
        .filter((month) => !unrecorded.includes(month))
        .map((month): MonthlyRemuneration => ({
          month,
          fixed: null,
          total: 0n,
          baseDays: 0,
          health: 0n,
          pension: 0n,
          prorated: false,
          corrected: true,
        })),
    ].sort((a, b) => a.month.localeCompare(b.month));
    const assessment = assessRemuneration(recorded);
    const average = unrecorded.length ? null : assessment.average;
    const previous = !unrecorded.length && assessment.previous;
    // On leave without pay the filing still goes out, with the amounts on the register.
    const current = recorded.at(-1);
    const coverage = employeeCoverage(toEmployeeRecord(employee), quarter[2]!);
    const currentHealth = current?.health ?? (coverage.health ? (employee.healthSmr ?? 0n) : 0n);
    const currentPension =
      current?.pension ?? (coverage.pension ? (employee.pensionSmr ?? 0n) : 0n);
    if (currentHealth === 0n && currentPension === 0n) return [];
    const grade =
      average === null ? null : filingGrade(september, average, settings.kenpoPrefecture);
    const next = (before: bigint, computed: bigint | undefined) =>
      before === 0n ? null : previous ? before : (computed ?? null);
    return [
      {
        employeeId,
        name,
        months,
        used: assessment.used,
        baseDaysMissing: assessment.baseDaysMissing,
        unrecorded,
        average,
        previous,
        currentHealth,
        currentPension,
        grade,
        health: next(currentHealth, grade?.health.smr),
        pension: next(currentPension, grade?.pension.smr),
      },
    ];
  });
  return {
    settings,
    juneReady,
    /** Every person's average is settled, so the filing can leave the app. */
    complete: juneReady && review.every((row) => !row.baseDaysMissing && !row.unrecorded.length),
    review,
    excluded,
    appliedById,
    revisionRows: revisionRowsWithApplied,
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

const correctionSchema = z.object({
  employeeId: idField("従業員"),
  payMonth: yearMonthField("支給月"),
  days: z.number().min(0).max(31).multipleOf(0.5),
  prorated: z.boolean().optional(),
  unpaid: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
});

export async function saveAssessmentDays(db: Db, input: unknown, options: { actor: string }) {
  const corrections = z
    .array(correctionSchema)
    .min(1)
    .max(3)
    .parse(Array.isArray(input) ? input : [input]);
  const { employeeId } = corrections[0]!;
  const payMonths = new Set(corrections.map(({ payMonth }) => payMonth));
  if (
    payMonths.size !== corrections.length ||
    corrections.some((row) => row.employeeId !== employeeId)
  )
    throw new SettingsError("対象者と支給月を確認してください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const sorted = [...payMonths].sort();
    const { basis } = await remunerationBetween(tx, await loadRuns(tx), sorted[0]!, sorted.at(-1)!);
    for (const { payMonth, reason, ...correction } of corrections) {
      const row = basis.find((item) => item.employeeId === employeeId && item.month === payMonth);
      const unpaid = correction.unpaid ?? false;
      if (unpaid) {
        if (row) throw new SettingsError("支給の記録があります。画面を読み込み直してください");
        if (
          !(await tx.employee.count({
            where: { payrollReady: true, id: employeeId, socialInsured: true },
          }))
        )
          throw new SettingsError("社会保険の対象者を確認してください");
      } else if (!row) throw new SettingsError("支給の記録がありません");
      const days = unpaid ? 0 : correction.days;
      const prorated = row?.input.joined ? (correction.prorated ?? null) : null;
      const key = { employeeId, payMonth };
      const before = await tx.assessmentDays.findUnique({ where: { employeeId_payMonth: key } });
      if (
        before &&
        before.days.toNumber() === days &&
        before.prorated === prorated &&
        before.unpaid === unpaid
      )
        continue;
      await tx.assessmentDays.upsert({
        where: { employeeId_payMonth: key },
        create: { ...key, days, prorated, unpaid },
        update: { days, prorated, unpaid },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        entity: "employee",
        entityId: employeeId,
        action: "employee.assessment_days",
        before: {
          payMonth,
          days: row?.input.baseDays ?? null,
          prorated: before?.prorated ?? null,
          unpaid: before?.unpaid ?? false,
        },
        after: { payMonth, days, prorated, unpaid },
        reason: reason || null,
      });
    }
  });
}

export async function saveRevisionNotice(db: Db, input: unknown, options: { actor: string }) {
  const { employeeId, year, month } = z
    .object({
      employeeId: idField("従業員"),
      year: z.number().int().min(2000).max(9998),
      month: z.union([z.literal(8), z.literal(9), z.null()]),
    })
    .parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findFirst({
      where: { payrollReady: true, id: employeeId, socialInsured: true },
    });
    if (!employee) throw new SettingsError("社会保険の対象者を確認してください");
    const key = { employeeId, year };
    const before = await tx.revisionNotice.findUnique({ where: { employeeId_year: key } });
    if ((before?.month ?? null) === month) return;
    await tx.revisionNotice.upsert({
      where: { employeeId_year: key },
      create: { ...key, month },
      update: { month },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "employee",
      entityId: employeeId,
      action: "employee.revision_notice",
      before,
      after: { year, month },
    });
  });
}
