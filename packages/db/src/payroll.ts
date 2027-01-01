/**
 * 給与 (22-payroll §5–§7): 従業員, the pay run (計算 → 確定), its payslips and the payment schedule.
 *
 * - The calculation, the journal lines, the deadlines and the scheduled amounts are pure functions
 *   of `@niho-finance/payroll`; this layer reads the master data, looks the accounts up by code and
 *   posts through the same path as 取引 (fiscal-year lock, `buildVoucherEntry`, the ledger rules,
 *   `postJournalEntryInTransaction` with `sourceKind = payroll`).
 * - Employee master data (標準報酬月額, coverage, tax column, dependents, birth date, kind) is read
 *   from the database at preview and at confirmation; the client only sends the month's amounts.
 * - A confirmed run is append-only (DB trigger). Scheduled amounts are derived from the confirmed
 *   runs, never stored (§7.2).
 */
import { createHash } from "node:crypto";
import {
  buildVoucherEntry,
  CORPORATE_SEGMENT_CODE,
  dateParts,
  displayDate,
  findTemplateAccount,
  formatYen,
  INPUT_TAX_ACCOUNT_CODE,
  lastDayOfMonth,
  LedgerValidationError,
  splitTaxInclusive,
  validateEntry,
  entryPeriodErrors,
  type AccountKind,
  type CalendarDate,
  type JournalEntryInput,
  type LedgerError,
  type Money,
  type Side,
  type TaxRateRule,
  type VoucherLineInput,
} from "@niho-finance/ledger";
import {
  buildPaymentEntry,
  buildPayrollEntries,
  calculatePayroll,
  compareYearMonths,
  coverageByAge,
  monthlyPayStatus,
  finalPayExtraPremiumMonth,
  findKenpoTable,
  findWithholdingTable,
  findEmploymentInsuranceTable,
  findPensionTable,
  findTableById,
  findAttendancePremiumTable,
  nextWageCutoffDate,
  wageCutoffForPayment,
  hireFilingSlots,
  isTableEffective,
  leaveFilingSlots,
  leaveBalance,
  leaveDayMinutes,
  parseBonusRunItems,
  parsePayrollRunItems,
  parsePayrollTableIds,
  paymentCategoryOfRuleKey,
  PAYROLL_ACCOUNT_CODES,
  summarizeRetirement,
  withholdingSlot,
  PAYROLL_PAYMENT_CATEGORIES,
  PAYROLL_PAYMENT_CATEGORY_LABELS,
  PAYROLL_RULE_KEY_PREFIX,
  PAYROLL_SUB_ACCOUNTS,
  payrollInputOf,
  prorationFor,
  shiftYearMonth,
  PayrollInputError,
  PayrollTableMissingError,
  pinnedTables,
  parseYearMonth,
  premiumDueForMonth,
  PREMIUM_TIMING_LABELS,
  premiumMonthFor,
  runPaymentSlots,
  scheduleAmount,
  scheduledPayments,
  serializePayrollRunItems,
  serializePayrollTableIds,
  summarizeBonusRun,
  summarizePayrollRun,
  summarizeYearEndSettlement,
  tableIdsOf,
  tableRef,
  yearMonthLabel,
  yearMonthOf,
  yearMonthParts,
  type LeaveFilingSlot,
  type PaymentAmount,
  type PayrollCoverage,
  type PayrollEntryPlan,
  type PayrollInputIssue,
  type PayrollPaymentCategory,
  type PayrollRunItem,
  type PayrollRunItemInput,
  type PayrollRunSummary,
  type PayrollScheduleSlotRef,
  type PayrollTableIds,
  type PayrollTables,
  type PremiumTiming,
  type ScheduledPayment,
  type SocialInsuranceAggregate,
  type TableRef,
  type TaxColumn,
  type WorkerKind,
  type YearMonth,
  coverageAfterLeave,
  monthlyLeaveExemption,
  type InsuranceAbsence,
} from "@niho-finance/payroll";
import type { CalendarItem, FiscalYear, PayrollRun, Prisma } from "./prisma";
import { leaveRecordsByEmployee } from "./paid-leave-records";
import { attendanceInput } from "./attendance";
import { payrollClosings } from "./attendance-closing";
import { payForRow } from "./payroll-wage";
import {
  calculatedAmounts,
  employeeOrder,
  toEmployeeRecord,
  employeeData,
  type EmployeeRecord,
} from "./payroll-employee";
export {
  employeeOrder,
  toEmployeeRecord,
  listEmployees,
  type EmployeeRecord,
} from "./payroll-employee";
import { appendAuditLog, type Db } from "./audit";
import { syncInitialLaborFilings } from "./labor-insurance";
import { fromDbDate, fromDbDateOrNull, todayInJapan, toDbDate } from "./dates";
import {
  loadTaxRules,
  lockFiscalYearOn,
  voidJournalEntryWithOpenDate,
  type EntryRef,
} from "./entries";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import { postJournalEntryInTransaction, type ActorOptions } from "./journal";
import { reopenWalletTransaction, settleWalletTransactionWithEntry } from "./statements";
import { officerAmountsAt, syncOfficerDeadlines } from "./officer-pay";
import { postedYearEndDelta } from "./year-end-self-service";
import { toStoredBonusRun } from "./payroll-yearend";
import { payrollRevisionCandidates } from "./payroll-filings";
import { absencesByEmployee } from "./payroll-absences";
import { syncSeparationReminder } from "./labor-registers";
import { getPayrollSettings } from "./payroll-settings-read";
import {
  listPayrollAllowances,
  requireInsuranceSettings,
  checkPreviewInsurance,
} from "./payroll-settings";
import { advanceOpenResidentTaxDeadline, residentTaxDefaults } from "./resident-tax";
import { toFiscalYearContext } from "./fiscal-year-read";
import {
  activeToggleSchema,
  employeeCreateSchema,
  employeeUpdateSchema,
  payrollPaymentSchema,
  payrollRunSchema,
  payrollRunPreviewSchema,
  type ParsedPayrollPreview,
  type ActiveToggleInput,
  type EmployeeCreateInput,
  type EmployeeUpdateInput,
  type ParsedEmployeeInput,
  type ParsedPayrollPayment,
  type ParsedPayrollRun,
  type PayrollPaymentInput,
  type PayrollRunInput,
} from "./schemas";
import { createSubAccount, setSubAccountActive } from "./settings";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { assertAfterPriorPay, lockPayrollEmployees } from "./prior-pay";
import { setUserEmployeeLink } from "./users";
import { effectiveTerms, settingsOf } from "./workdays";

export interface PayrollWriteOptions extends ActorOptions {
  standardRemunerationMonth?: string;
  /** 今日 (JST) for the 標準報酬月額 check; defaults to the clock. */
  today?: CalendarDate;
}

// ---------------------------------------------------------------------------------------------
// 従業員 (§5.1・§6.2)
// ---------------------------------------------------------------------------------------------

export const EMPLOYEE_WARNING_CODES = [
  "OFFICER_ZERO_PAY_INSURED",
  "OFFICER_PAID_NOT_INSURED",
  "OFFICER_PAY_CHANGED_LATE",
  "LEAVE_PREMIUM_NOT_DEDUCTED",
] as const;
export type EmployeeWarningCode = (typeof EMPLOYEE_WARNING_CODES)[number];

/** A warning shown after saving (保存は止めない, 22-payroll §6.2). */
export interface EmployeeWarning {
  code: EmployeeWarningCode;
  message: string;
}

/** A filing deadline that setting the 退職日 put on the calendar (§12.3・§12.4). */
export interface LeaveFilingRow {
  id: string;
  ruleKey: string;
  title: string;
  dueDate: CalendarDate;
  /** `created` now, its date `moved` with the 退職日, `kept` as it was, or `completed` already. */
  state: "created" | "moved" | "kept" | "completed";
}

export interface EmployeeWriteResult {
  employee: EmployeeRecord;
  warnings: EmployeeWarning[];
  /** The 退職 filings when the 退職日 was set or changed (empty otherwise). */
  leaveFilings: LeaveFilingRow[];
}

/**
 * The 標準報酬月額 must be a grade amount of the kenpo / pension table in force this month, when
 * such a table is registered (the run checks again against the premium month's table).
 */
async function assertGradeAmounts(db: Db, data: ParsedEmployeeInput, today: CalendarDate) {
  if (!data.socialInsured) return;
  const month = yearMonthOf(today);
  const { kenpoPrefecture } = await getPayrollSettings(db);
  const checks = [
    {
      field: "healthSmr",
      label: "健康保険",
      amount: data.healthSmr,
      grades: () => (kenpoPrefecture ? findKenpoTable(month, kenpoPrefecture).grades : null),
    },
    {
      field: "pensionSmr",
      label: "厚生年金",
      amount: data.pensionSmr,
      grades: () => findPensionTable(month).grades,
    },
  ] as const;
  for (const check of checks) {
    if (check.amount === null) continue;
    let grades: readonly { smr: Money }[];
    try {
      const available = check.grades();
      if (!available) continue;
      grades = available;
    } catch (error) {
      if (error instanceof PayrollTableMissingError) continue;
      throw error;
    }
    if (!grades.some((grade) => grade.smr === check.amount)) {
      throw new SettingsError(
        `標準報酬月額（${check.label}）${formatYen(check.amount)} 円は等級表にありません。等級表の標準報酬月額を入れてください（報酬月額から求められます）`,
        { field: check.field },
      );
    }
  }
}

export function dateOf(year: number, month: number, day: number): CalendarDate {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` as CalendarDate;
}

export { regularPayRevisionDeadline } from "@niho-finance/payroll";

function employeeWarnings(employee: EmployeeRecord): EmployeeWarning[] {
  if (employee.kind !== "officer") return [];
  const warnings: EmployeeWarning[] = [];
  if (employee.basePay === 0n && employee.socialInsured) {
    warnings.push({
      code: "OFFICER_ZERO_PAY_INSURED",
      message:
        "役員報酬が 0 円で社会保険ありになっています。報酬のない役員は社会保険の被保険者になれません。報酬を払わないなら社会保険を「なし」にしてください",
    });
  }
  if (employee.basePay > 0n && !employee.socialInsured) {
    warnings.push({
      code: "OFFICER_PAID_NOT_INSURED",
      message:
        "役員報酬を払う役員は社会保険の強制適用です。資格取得届を出して、社会保険を「あり」にしてください",
    });
  }
  return warnings;
}

/**
 * The 退職 filings of §12.3・§12.4 (kind `filing`, no fiscal year, `payroll.leave.<id>.<type>`):
 * created when missing, an open one moved to the new 退職日's date, a completed one left alone.
 * Clearing the 退職日 deletes nothing (an item already made stays until completed).
 */
async function ensureLeaveFilings(
  tx: Tx,
  employee: EmployeeRecord,
  actor: string,
): Promise<LeaveFilingRow[]> {
  await lockSettings(tx, "payroll");
  await syncSeparationReminder(tx, employee, actor);
  if (employee.leftOn === null) return [];
  const rows: LeaveFilingRow[] = [];
  for (const slot of leaveFilingSlots({
    employeeId: employee.id,
    name: employee.name,
    leftOn: employee.leftOn,
    socialInsured: employee.socialInsured,
    employmentInsured: employee.employmentInsured,
    residentTax: employee.residentTax,
  })) {
    rows.push(await ensureFiling(tx, slot));
  }
  return rows;
}

async function ensureHireFilings(tx: Tx, employee: EmployeeRecord, actor: string) {
  if (!employee.hiredOn) return [];
  const slots = hireFilingSlots({
    ...employee,
    employeeId: employee.id,
    hiredOn: employee.hiredOn,
  });
  const rows: LeaveFilingRow[] = [];
  for (const slot of slots) {
    const row = await ensureFiling(tx, slot);
    if (row.state === "created" || row.state === "moved") {
      await appendAuditLog(tx, {
        actor,
        action: row.state === "created" ? "calendar_item.create" : "calendar_item.update",
        entity: "calendar_item",
        entityId: row.id,
        after: { ruleKey: row.ruleKey, dueDate: row.dueDate, employeeId: employee.id },
      });
    }
    rows.push(row);
  }
  return rows;
}

async function ensureFiling(
  tx: Tx,
  slot: Pick<LeaveFilingSlot, "ruleKey" | "title" | "dueDate">,
): Promise<LeaveFilingRow> {
  const existing = await tx.calendarItem.findFirst({
    where: { fiscalYearId: null, ruleKey: slot.ruleKey },
  });
  const view = (row: CalendarItem, state: LeaveFilingRow["state"]): LeaveFilingRow => ({
    id: row.id,
    ruleKey: slot.ruleKey,
    title: row.title,
    dueDate: fromDbDate(row.dueDate),
    state,
  });
  if (!existing) {
    const row = await tx.calendarItem.create({
      data: {
        id: newId(),
        fiscalYearId: null,
        kind: "filing",
        title: slot.title,
        dueDate: toDbDate(slot.dueDate),
        ruleKey: slot.ruleKey,
      },
    });
    return view(row, "created");
  }
  if (existing.completedAt) return view(existing, "completed");
  if (fromDbDate(existing.dueDate) === slot.dueDate && existing.title === slot.title) {
    return view(existing, "kept");
  }
  const row = await tx.calendarItem.update({
    where: { id: existing.id },
    data: { title: slot.title, dueDate: toDbDate(slot.dueDate) },
  });
  return view(row, "moved");
}

/**
 * A confirmed payment after leaving requires attendance in the stored breakdown.
 */
async function assertLeaveAfterRuns(
  tx: Tx,
  employeeId: string,
  leftOn: CalendarDate | null,
): Promise<StoredRun[]> {
  const runs = await loadRuns(tx);
  if (leftOn === null) return runs;
  const later = runs.find((run) =>
    run.items.some(
      (item) =>
        item.employeeId === employeeId &&
        !monthlyPayStatus(
          leftOn,
          run.payMonth,
          null,
          item.input.breakdown?.attendance ? "summary" : null,
        ),
    ),
  );
  if (later) {
    throw new SettingsError(
      `退職日 ${displayDate(leftOn)} より後の ${yearMonthLabel(later.payMonth)}の支給が確定済みで、この人に支給しています。退職日を確かめてください`,
      { field: "leftOn" },
    );
  }
  return runs;
}

/**
 * A month-end leaver whose leaving month's run is confirmed without the leaving month's premium
 * (§12.3: the 退職日 was entered after that run): no later run deducts it.
 */
function leaveWarnings(employee: EmployeeRecord, runs: readonly StoredRun[]): EmployeeWarning[] {
  if (employee.leftOn === null) return [];
  const payMonth = yearMonthOf(employee.leftOn);
  const run = runs.find((candidate) => candidate.payMonth === payMonth);
  if (!run) return [];
  const extra = finalPayExtraPremiumMonth({
    payMonth,
    premiumTiming: run.row.premiumTiming,
    leftOn: employee.leftOn,
  });
  const item = run.items.find((candidate) => candidate.employeeId === employee.id);
  if (extra === null || !item || item.input.extraPremium) return [];
  const coverage = employeeCoverage(employee, extra);
  if (!coverage.health && !coverage.pension) return [];
  return [
    {
      code: "LEAVE_PREMIUM_NOT_DEDUCTED",
      message: `${yearMonthLabel(payMonth)}の支給は確定済みで、退職月（${yearMonthLabel(extra)}分）の社会保険料を控除していません。後の支給はないので、本人から受け取るか、取引で精算してください`,
    },
  ];
}

/** 従業員の追加. Rejects an officer with 雇用保険 and a 標準報酬月額 that is not a grade amount. */
export async function createEmployee(
  db: Db,
  input: EmployeeCreateInput,
  options: PayrollWriteOptions & { linkedUserId?: string },
): Promise<EmployeeWriteResult> {
  const data = employeeCreateSchema.parse(input);
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await assertGradeAmounts(tx, data, today);
    const row = await tx.employee.create({ data: { id: newId(), ...employeeData(data) } });
    const employee = toEmployeeRecord(row);
    if (row.healthSmr !== null || row.pensionSmr !== null) {
      await tx.employeeStandardRemuneration.create({
        data: {
          id: newId(),
          employeeId: row.id,
          effectiveMonth: yearMonthOf(data.insuredFrom ?? today),
          health: row.healthSmr,
          pension: row.pensionSmr,
        },
      });
    }
    if (options.linkedUserId) {
      try {
        await setUserEmployeeLink(
          tx,
          { id: options.linkedUserId, employeeId: employee.id, expectedEmployeeId: null },
          options,
        );
      } catch (error) {
        if (!(error instanceof SettingsError)) throw error;
        throw new SettingsError(error.message, { field: "linkedUserId" });
      }
    }
    const leaveFilings = await ensureLeaveFilings(tx, employee, options.actor);
    await ensureHireFilings(tx, employee, options.actor);
    await syncInitialLaborFilings(tx, options.actor);
    if (employee.kind === "officer") await syncOfficerDeadlines(tx, employee.id, options.actor);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "employee.create",
      entity: "employee",
      entityId: row.id,
      after: employee,
    });
    return {
      employee,
      warnings: employeeWarnings(employee),
      leaveFilings,
    };
  });
}

/**
 * 従業員の変更 (every field). Nothing changes, nothing is logged, when the values are the same.
 * Setting or changing the 退職日 (§12.3) checks later runs for attendance and puts the 退職 filings
 * on the calendar (returned in `leaveFilings`); clearing it leaves the filings already made.
 */
export async function updateEmployee(
  db: Db,
  input: EmployeeUpdateInput,
  options: PayrollWriteOptions,
): Promise<EmployeeWriteResult> {
  const { id, ...data } = employeeUpdateSchema.parse(input);
  const today = options.today ?? todayInJapan();
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await assertGradeAmounts(tx, data, today);
    const current = await tx.employee.findUnique({ where: { id } });
    if (!current) throw new SettingsError("従業員が見つかりません。画面を読み込み直してください");
    const before = toEmployeeRecord(current);
    if (
      before.kind === "officer" &&
      data.kind === "officer" &&
      before.hiredOn &&
      before.basePay !== data.basePay
    ) {
      throw new SettingsError("登録済みの役員報酬は「報酬を改定」から変更してください", {
        field: "basePay",
      });
    }
    const next = {
      ...before,
      ...data,
      hiredOn: data.hiredOn === undefined ? before.hiredOn : data.hiredOn,
    };
    if (
      next.hiredOn &&
      (next.hiredOn <= next.birthDate || (next.leftOn && next.hiredOn > next.leftOn))
    ) {
      throw new SettingsError("入社日・就任日は生年月日より後で、退職日以前にしてください", {
        field: "hiredOn",
      });
    }
    const changed = (Object.keys(data) as (keyof typeof data)[]).some(
      (key) => before[key] !== next[key],
    );
    if (!changed) {
      return {
        employee: before,
        warnings: employeeWarnings(before),
        leaveFilings: [],
      };
    }
    const leftOnChanged = before.leftOn !== data.leftOn;
    // Leave after the last day as an employee is settled first; the leave taken until then stays.
    const kindChanged = next.kind !== before.kind;
    if (
      ((leftOnChanged && next.leftOn) || kindChanged) &&
      (await tx.company.findFirst({ select: { paidLeaveEnabled: true } }))?.paidLeaveEnabled
    ) {
      await tx.$queryRaw`SELECT id FROM employee WHERE id = ${id} FOR UPDATE`;
      const last = toDbDate(next.kind === "employee" && next.leftOn ? next.leftOn : todayInJapan());
      const [requests, taken] = await Promise.all([
        tx.leaveRequest.findMany({
          where: { employeeId: id, cancelOf: null, status: { in: ["approved", "pending"] } },
          select: { dates: true },
        }),
        tx.attendanceDay.count({
          where: {
            employeeId: id,
            workDate: { gt: last },
            OR: [
              {
                leave: {
                  in: ["paid_leave", "half_paid_leave", "special_leave", "compensatory_leave"],
                },
              },
              { leaveMinutes: { gt: 0 } },
            ],
          },
        }),
      ]);
      if (taken || requests.some((row) => row.dates.some((day) => day > last)))
        throw new SettingsError(
          displayDate(fromDbDate(last)) + " より後の休暇があります。先に取り消してください",
        );
    }
    const runs = leftOnChanged ? await assertLeaveAfterRuns(tx, id, data.leftOn) : [];
    const row = await tx.employee.update({ where: { id }, data: employeeData(data) });
    if (current.healthSmr !== row.healthSmr || current.pensionSmr !== row.pensionSmr) {
      const month = options.standardRemunerationMonth ?? yearMonthOf(today);
      if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month))
        throw new SettingsError("適用月を選んでください");
      await tx.employeeStandardRemuneration.upsert({
        where: { employeeId_effectiveMonth: { employeeId: id, effectiveMonth: month } },
        create: {
          id: newId(),
          employeeId: id,
          effectiveMonth: month,
          health: row.healthSmr,
          pension: row.pensionSmr,
        },
        update: { health: row.healthSmr, pension: row.pensionSmr },
      });
    }
    const employee = toEmployeeRecord(row);
    const leaveFilings = leftOnChanged ? await ensureLeaveFilings(tx, employee, options.actor) : [];
    if (
      (!leftOnChanged && before.employmentInsured !== employee.employmentInsured) ||
      (leftOnChanged && !employee.leftOn)
    ) {
      await syncSeparationReminder(tx, employee, options.actor);
    }
    await ensureHireFilings(tx, employee, options.actor);
    await syncInitialLaborFilings(tx, options.actor);
    if (employee.kind === "officer") await syncOfficerDeadlines(tx, employee.id, options.actor);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "employee.update",
      entity: "employee",
      entityId: id,
      before,
      after: {
        ...employee,
        ...(leftOnChanged ? { leaveFilings: leaveFilings.map((filing) => filing.ruleKey) } : {}),
      },
    });
    return {
      employee,
      warnings: [
        ...employeeWarnings(employee),
        ...(leftOnChanged ? leaveWarnings(employee, runs) : []),
      ],
      leaveFilings,
    };
  });
}

/** 無効にする / 有効にする. An inactive employee is left out of pay runs; nobody is deleted. */
export async function setEmployeeActive(
  db: Db,
  input: ActiveToggleInput,
  options: ActorOptions,
): Promise<EmployeeRecord> {
  const data = activeToggleSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const current = await tx.employee.findUnique({ where: { id: data.id } });
    if (!current) throw new SettingsError("従業員が見つかりません。画面を読み込み直してください");
    if (current.isActive === data.isActive) return toEmployeeRecord(current);
    if (!data.isActive) {
      await tx.$queryRaw`SELECT id FROM employee WHERE id = ${data.id} FOR UPDATE`;
      if (await tx.leaveRequest.findFirst({ where: { employeeId: data.id, status: "pending" } }))
        throw new SettingsError("承認待ちの休暇申請を確認してください");
    }
    const row = await tx.employee.update({
      where: { id: current.id },
      data: { isActive: data.isActive },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: data.isActive ? "employee.activate" : "employee.deactivate",
      entity: "employee",
      entityId: row.id,
      before: { isActive: current.isActive },
      after: { isActive: row.isActive },
    });
    return toEmployeeRecord(row);
  });
}

// ---------------------------------------------------------------------------------------------
// Stored runs
// ---------------------------------------------------------------------------------------------

export interface StoredRun {
  row: PayrollRun;
  payMonth: YearMonth;
  premiumMonth: YearMonth;
  paymentDate: CalendarDate;
  items: PayrollRunItem[];
  tableIds: PayrollTableIds;
  summary: PayrollRunSummary;
}

export function toStoredRun(row: PayrollRun): StoredRun {
  const payMonth = row.payMonth as YearMonth;
  const premiumMonth = row.premiumMonth as YearMonth;
  const items = parsePayrollRunItems(row.items);
  return {
    row,
    payMonth,
    premiumMonth,
    paymentDate: fromDbDate(row.paymentDate),
    items,
    tableIds: parsePayrollTableIds(row.tableIds),
    summary: summarizePayrollRun({
      payMonth,
      premiumMonth,
      withholdingSpecialDue: row.withholdingSpecialDue,
      residentTaxSpecialDue: row.residentTaxSpecialDue,
      items,
    }),
  };
}

export async function loadRuns(db: Db): Promise<StoredRun[]> {
  const rows = await db.payrollRun.findMany({ orderBy: { payMonth: "asc" } });
  return rows.map(toStoredRun);
}

/**
 * What the confirmed bonus runs owe (22-payroll §10.4): they pay 源泉所得税 and 社会保険料 into the same
 * deadlines as the monthly runs, so every scheduled amount (§7.2) adds them.
 */
export async function loadBonusSummaries(db: Db): Promise<PayrollRunSummary[]> {
  const rows = await db.payrollBonusRun.findMany({ orderBy: { payMonth: "asc" } });
  return rows.map((row) =>
    summarizeBonusRun({
      payMonth: row.payMonth as YearMonth,
      withholdingSpecialDue: row.withholdingSpecialDue,
      items: parseBonusRunItems(row.items),
    }),
  );
}

/**
 * What the confirmed 年末調整 settle (22-payroll §11.4): each 過不足 (≠ 0) goes to the 源泉所得税
 * deadline of its December run's month (that run's 納期の特例 decides the deadline).
 */
export async function loadYearEndSummaries(
  db: Db,
  runs: readonly StoredRun[],
): Promise<PayrollRunSummary[]> {
  const rows = await db.payrollYearEnd.findMany({
    where: { difference: { not: 0n } },
    select: {
      id: true,
      settledRunId: true,
      settledBonusRun: { select: { payMonth: true, withholdingSpecialDue: true } },
      difference: true,
    },
    orderBy: { confirmedAt: "asc" },
  });
  const byId = new Map(runs.map((run) => [run.row.id, run]));
  return rows.map((row) => {
    const run = byId.get(row.settledRunId);
    if (!run) throw new Error(`payroll year-end ${row.id}: run ${row.settledRunId} is missing`);
    return summarizeYearEndSettlement({
      payMonth: row.settledBonusRun ? parseYearMonth(row.settledBonusRun.payMonth) : run.payMonth,
      withholdingSpecialDue:
        row.settledBonusRun?.withholdingSpecialDue ?? run.row.withholdingSpecialDue,
      difference: row.difference,
    });
  });
}

/**
 * The summaries of every confirmed run, monthly and bonus, and of every 年末調整's settlement: what
 * the schedule is derived from.
 */
export async function loadSummaries(db: Db): Promise<PayrollRunSummary[]> {
  const [runs, bonuses, retirements] = await Promise.all([
    loadRuns(db),
    loadBonusSummaries(db),
    db.retirementPayment.findMany({
      where: { journalEntry: { status: "posted" } },
      select: { paidOn: true, incomeTax: true, withholdingSpecialDue: true },
    }),
  ]);
  const yearEnds = await loadYearEndSummaries(db, runs);
  return [
    ...runs.map((run) => run.summary),
    ...bonuses,
    ...yearEnds,
    ...retirements.map((row) =>
      summarizeRetirement(fromDbDate(row.paidOn), row.incomeTax, row.withholdingSpecialDue),
    ),
  ];
}

/** The payment deadlines (not the filings) among calendar items, for the carry-over's order. */
function slotRefsOf(items: readonly CalendarItem[]): PayrollScheduleSlotRef[] {
  return items.flatMap((item) =>
    item.ruleKey && paymentCategoryOfRuleKey(item.ruleKey)
      ? [{ ruleKey: item.ruleKey, dueDate: fromDbDate(item.dueDate) }]
      : [],
  );
}

/**
 * The payroll deadlines of the calendar and their scheduled amounts (§7.2), with the carry-over of a
 * 年末調整's refund across the 源泉所得税 deadlines (§11.4).
 */
export async function loadPayrollPayments(
  db: Db,
  summaries?: readonly PayrollRunSummary[],
): Promise<{ items: CalendarItem[]; amounts: Map<string, ScheduledPayment> }> {
  const [items, runs] = await Promise.all([
    db.calendarItem.findMany({
      where: { fiscalYearId: null, ruleKey: { startsWith: PAYROLL_RULE_KEY_PREFIX } },
      orderBy: [{ dueDate: "asc" }, { ruleKey: "asc" }],
    }),
    summaries ? Promise.resolve(summaries) : loadSummaries(db),
  ]);
  return { items, amounts: scheduledPayments(slotRefsOf(items), runs) };
}

/**
 * Refuses a confirmation that would change the scheduled amount of a deadline already paid (納付済み):
 * with a refund carried over (§11.4), adding to an earlier deadline moves what a later one takes. A
 * paid deadline keeps the amount it was paid with. The deadlines `added` pays into itself are the
 * caller's own check (its message names the setting to change).
 */
export async function assertPaidPaymentsUnchanged(
  db: Db,
  added: readonly PayrollRunSummary[],
  field?: string,
): Promise<void> {
  const summaries = await loadSummaries(db);
  const { items, amounts: before } = await loadPayrollPayments(db, summaries);
  const own = added.flatMap((summary) =>
    runPaymentSlots(summary).map(({ slot }) => ({ ruleKey: slot.ruleKey, dueDate: slot.dueDate })),
  );
  const ownKeys = new Set(own.map((slot) => slot.ruleKey));
  const after = scheduledPayments([...slotRefsOf(items), ...own], [...summaries, ...added]);
  const changed = items.find((item) => {
    if (!item.completedAt || !item.ruleKey || ownKeys.has(item.ruleKey)) return false;
    const was = before.get(item.ruleKey);
    const will = after.get(item.ruleKey);
    return (
      was !== undefined &&
      will !== undefined &&
      (was.total !== will.total || was.withheld !== will.withheld || was.employer !== will.employer)
    );
  });
  if (changed) {
    throw new SettingsError(
      `納付済みにした「${changed.title}」の予定額が変わるので確定できません（年末調整の過納の充当が動きます）。納付の予定を確かめてください`,
      field ? { field } : {},
    );
  }
}

export async function entryRefs(
  db: Db,
  ids: readonly (string | null)[],
): Promise<Map<string, EntryRef>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.journalEntry.findMany({
    where: { id: { in: wanted } },
    select: { id: true, no: true, entryDate: true },
  });
  return new Map(
    rows.map((row) => [row.id, { id: row.id, no: row.no, entryDate: fromDbDate(row.entryDate) }]),
  );
}

// ---------------------------------------------------------------------------------------------
// Shared shapes of the run screens
// ---------------------------------------------------------------------------------------------

export interface PayrollTableRefs {
  withholding: TableRef;
  kenpo: TableRef;
  pension: TableRef;
  employment: TableRef | null;
}

export interface PayrollRunTotals {
  headcount: number;
  grossPay: Money;
  totalDeductions: Money;
  netPay: Money;
  /** 源泉所得税（調整後） */
  incomeTax: Money;
  residentTax: Money;
  /** 健保・厚年の本人分（調整後） */
  socialInsuranceEmployee: Money;
  employmentInsuranceEmployee: Money;
  /** The employer entry (法定福利費): 0 when there is none. */
  employerTotal: Money;
}

export function totalsOf(summary: PayrollRunSummary): PayrollRunTotals {
  return {
    headcount: summary.headcount,
    grossPay: summary.grossPay,
    totalDeductions: summary.totalDeductions,
    netPay: summary.netPay,
    incomeTax: summary.incomeTax,
    residentTax: summary.residentTax,
    socialInsuranceEmployee: summary.socialInsuranceEmployee,
    employmentInsuranceEmployee: summary.employmentInsuranceEmployee,
    employerTotal: summary.socialInsuranceEmployer,
  };
}

function tableRefsOf(ids: PayrollTableIds): PayrollTableRefs {
  const ref = (id: string): TableRef => {
    const table = findTableById(id);
    if (!table) throw new Error(`payroll table ${id} is not registered`);
    return tableRef(table);
  };
  return {
    withholding: ref(ids.withholding),
    kenpo: ref(ids.kenpo),
    pension: ref(ids.pension),
    employment: ids.employment === null ? null : ref(ids.employment),
  };
}

export interface PayrollEntryPreviewLine {
  side: Side;
  accountCode: string;
  accountName: string;
  /** The sub-account (〔源泉所得税〕), or the wallet's name for the wallet line. */
  subAccountName: string | null;
  /** Set on the line of the wallet paid from. */
  walletName: string | null;
  /** As posted: without the tax in tax-exclusive years. */
  amount: Money;
  taxCategoryCode: string;
  taxAmount: Money;
}

export interface PayrollEntryPreview {
  description: string;
  entryDate: CalendarDate;
  lines: PayrollEntryPreviewLine[];
  debitTotal: Money;
  creditTotal: Money;
}

// ---------------------------------------------------------------------------------------------
// Ledger references: accounts by code, sub-accounts by name, the wallet, the tax rules
// ---------------------------------------------------------------------------------------------

interface AccountRow {
  id: string;
  code: string;
  name: string;
  kind: AccountKind;
  isActive: boolean;
  defaultTaxCategoryCode: string | null;
}

interface WalletRow {
  id: string;
  name: string;
  accountId: string;
  subAccountId: string | null;
  defaultSegmentId: string | null;
  isActive: boolean;
}

export interface LedgerRefs {
  fiscalYear: FiscalYear;
  /** By code. */
  accounts: Map<string, AccountRow>;
  /** Sub-account ids by `<accountCode>:<name>` (pending ones in a preview). */
  subAccounts: Map<string, string>;
  wallet: WalletRow | null;
  /** The account of `wallet`. */
  walletAccount: AccountRow | null;
  corporateSegmentId: string | null;
  taxRules: TaxRateRule[];
}

const subKey = (accountCode: string, name: string) => `${accountCode}:${name}`;

const LEDGER_ACCOUNT_CODES = [...Object.values(PAYROLL_ACCOUNT_CODES), INPUT_TAX_ACCOUNT_CODE];

function missingAccount(code: string): LedgerValidationError {
  const name = findTemplateAccount(code)?.name ?? "";
  return new LedgerValidationError([
    {
      code: "STANDARD_ACCOUNT_MISSING",
      message: `勘定科目 ${code}（${name}）がありません。設定 › 勘定科目 で足してください`,
    },
  ]);
}

function noFiscalYear(date: CalendarDate, field: string): LedgerValidationError {
  return new LedgerValidationError([
    {
      code: "OUT_OF_FISCAL_YEAR",
      message: `${displayDate(date)} を含む会計期間がありません。会計期間の中の日付にするか、設定 › 会計期間 で期を作ってください`,
      field,
    },
  ]);
}

/** The fiscal year of `date`: locked (a write) or just read (a preview). */
async function fiscalYearOn(
  db: Db,
  date: CalendarDate,
  options: { lock: boolean; field: string },
): Promise<FiscalYear> {
  if (options.lock) {
    try {
      return await lockFiscalYearOn(db, date);
    } catch (error) {
      if (error instanceof LedgerValidationError) throw noFiscalYear(date, options.field);
      throw error;
    }
  }
  const day = toDbDate(date);
  const years = await db.fiscalYear.findMany({
    where: { startDate: { lte: day }, endDate: { gte: day } },
  });
  const [only] = years;
  if (!only || years.length > 1) throw noFiscalYear(date, options.field);
  return only;
}

export async function loadLedgerRefs(
  db: Db,
  options: {
    date: CalendarDate;
    walletId: string | null;
    lock: boolean;
    dateField: string;
    walletField: string;
    additionalAccounts?: string[];
  },
): Promise<LedgerRefs> {
  const fiscalYear = await fiscalYearOn(db, options.date, {
    lock: options.lock,
    field: options.dateField,
  });
  const accountRows = await db.account.findMany({
    where: { code: { in: [...LEDGER_ACCOUNT_CODES, ...(options.additionalAccounts ?? [])] } },
    select: {
      id: true,
      code: true,
      name: true,
      kind: true,
      isActive: true,
      defaultTaxCategoryCode: true,
    },
  });
  const accounts = new Map(accountRows.map((row) => [row.code, row]));
  const subRows = await db.subAccount.findMany({
    where: { accountId: { in: accountRows.map((row) => row.id) } },
    select: { id: true, name: true, accountId: true },
  });
  const codeOf = new Map(accountRows.map((row) => [row.id, row.code]));
  const subAccounts = new Map<string, string>();
  for (const row of subRows) {
    const code = codeOf.get(row.accountId);
    if (code) subAccounts.set(subKey(code, row.name), row.id);
  }
  let wallet: WalletRow | null = null;
  let walletAccount: AccountRow | null = null;
  if (options.walletId) {
    const row = await db.wallet.findUnique({
      where: { id: options.walletId },
      include: {
        account: {
          select: {
            id: true,
            code: true,
            name: true,
            kind: true,
            isActive: true,
            defaultTaxCategoryCode: true,
          },
        },
      },
    });
    if (!row) {
      throw new SettingsError("口座が見つかりません。一覧から選んでください", {
        field: options.walletField,
      });
    }
    if (!row.isActive) {
      throw new SettingsError(`口座「${row.name}」は無効です。別の口座を選んでください`, {
        field: options.walletField,
      });
    }
    wallet = row;
    walletAccount = row.account;
  }
  const segment = await db.segment.findUnique({ where: { code: CORPORATE_SEGMENT_CODE } });
  return {
    fiscalYear,
    accounts,
    subAccounts,
    wallet,
    walletAccount,
    corporateSegmentId: segment?.id ?? null,
    taxRules: await loadTaxRules(db),
  };
}

function requireAccount(refs: LedgerRefs, code: string): AccountRow {
  const account = refs.accounts.get(code);
  if (!account) throw missingAccount(code);
  return account;
}

/**
 * Makes the sub-accounts of §5.2 (or turns them back on), each with its audit row. A bonus run adds
 * its 「賞与」 sub-accounts (§10.4).
 */
export async function ensurePayrollSubAccounts(
  tx: Tx,
  refs: LedgerRefs,
  options: ActorOptions,
  subs: readonly { accountCode: string; name: string }[] = Object.values(PAYROLL_SUB_ACCOUNTS),
): Promise<void> {
  for (const { accountCode, name } of subs) {
    const account = requireAccount(refs, accountCode);
    const existing = await tx.subAccount.findUnique({
      where: { accountId_name: { accountId: account.id, name } },
    });
    if (!existing) {
      const created = await createSubAccount(tx, { accountId: account.id, name }, options);
      refs.subAccounts.set(subKey(accountCode, name), created.id);
    } else if (!existing.isActive) {
      await setSubAccountActive(tx, { id: existing.id, isActive: true }, options);
    }
  }
}

const PROFIT_AND_LOSS: ReadonlySet<AccountKind> = new Set(["revenue", "expense", "internal"]);

/**
 * A plan of `@niho-finance/payroll` → a journal entry: accounts by code, sub-accounts by name,
 * 共通 on the profit-and-loss lines, the wallet's account for the wallet line, and the tax split of
 * 旅費交通費 as 支出 does it (税抜経理: 仮払消費税 on a line of its own). The entry goes through
 * `buildVoucherEntry` (the 伝票 path) with the split taxes, then gets `sourceKind = payroll`.
 */
export function toJournalEntry(
  plan: PayrollEntryPlan,
  refs: LedgerRefs,
  context: { date: CalendarDate; sourceId: string; pendingSubAccounts: boolean },
): { entry: JournalEntryInput; preview: PayrollEntryPreview } {
  const accountingMethod = refs.fiscalYear.accountingMethod;
  const lines: (VoucherLineInput & { taxAmount: Money })[] = [];
  const previewLines: PayrollEntryPreviewLine[] = [];
  const push = (
    line: VoucherLineInput & { taxAmount: Money },
    display: Omit<PayrollEntryPreviewLine, "side" | "amount" | "taxCategoryCode" | "taxAmount">,
  ) => {
    lines.push(line);
    previewLines.push({
      side: line.side,
      amount: line.amount,
      taxCategoryCode: line.taxCategoryCode,
      taxAmount: line.taxAmount,
      ...display,
    });
  };
  for (const line of plan.lines) {
    let accountId: string;
    let subAccountId: string | null = null;
    let segmentId: string | null = null;
    let display: Omit<PayrollEntryPreviewLine, "side" | "amount" | "taxCategoryCode" | "taxAmount">;
    if (line.target.kind === "wallet") {
      const { wallet, walletAccount } = refs;
      if (!wallet || !walletAccount)
        throw new Error("payroll entry: a wallet line without a wallet");
      accountId = wallet.accountId;
      subAccountId = wallet.subAccountId;
      segmentId = wallet.defaultSegmentId;
      display = {
        accountCode: walletAccount.code,
        accountName: walletAccount.name,
        subAccountName: wallet.name,
        walletName: wallet.name,
      };
    } else {
      const account = requireAccount(refs, line.target.accountCode);
      accountId = account.id;
      if (line.target.subAccountName !== null) {
        const id = refs.subAccounts.get(subKey(account.code, line.target.subAccountName));
        if (!id && !context.pendingSubAccounts) {
          throw new Error(`payroll entry: sub-account ${line.target.subAccountName} is missing`);
        }
        subAccountId = id ?? `pending:${account.code}:${line.target.subAccountName}`;
      }
      if (PROFIT_AND_LOSS.has(account.kind)) segmentId = refs.corporateSegmentId;
      display = {
        accountCode: account.code,
        accountName: account.name,
        subAccountName: line.target.subAccountName,
        walletName: null,
      };
    }
    const split = splitTaxInclusive(line.amount, line.taxCategoryCode, context.date, {
      accountingMethod,
      taxRules: refs.taxRules,
    });
    push(
      {
        side: line.side,
        accountId,
        subAccountId,
        amount: split.amount,
        taxCategoryCode: line.taxCategoryCode,
        taxAmount: split.taxAmount,
        segmentId,
        partnerId: null,
        description: null,
      },
      display,
    );
    if (split.taxLineAmount > 0n) {
      const taxAccount = requireAccount(refs, INPUT_TAX_ACCOUNT_CODE);
      push(
        {
          side: line.side,
          accountId: taxAccount.id,
          subAccountId: null,
          amount: split.taxLineAmount,
          taxCategoryCode: "na",
          taxAmount: 0n,
          segmentId: null,
          partnerId: null,
          description: null,
        },
        {
          accountCode: taxAccount.code,
          accountName: taxAccount.name,
          subAccountName: null,
          walletName: null,
        },
      );
    }
  }
  const voucher = buildVoucherEntry(
    {
      entryDate: context.date,
      description: plan.description,
      kind: "normal",
      partnerId: null,
      lines,
    },
    { accountingMethod, taxRules: refs.taxRules },
  );
  let debitTotal = 0n;
  let creditTotal = 0n;
  for (const line of previewLines) {
    if (line.side === "debit") debitTotal += line.amount;
    else creditTotal += line.amount;
  }
  return {
    entry: { ...voucher, sourceKind: "payroll", sourceId: context.sourceId },
    preview: {
      description: plan.description,
      entryDate: context.date,
      lines: previewLines,
      debitTotal,
      creditTotal,
    },
  };
}

/** The ledger's own checks without writing (a preview reports what the posting would). */
export function assertPostable(entry: JournalEntryInput, refs: LedgerRefs): void {
  const accounts = [...refs.accounts.values(), ...(refs.walletAccount ? [refs.walletAccount] : [])];
  const result = validateEntry(entry, {
    fiscalYear: toFiscalYearContext(refs.fiscalYear),
    accounts: new Map(accounts.map((row) => [row.id, row])),
  });
  if (!result.ok) throw new LedgerValidationError(result.errors);
}

const DATE_ERROR_CODES: ReadonlySet<LedgerError["code"]> = new Set([
  "INVALID_DATE",
  "OUT_OF_FISCAL_YEAR",
  "PERIOD_LOCKED",
  "FISCAL_YEAR_CLOSED",
  "FISCAL_YEAR_CLOSING",
]);

/** Ledger errors about the date belong to the form's date field. */
export function withDateField(error: LedgerValidationError, field: string): LedgerValidationError {
  return new LedgerValidationError(
    error.errors.map((item) =>
      DATE_ERROR_CODES.has(item.code) || item.field === "entryDate" ? { ...item, field } : item,
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// 支給の計算 (§6.3): shared by the preview and the confirmation
// ---------------------------------------------------------------------------------------------

/**
 * Coverage of a person in a premium month (22-payroll §2.9, §5.6): from the month of the 資格取得日
 * to the month before the 資格喪失月 (退職日の翌日の月, §12.3).
 */
export function employeeCoverage(
  employee: EmployeeRecord,
  premiumMonth: YearMonth,
): PayrollCoverage {
  const insured =
    employee.socialInsured &&
    employee.insuredFrom !== null &&
    compareYearMonths(yearMonthOf(employee.insuredFrom), premiumMonth) <= 0 &&
    premiumDueForMonth(employee.leftOn, premiumMonth, employee.insuredFrom);
  const age = coverageByAge(employee.birthDate, premiumMonth);
  const health = insured && age.health;
  return {
    health,
    care: health && age.care,
    pension: insured && age.pension,
    employment: employee.employmentInsured,
  };
}

/**
 * The second premium month of a final pay (§12.3): with 翌月控除, the leaving month of a month-end
 * leaver whose pay of that month this is, when the person is insured in it. `undefined` otherwise.
 */
export function extraPremiumOf(
  employee: EmployeeRecord,
  payMonth: YearMonth,
  premiumTiming: PremiumTiming,
  absences: readonly InsuranceAbsence[] = [],
): PayrollRunItemInput["extraPremium"] {
  const month = finalPayExtraPremiumMonth({
    payMonth,
    premiumTiming,
    leftOn: employee.leftOn,
    insuredFrom: employee.insuredFrom,
  });
  if (month === null || monthlyLeaveExemption(absences, month)) return undefined;
  const coverage = employeeCoverage(employee, month);
  if (!coverage.health && !coverage.pension) return undefined;
  return {
    premiumMonth: month,
    coverage: { health: coverage.health, care: coverage.care, pension: coverage.pension },
  };
}

export function taxColumnOf(employee: EmployeeRecord): TaxColumn {
  return employee.taxColumn === "kou"
    ? { column: "kou", dependents: employee.dependents }
    : { column: "otsu", secondaryDependents: employee.dependents };
}

/** Input fields of `calculatePayroll` → the fields of the screen (`items.<n>.…`). */
const ITEM_FIELDS: Readonly<Record<string, string>> = {
  taxablePay: "taxablePay",
  nonTaxablePay: "commuteAllowance",
  residentTax: "residentTax",
  "adjustments.incomeTax": "incomeTaxAdjustment",
  "adjustments.socialInsurance": "socialInsuranceAdjustment",
};

function itemInputError(error: PayrollInputError, index: number, name: string): PayrollInputError {
  return new PayrollInputError(
    error.issues.map((issue): PayrollInputIssue => {
      if (issue.field === "paymentDate") return issue;
      const field = ITEM_FIELDS[issue.field];
      return field
        ? { ...issue, field: `items.${index}.${field}`, message: `${name}: ${issue.message}` }
        : {
            ...issue,
            field: `items.${index}`,
            message: `${name}: ${issue.message}（従業員 › ${name} で直してください）`,
          };
    }),
  );
}

type RunSettings = Omit<ParsedPayrollRun, "items">;

interface RunPlan {
  data: RunSettings;
  premiumMonth: YearMonth;
  employees: EmployeeRecord[];
  items: PayrollRunItem[];
  tableIds: PayrollTableIds;
  digest: string;
  officerWarnings: string[];
  summary: PayrollRunSummary;
  runs: StoredRun[];
  /** The confirmed bonus runs and 年末調整 settlements (they pay into the same deadlines). */
  bonuses: PayrollRunSummary[];
  pay: PayrollEntryPlan;
  employer: PayrollEntryPlan | null;
  socialInsurance: SocialInsuranceAggregate;
  /** The leavers' second premium months (§12.3). */
  extraSocialInsurance: { premiumMonth: YearMonth; aggregate: SocialInsuranceAggregate }[];
  residentTaxApprovalLost: boolean;
  transitionResidentTaxDeadline: boolean;
}

/** The rules of a new run that need no calculation (22-payroll §5.1, §5.5, §6.3). */
function checkRunRules(data: RunSettings, runs: readonly StoredRun[]): YearMonth {
  if (yearMonthOf(data.paymentDate) !== data.payMonth) {
    throw new SettingsError(
      `支払日は ${yearMonthLabel(data.payMonth)}の日付にしてください（支給月は支払日の月です）`,
      { field: "paymentDate" },
    );
  }
  const confirmed = runs.find((run) => run.payMonth === data.payMonth);
  if (confirmed) {
    throw new SettingsError(
      `${yearMonthLabel(data.payMonth)}の支給は確定済みです。確定した支給は変えられません。差額は次の支給の訂正欄に記録してください`,
      { field: "payMonth" },
    );
  }
  const premiumMonth = premiumMonthFor(data.payMonth, data.premiumTiming);
  const deducted = runs.find((run) => run.premiumMonth === premiumMonth);
  if (deducted) {
    throw new SettingsError(
      `${yearMonthLabel(premiumMonth)}分の社会保険料は ${yearMonthLabel(deducted.payMonth)}の支給で控除済みです。同じ対象月は 1 回だけ控除します。社会保険料の控除の月を確かめてください`,
      { field: "premiumTiming" },
    );
  }
  const first = runs[0];
  if (first && first.row.premiumTiming !== data.premiumTiming) {
    throw new SettingsError(
      `社会保険料の控除は最初の支給で「${PREMIUM_TIMING_LABELS[first.row.premiumTiming]}」に決まっています。変えると対象月が抜けるか重なるので、変えられません`,
      { field: "premiumTiming" },
    );
  }
  return premiumMonth;
}

/**
 * Client-sent table ids (the versions the preview used) must be registered versions of their kind
 * that are in force for the run's payment date and premium month; otherwise the preview is stale.
 */
function requestedTables(
  ids: PayrollTableIds | null,
  run: { paymentDate: CalendarDate; premiumMonth: YearMonth; wageCutoffDate?: CalendarDate | null },
): Partial<PayrollTables> | undefined {
  if (!ids) return undefined;
  const kinds = {
    withholding: "withholding-monthly",
    kenpo: "kyokai-kenpo",
    pension: "pension",
    employment: "employment-insurance",
  } as const;
  for (const key of Object.keys(kinds) as (keyof typeof kinds)[]) {
    const id = ids[key];
    if (id === null) continue;
    const table = findTableById(id);
    if (table?.kind !== kinds[key]) {
      throw new SettingsError(
        `計算に使う表の版（${id}）が見つかりません。画面を読み込み直してから、もう一度計算してください`,
      );
    }
    const when =
      key === "withholding"
        ? run.paymentDate
        : key === "employment"
          ? yearMonthOf(run.wageCutoffDate ?? run.paymentDate)
          : run.premiumMonth;
    if (!isTableEffective(table, when)) {
      throw new SettingsError(
        `支払日か対象月が変わったので、計算に使う表の版（${table.title}）が変わります。もう一度計算してから確定してください`,
      );
    }
  }
  return pinnedTables(ids);
}

async function configuredCutoff(db: Db, paymentDate: CalendarDate, previous?: PayrollRun | null) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { attendanceEnabled: true },
  });
  if (company?.attendanceEnabled) {
    const settings = await db.payrollSettings.findUnique({
      where: { id: 1 },
      select: { wageClosingDay: true },
    });
    return wageCutoffForPayment(paymentDate, settings?.wageClosingDay ?? 31);
  }
  return previous
    ? nextWageCutoffDate(
        fromDbDateOrNull(previous.wageCutoffDate),
        fromDbDate(previous.paymentDate),
        paymentDate,
      )
    : null;
}

function isAfterLeave(employee: EmployeeRecord, month: YearMonth) {
  return monthlyPayStatus(employee.leftOn, month, employee.hiredOn, "summary") === "after_leave";
}

function monthlyEmployees(
  rows: EmployeeRecord[],
  month: YearMonth,
  summaries: Map<string, unknown>,
) {
  return rows.filter((employee) => {
    const status = monthlyPayStatus(
      employee.leftOn,
      month,
      employee.hiredOn,
      employee.kind === "employee" && summaries.has(employee.id) ? "summary" : null,
    );
    return status === "after_leave" || (status === "employed" && employee.isActive);
  });
}

function monthlyCoverage(
  employee: EmployeeRecord,
  premiumMonth: YearMonth,
  month: YearMonth,
  runs: StoredRun[],
) {
  const coverage = employeeCoverage(employee, premiumMonth);
  const leftMonth = employee.leftOn && yearMonthOf(employee.leftOn);
  if (
    leftMonth &&
    isAfterLeave(employee, month) &&
    runs.some(
      (run) => run.payMonth === leftMonth && run.items.some((i) => i.employeeId === employee.id),
    )
  )
    return coverageAfterLeave(coverage, true);
  return coverage;
}

async function planRun(
  db: Db,
  entered: ParsedPayrollRun | ParsedPayrollPreview,
  preview = false,
): Promise<RunPlan | PartialPayrollPreview> {
  await assertAfterPriorPay(
    db,
    entered.items.map((item) => item.employeeId),
    entered.payMonth,
  );
  const [runs, bonusRuns, settings, allowances, officerAmounts, attendance, residentTax, closings] =
    await Promise.all([
      loadRuns(db),
      loadBonusSummaries(db),
      getPayrollSettings(db),
      listPayrollAllowances(db),
      officerAmountsAt(db, entered.payMonth),
      db.attendanceSummary.findMany({ where: { payMonth: entered.payMonth } }),
      residentTaxDefaults(db, entered.payMonth),
      payrollClosings(db, entered.payMonth),
    ]);
  const insurance = requireInsuranceSettings(settings);
  const attendanceById = new Map(attendance.map((row) => [row.employeeId, attendanceInput(row)]));
  const data = { ...entered };
  if (!data.wageCutoffDate)
    data.wageCutoffDate = closings[0]?.end ?? (await configuredCutoff(db, data.paymentDate));
  const allowanceDefaults = new Map(
    allowances.flatMap((allowance) =>
      allowance.employeeAllowances.map(
        ({ employeeId, amount }) => [`${employeeId}:${allowance.id}`, amount] as const,
      ),
    ),
  );
  const variableIds = new Set(
    allowances.filter((allowance) => !allowance.fixed).map(({ id }) => id),
  );
  const { year, month } = yearMonthParts(data.payMonth);
  const lastDay = dateParts(lastDayOfMonth(year, month)).day;
  if (
    data.daysOff.some((day) => day > lastDay || data.extraWorkdays.includes(day)) ||
    data.extraWorkdays.some((day) => day > lastDay)
  ) {
    throw new SettingsError("休日と臨時勤務日は支給月の中で、重ならないように指定してください");
  }
  const bonuses = [...bonusRuns, ...(await loadYearEndSummaries(db, runs))];
  const premiumMonth = checkRunRules(data, runs);
  const remunerationRows = await db.employeeStandardRemuneration.findMany({
    where: { effectiveMonth: { lte: premiumMonth } },
    orderBy: { effectiveMonth: "asc" },
  });
  const remuneration = new Map(remunerationRows.map((row) => [row.employeeId, row]));

  const activeRows = await db.employee.findMany({
    where: { OR: [{ isActive: true }, { id: { in: [...attendanceById.keys()] } }] },
  });
  const employees = monthlyEmployees(
    activeRows.sort(employeeOrder).map(toEmployeeRecord),
    data.payMonth,
    attendanceById,
  );
  const absences = await absencesByEmployee(
    db,
    employees.map(({ id }) => id),
  );
  const requestedSpecialDue = settings.residentTaxSpecialDue ?? data.residentTaxSpecialDue;
  const previousTaxSchedule = [...runs].reverse().find((row) => row.payMonth < data.payMonth)
    ?.row.residentTaxSpecialDue;
  const residentTaxApprovalLost =
    employees.length >= 10 &&
    (requestedSpecialDue ||
      (settings.residentTaxSpecialDue === null && previousTaxSchedule === true));
  data.residentTaxSpecialDue = requestedSpecialDue && !residentTaxApprovalLost;
  const transitionResidentTaxDeadline =
    !data.residentTaxSpecialDue &&
    (settings.residentTaxSpecialDue === false || residentTaxApprovalLost);
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const rows = new Map<string, { row: ParsedPayrollPreview["items"][number]; index: number }>();
  data.items.forEach((row, index) => {
    if (!byId.has(row.employeeId)) {
      throw new SettingsError(
        "支給の計算にない従業員（無効にした従業員・前の月までに退職した従業員）が入っています。画面を読み込み直してください",
        { field: `items.${index}.employeeId` },
      );
    }
    if (rows.has(row.employeeId)) {
      throw new SettingsError("同じ従業員が 2 回入っています。画面を読み込み直してください", {
        field: `items.${index}.employeeId`,
      });
    }
    rows.set(row.employeeId, { row, index });
  });
  const missing = employees.find((employee) => !rows.has(employee.id));
  if (missing) {
    throw new SettingsError(
      `従業員「${missing.name}」の入力がありません。従業員が増えたときは画面を読み込み直してください`,
    );
  }

  const run = { paymentDate: data.paymentDate, premiumMonth, wageCutoffDate: data.wageCutoffDate };
  const tables = requestedTables(data.tableIds, run);
  checkPreviewInsurance(tables, insurance);
  const officerWarnings: string[] = [];
  function calculateItem(
    employee: EmployeeRecord,
    row: ParsedPayrollRun["items"][number],
    index: number,
  ): PayrollRunItem {
    const entered = new Map(row.allowances.map(({ id, amount }) => [id, amount]));
    if (
      entered.size !== row.allowances.length ||
      [...entered.keys()].some((id) => !variableIds.has(id))
    ) {
      throw new SettingsError("変動の手当・控除が変更されています。画面を読み込み直してください", {
        field: `items.${index}`,
      });
    }
    const afterLeave = isAfterLeave(employee, data.payMonth);
    let proration;
    try {
      proration = prorationFor(
        data.payMonth,
        employee.hiredOn,
        employee.leftOn,
        afterLeave ? "none" : settings.proration,
        settings.weekdays,
        data.daysOff,
        data.extraWorkdays,
      );
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new SettingsError(error.message);
    }
    if (
      afterLeave &&
      allowances.some(
        (a) => a.fixed && (allowanceDefaults.get(`${employee.id}:${a.id}`) ?? 0n) > 0n,
      )
    )
      officerWarnings.push(`${employee.name} · 登録した手当は含めていません`);
    const registeredAllowances = allowances.map(
      ({
        id,
        name,
        kind,
        fixed,
        taxable,
        socialInsurance,
        employmentInsurance,
        attendanceTreatment,
      }) => ({
        id,
        name,
        kind,
        fixed,
        taxable,
        socialInsurance,
        employmentInsurance,
        attendanceTreatment,
        amount: entered.get(id) ?? allowanceDefaults.get(`${employee.id}:${id}`) ?? 0n,
      }),
    );
    const paidAllowances = afterLeave
      ? registeredAllowances.map((a) => (a.fixed ? { ...a, amount: 0n } : a))
      : registeredAllowances;
    const summary = employee.kind === "employee" ? attendanceById.get(employee.id) : undefined;
    const breakdown = payForRow(
      employee,
      row,
      index,
      data.payMonth,
      summary,
      paidAllowances,
      proration,
      afterLeave
        ? registeredAllowances.filter((a) => a.attendanceTreatment !== "fixed_overtime")
        : paidAllowances,
      data.paymentDate,
    );
    if (
      [
        breakdown.taxablePay,
        breakdown.employmentWages,
        breakdown.socialRemuneration,
        breakdown.fixedRemuneration,
      ].some((amount) => amount < 0n)
    ) {
      throw new SettingsError(`${employee.name}: 控除が給与の対象額を超えています`, {
        field: `items.${index}`,
      });
    }
    const agreed = officerAmounts.get(employee.id);
    if (employee.kind === "officer" && agreed !== undefined && agreed !== row.taxablePay) {
      officerWarnings.push(
        `${employee.name}の報酬が改定履歴の ${formatYen(agreed)} 円と異なります。`,
      );
    }
    const leave = absences.get(employee.id) ?? [];
    const normalCoverage = monthlyCoverage(employee, premiumMonth, data.payMonth, runs);
    const exempt =
      (normalCoverage.health || normalCoverage.pension) &&
      monthlyLeaveExemption(leave, premiumMonth);
    const extraPremium = extraPremiumOf(employee, data.payMonth, data.premiumTiming, leave);
    const municipality = residentTax.municipalities.get(employee.id);
    const input: PayrollRunItemInput = {
      breakdown,
      shortTime: employee.shortTime,
      ...(municipality && row.residentTax > 0n ? { residentTaxMunicipality: municipality } : {}),
      taxablePay: breakdown.taxablePay,
      nonTaxablePay: breakdown.nonTaxablePay,
      residentTax: row.residentTax,
      standardRemuneration: {
        health: remuneration.has(employee.id)
          ? (remuneration.get(employee.id)?.health ?? 0n)
          : (employee.healthSmr ?? 0n),
        pension: remuneration.has(employee.id)
          ? (remuneration.get(employee.id)?.pension ?? 0n)
          : (employee.pensionSmr ?? 0n),
      },
      coverage: coverageAfterLeave(normalCoverage, exempt),
      ...(exempt ? { socialInsuranceExempt: true } : {}),
      taxColumn: taxColumnOf(employee),
      adjustments: {
        incomeTax: row.incomeTaxAdjustment,
        socialInsurance: row.socialInsuranceAdjustment,
      },
      ...(extraPremium ? { extraPremium } : {}),
    };
    try {
      const result = calculatePayroll(
        payrollInputOf(run, { kind: employee.kind, input }, tables),
        insurance,
      );
      if (breakdown.postTaxDeductions > 0n && result.netPay < 0n) {
        throw new SettingsError(`${employee.name}: 控除が差引支給額を超えています`, {
          field: `items.${index}`,
        });
      }
      return {
        employeeId: employee.id,
        name: employee.name,
        kind: employee.kind,
        input,
        adjustmentNote:
          row.salaryCorrection === 0n
            ? row.adjustmentNote
            : `${row.adjustmentNote ?? ""}（課税支給の訂正 ${formatYen(row.salaryCorrection)} 円）`,
        result,
      };
    } catch (error) {
      if (error instanceof PayrollInputError) throw itemInputError(error, index, employee.name);
      throw error;
    }
  }

  const items: PayrollRunItem[] = [];
  const issues: PayrollRowIssue[] = [];
  for (const employee of employees) {
    const { row, index } = rows.get(employee.id)!;
    const person = { employeeId: employee.id, name: employee.name };
    const path = `items.${index}`;
    if ("issues" in row) {
      for (const issue of row.issues) {
        issues.push({ ...person, field: [path, ...issue.path].join("."), message: issue.message });
      }
      continue;
    }
    try {
      items.push(calculateItem(employee, row, index));
    } catch (error) {
      if (!preview) throw error;
      const problems =
        error instanceof PayrollInputError
          ? error.issues
          : error instanceof SettingsError
            ? [error]
            : [];
      if (
        !problems.length ||
        problems.some(({ field }) => field !== path && !field?.startsWith(path + "."))
      ) {
        throw error;
      }
      for (const { field, message } of problems) {
        issues.push({ ...person, field: field ?? path, message });
      }
    }
  }
  if (issues.length) {
    // Missing rows can prevent the calculator from looking up the applicable tables.
    findWithholdingTable(data.paymentDate);
    findKenpoTable(premiumMonth, insurance.kenpoPrefecture);
    findPensionTable(premiumMonth);
    if (employees.some((employee) => employee.employmentInsured)) {
      findEmploymentInsuranceTable(
        yearMonthOf(data.wageCutoffDate ?? data.paymentDate),
        insurance.employmentInsuranceBusiness,
      );
    }
    return { kind: "partial", premiumMonth, items, issues };
  }

  const tableIds = tableIdsOf(items.map((item) => item.result));
  const summary = summarizePayrollRun({
    payMonth: data.payMonth,
    premiumMonth,
    withholdingSpecialDue: data.withholdingSpecialDue,
    residentTaxSpecialDue: data.residentTaxSpecialDue,
    items,
  });
  const commute = await db.account.findUnique({
    where: { code: PAYROLL_ACCOUNT_CODES.commute },
    select: { defaultTaxCategoryCode: true },
  });
  const entries = buildPayrollEntries({
    payMonth: data.payMonth,
    premiumMonth,
    items,
    payFrom: data.payFromWalletId ? "wallet" : "accrued",
    commuteTaxCategoryCode: commute?.defaultTaxCategoryCode ?? "purchase_10",
  });
  if (entries.pay.lines.length === 0) {
    throw new SettingsError("支給も控除もすべて 0 円です。支給する額を入れてください");
  }

  if (data.expected) {
    const differences = [
      ["総支給", data.expected.grossPay, summary.grossPay],
      ["差引支給", data.expected.netPay, summary.netPay],
      ["会社負担", data.expected.employerTotal, summary.socialInsuranceEmployer],
    ] as const;
    const changed = differences.filter(([, expected, actual]) => expected !== actual);
    if (changed.length > 0) {
      throw new SettingsError(
        `計算の結果が確認した内容と変わりました（${changed
          .map(
            ([label, expected, actual]) =>
              `${label}の合計 ${formatYen(expected)} 円 → ${formatYen(actual)} 円`,
          )
          .join("、")}）。画面を読み込み直して、もう一度確かめてください`,
      );
    }
  }

  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        data.paymentDate,
        data.wageCutoffDate,
        closings,
        data.payFromWalletId,
        data.premiumTiming,
        data.withholdingSpecialDue,
        data.residentTaxSpecialDue,
        serializePayrollRunItems(items),
        officerWarnings,
      ]),
    )
    .digest("hex");
  if (data.expectedDigest && data.expectedDigest !== digest) {
    throw new SettingsError(
      "確認した内容から計算結果が変わりました。もう一度計算して確かめてください",
    );
  }

  return {
    data,
    residentTaxApprovalLost,
    transitionResidentTaxDeadline,
    premiumMonth,
    employees,
    items,
    tableIds,
    digest,
    officerWarnings,
    summary,
    runs,
    bonuses,
    pay: entries.pay,
    employer: entries.employer,
    socialInsurance: entries.socialInsurance,
    extraSocialInsurance: entries.extraSocialInsurance,
  };
}

/** A deadline of the run being calculated, with this run's share and the total once confirmed. */
export interface PayrollSchedulePreviewRow {
  category: PayrollPaymentCategory;
  categoryLabel: string;
  ruleKey: string;
  title: string;
  dueDate: CalendarDate;
  /** This run's share. */
  amount: Money;
  /** The scheduled total of the deadline with this run (other runs may pay into it too). */
  scheduledTotal: Money;
}

function schedulePreview(plan: RunPlan): PayrollSchedulePreviewRow[] {
  const all = [...plan.runs.map((run) => run.summary), ...plan.bonuses, plan.summary];
  return runPaymentSlots(plan.summary).map(({ slot, amount }) => ({
    category: slot.category,
    categoryLabel: PAYROLL_PAYMENT_CATEGORY_LABELS[slot.category],
    ruleKey: slot.ruleKey,
    title: slot.title,
    dueDate: slot.dueDate,
    amount: amount.total,
    scheduledTotal: scheduleAmount(slot.ruleKey, all).total,
  }));
}

export interface PayrollRowIssue {
  employeeId: string;
  name: string;
  field: string;
  message: string;
}

export interface PartialPayrollPreview {
  kind: "partial";
  premiumMonth: YearMonth;
  items: PayrollRunItem[];
  issues: PayrollRowIssue[];
}

export type PayrollPreview = CompletePayrollPreview | PartialPayrollPreview;

export interface CompletePayrollPreview {
  kind: "complete";
  payMonth: YearMonth;
  premiumMonth: YearMonth;
  paymentDate: CalendarDate;
  premiumTiming: PremiumTiming;
  payFromWalletId: string | null;
  withholdingSpecialDue: boolean;
  residentTaxSpecialDue: boolean;
  /** One per active employee, in the order of the employee list. */
  items: PayrollRunItem[];
  previous: PayrollRunItem[] | null;
  digest: string;
  officerWarnings: string[];
  revisionCandidates: Awaited<ReturnType<typeof payrollRevisionCandidates>>;
  tableIds: PayrollTableIds;
  tables: PayrollTableRefs;
  socialInsurance: SocialInsuranceAggregate;
  /** 退職者の最後の給与で併せて控除する退職月の保険料 (§12.3): one per month, usually none. */
  extraSocialInsurance: { premiumMonth: YearMonth; aggregate: SocialInsuranceAggregate }[];
  totals: PayrollRunTotals;
  entries: { pay: PayrollEntryPreview; employer: PayrollEntryPreview | null };
  schedule: PayrollSchedulePreviewRow[];
  /** Send back as `expected` (with `tableIds`) when confirming what this preview showed. */
  expected: { grossPay: Money; netPay: Money; employerTotal: Money };
}

function previewOf(
  plan: RunPlan,
  revisionCandidates: CompletePayrollPreview["revisionCandidates"],
  entries: { pay: PayrollEntryPreview; employer: PayrollEntryPreview | null },
): CompletePayrollPreview {
  return {
    kind: "complete",
    payMonth: plan.data.payMonth,
    premiumMonth: plan.premiumMonth,
    paymentDate: plan.data.paymentDate,
    premiumTiming: plan.data.premiumTiming,
    payFromWalletId: plan.data.payFromWalletId,
    withholdingSpecialDue: plan.data.withholdingSpecialDue,
    residentTaxSpecialDue: plan.data.residentTaxSpecialDue,
    items: plan.items,
    previous:
      plan.runs.find((run) => run.payMonth === shiftYearMonth(plan.data.payMonth, -1))?.items ??
      null,
    digest: plan.digest,
    officerWarnings: plan.officerWarnings,
    revisionCandidates,
    tableIds: plan.tableIds,
    tables: tableRefsOf(plan.tableIds),
    socialInsurance: plan.socialInsurance,
    extraSocialInsurance: plan.extraSocialInsurance,
    totals: totalsOf(plan.summary),
    entries,
    schedule: schedulePreview(plan),
    expected: {
      grossPay: plan.summary.grossPay,
      netPay: plan.summary.netPay,
      employerTotal: plan.summary.socialInsuranceEmployer,
    },
  };
}

/**
 * The results, the 2 entries and the payment deadlines of a pay run, without writing anything. It
 * runs the confirmation's checks (rules, tables, the ledger's checks of the entries), so what it
 * shows is what `confirmPayrollRun` posts.
 */
export async function previewPayrollRun(db: Db, input: PayrollRunInput): Promise<PayrollPreview> {
  const data = payrollRunPreviewSchema.parse(input);
  const plan = await planRun(db, data, true);
  try {
    const refs = await loadLedgerRefs(db, {
      date: data.paymentDate,
      walletId: data.payFromWalletId,
      lock: false,
      dateField: "paymentDate",
      walletField: "payFromWalletId",
    });
    if ("kind" in plan) {
      const errors = entryPeriodErrors(
        { entryDate: data.paymentDate, kind: "normal" },
        toFiscalYearContext(refs.fiscalYear),
      );
      if (errors.length) throw new LedgerValidationError(errors);
      return plan;
    }
    const context = { date: data.paymentDate, sourceId: "preview", pendingSubAccounts: true };
    const pay = toJournalEntry(plan.pay, refs, context);
    const employer = plan.employer ? toJournalEntry(plan.employer, refs, context) : null;
    assertPostable(pay.entry, refs);
    if (employer) assertPostable(employer.entry, refs);
    const candidates = await payrollRevisionCandidates(db, data.payMonth, plan.runs, plan.items);
    return previewOf(plan, candidates, { pay: pay.preview, employer: employer?.preview ?? null });
  } catch (error) {
    if (error instanceof LedgerValidationError) throw withDateField(error, "paymentDate");
    throw error;
  }
}

/** A confirmed run (読み取りだけ, §6.4). */
export interface PayrollRunDetail {
  id: string;
  payMonth: YearMonth;
  premiumMonth: YearMonth;
  paymentDate: CalendarDate;
  premiumTiming: PremiumTiming;
  /** `null`: 未払金〔給与〕. */
  payFromWallet: { id: string; name: string } | null;
  withholdingSpecialDue: boolean;
  residentTaxSpecialDue: boolean;
  items: PayrollRunItem[];
  tableIds: PayrollTableIds;
  tables: PayrollTableRefs;
  totals: PayrollRunTotals;
  payEntry: EntryRef | null;
  employerEntry: EntryRef | null;
  /** The deadlines this run pays into, with their derived amounts and state. */
  schedule: PayrollScheduleRow[];
  confirmedAt: Date;
  confirmedBy: string;
}

/**
 * 確定 (§5.1): in one transaction — the payroll lock → the checks and the calculation (as the
 * preview) → the sub-accounts of §5.2 → the 2 entries → the `PayrollRun` row → the payment
 * deadlines → the audit log `payroll_run.confirm`.
 */
export async function confirmPayrollRun(
  db: Db,
  input: PayrollRunInput,
  options: ActorOptions,
): Promise<PayrollRunDetail> {
  const entered = payrollRunSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await lockPayrollEmployees(
      tx,
      entered.items.map((item) => item.employeeId),
    );
    const plan = await planRun(tx, entered);
    if ("kind" in plan) throw new Error("Expected a complete payroll plan");
    const { data } = plan;
    if (plan.transitionResidentTaxDeadline) {
      await advanceOpenResidentTaxDeadline(tx, data.payMonth, options.actor);
    }
    if (plan.residentTaxApprovalLost) {
      await tx.payrollSettings.upsert({
        where: { id: 1 },
        create: { id: 1, residentTaxSpecialDue: false },
        update: { residentTaxSpecialDue: false },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "payroll_settings.resident_tax_special_due_lost",
        entity: "payroll_settings",
        entityId: "1",
        after: { payMonth: data.payMonth },
      });
    }
    await assertPaidPaymentsUnchanged(tx, [plan.summary], "payMonth");
    const runId = newId();
    let payEntryId: string;
    let employerEntryId: string | null = null;
    try {
      const refs = await loadLedgerRefs(tx, {
        date: data.paymentDate,
        walletId: data.payFromWalletId,
        lock: true,
        dateField: "paymentDate",
        walletField: "payFromWalletId",
      });
      await ensurePayrollSubAccounts(tx, refs, options);
      const context = { date: data.paymentDate, sourceId: runId, pendingSubAccounts: false };
      const pay = toJournalEntry(plan.pay, refs, context);
      payEntryId = (
        await postJournalEntryInTransaction(
          tx,
          { ...pay.entry, fiscalYearId: refs.fiscalYear.id },
          options,
        )
      ).id;
      if (plan.employer) {
        const employer = toJournalEntry(plan.employer, refs, context);
        employerEntryId = (
          await postJournalEntryInTransaction(
            tx,
            { ...employer.entry, fiscalYearId: refs.fiscalYear.id },
            options,
          )
        ).id;
      }
    } catch (error) {
      if (error instanceof LedgerValidationError) throw withDateField(error, "paymentDate");
      throw error;
    }

    const cutoff = data.wageCutoffDate ?? data.paymentDate;
    const company = await tx.company.findFirst({ select: { paidLeaveEnabled: true } });
    const leaveBalances: Record<string, number | { days: number; minutes: number }> = {};
    if (company?.paidLeaveEnabled) {
      const ids = plan.items
        .filter((item) => item.kind === "employee")
        .map((item) => item.employeeId)
        .sort();
      for (const id of ids) await tx.$queryRaw`SELECT id FROM employee WHERE id = ${id} FOR UPDATE`;
      const settings = await settingsOf(tx);
      const employees = await tx.employee.findMany({
        where: { id: { in: ids } },
        select: { id: true, workTerms: true },
      });
      const records = await leaveRecordsByEmployee(tx, ids);
      for (const { id, workTerms } of employees) {
        const { grants, uses } = records.get(id)!;
        const { remaining, remainingMinutes } = leaveBalance(
          grants,
          uses,
          cutoff,
          cutoff,
          leaveDayMinutes(effectiveTerms(settings, workTerms)),
        );
        leaveBalances[id] = remainingMinutes
          ? { days: remaining, minutes: remainingMinutes }
          : remaining;
      }
    }
    await tx.payrollRun
      .create({
        data: {
          id: runId,
          payMonth: data.payMonth,
          paymentDate: toDbDate(data.paymentDate),
          wageCutoffDate: toDbDate(cutoff),
          ...(company?.paidLeaveEnabled ? { leaveBalances } : {}),
          attendanceTableId: findAttendancePremiumTable(data.payMonth).id,
          premiumTiming: data.premiumTiming,
          premiumMonth: plan.premiumMonth,
          payFromWalletId: data.payFromWalletId,
          withholdingSpecialDue: data.withholdingSpecialDue,
          residentTaxSpecialDue: data.residentTaxSpecialDue,
          tableIds: serializePayrollTableIds(plan.tableIds) as Prisma.InputJsonValue,
          items: serializePayrollRunItems(plan.items) as Prisma.InputJsonValue,
          payEntryId,
          employerEntryId,
          confirmedBy: options.actor,
        },
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new SettingsError(
            `${yearMonthLabel(data.payMonth)}の支給か ${yearMonthLabel(plan.premiumMonth)}分の社会保険料は確定済みです。画面を読み込み直してください`,
            { field: "payMonth" },
          );
        }
        throw error;
      });

    const paymentSlots = runPaymentSlots(plan.summary).map(({ slot }) => slot);
    if (
      plan.summary.grossPay > 0n &&
      !paymentSlots.some(({ category }) => category === "withholding")
    ) {
      paymentSlots.push(withholdingSlot(data.payMonth, data.withholdingSpecialDue));
    }
    for (const slot of paymentSlots) {
      const existing = await tx.calendarItem.findFirst({
        where: { fiscalYearId: null, ruleKey: slot.ruleKey },
      });
      if (existing?.completedAt) {
        throw new SettingsError(
          `「${existing.title}」は納付済みにしています。この支給の分を同じ納付に足せないので、納期の特例の設定か支払日を確かめてください`,
          {
            field:
              slot.category === "withholding" ? "withholdingSpecialDue" : "residentTaxSpecialDue",
          },
        );
      }
      if (!existing) {
        await tx.calendarItem.create({
          data: {
            id: newId(),
            fiscalYearId: null,
            kind: "payment",
            title: slot.title,
            dueDate: toDbDate(slot.dueDate),
            ruleKey: slot.ruleKey,
          },
        });
      }
    }

    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_run.confirm",
      entity: "payroll_run",
      entityId: runId,
      after: {
        payMonth: data.payMonth,
        paymentDate: data.paymentDate,
        premiumTiming: data.premiumTiming,
        premiumMonth: plan.premiumMonth,
        payFromWalletId: data.payFromWalletId,
        withholdingSpecialDue: data.withholdingSpecialDue,
        residentTaxSpecialDue: data.residentTaxSpecialDue,
        tableIds: plan.tableIds,
        payEntryId,
        employerEntryId,
        employeeIds: plan.items.map((item) => item.employeeId),
        totals: totalsOf(plan.summary),
      },
    });

    await tx.payrollEditDraft.deleteMany({ where: { payMonth: data.payMonth } });
    const detail = await getPayrollRun(tx, runId);
    if (!detail) throw new Error(`payroll run ${runId} disappeared`);
    return detail;
  });
}

// ---------------------------------------------------------------------------------------------
// 支給の計算の初期値 (§6.3)
// ---------------------------------------------------------------------------------------------

export interface PayrollRunItemValues {
  employeeId: string;
  taxablePay: Money | null;
  /** 誤りを翌月以降の給与に加算・減算する額。 */
  salaryCorrection?: Money;
  allowances?: { id: string; amount: Money }[];
  /** `null`: counted from the attendance (a daily commuting allowance). */
  commuteAllowance: Money | null;
  residentTax: Money;
  incomeTaxAdjustment: Money;
  socialInsuranceAdjustment: Money;
  adjustmentNote: string | null;
}

/** A complete input of `previewPayrollRun` / `confirmPayrollRun`, typed. */
export interface PayrollRunValues {
  wageCutoffDate?: CalendarDate | null;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  premiumTiming: PremiumTiming;
  payFromWalletId: string | null;
  withholdingSpecialDue: boolean;
  residentTaxSpecialDue: boolean;
  items: PayrollRunItemValues[];
  tableIds?: PayrollTableIds | null;
  expected?: { grossPay: Money; netPay: Money; employerTotal: Money } | null;
}

export interface PayrollDraftEmployee {
  afterLeave: boolean;
  employee: EmployeeRecord;
  calculatedBase: Money | null;
  calculatedCommute: Money | null;
  /** Coverage in the draft's premium month (介護・厚年・健保 by age, from 資格取得日). */
  coverage: PayrollCoverage;
  /** 退職者の最後の給与で併せて控除する退職月 (§12.3), `null` otherwise. */
  extraPremiumMonth: YearMonth | null;
}

export interface PayrollDraft {
  payMonth: YearMonth;
  settings: Awaited<ReturnType<typeof getPayrollSettings>>;
  allowances: { id: string; name: string; fixed: boolean; kind: "payment" | "deduction" }[];
  /** Set when the month is confirmed already (the screen then opens the run). */
  confirmedRunId: string | null;
  /** The settings and the employees' defaults, ready for `previewPayrollRun`. */
  input: PayrollRunValues;
  premiumMonth: YearMonth;
  /** The premium timing is fixed by the first run. */
  premiumTimingLocked: boolean;
  employees: PayrollDraftEmployee[];
  /** The active wallets that can pay (支払元). */
  wallets: { id: string; name: string }[];
}

/**
 * The defaults of 支給の計算 for `payMonth`: the active employees with their monthly amounts, and
 * the previous run's settings (支払日 on the previous run's day of the month, 25 on the first run).
 */
export async function loadPayrollDraft(db: Db, payMonth: string): Promise<PayrollDraft> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(payMonth)) {
    throw new SettingsError("支給月は 2026-12 の形にしてください", { field: "payMonth" });
  }
  const month = payMonth as YearMonth;
  const runs = await db.payrollRun.findMany({ orderBy: { payMonth: "asc" } });
  const confirmed = runs.find((run) => run.payMonth === month);
  const previous = [...runs].reverse().find((run) => run.payMonth < month) ?? null;
  const premiumTiming: PremiumTiming = runs[0]?.premiumTiming ?? "next_month";
  const premiumMonth = premiumMonthFor(month, premiumTiming);
  const { year, month: monthNumber } = yearMonthParts(month);
  const lastDay = dateParts(lastDayOfMonth(year, monthNumber)).day;
  const previousDay = previous ? dateParts(fromDbDate(previous.paymentDate)).day : 25;
  const day = previousDay > lastDay ? lastDay : previousDay;
  const paymentDate = dateOf(year, monthNumber, day);
  const saved = await payrollClosings(db, month);
  const wageCutoffDate = saved[0]?.end ?? (await configuredCutoff(db, paymentDate, previous));

  const wallets = await db.wallet.findMany({
    where: { isActive: true },
    orderBy: [{ createdAt: "asc" }],
    select: { id: true, name: true },
  });
  const payFromWalletId =
    previous?.payFromWalletId && wallets.some((wallet) => wallet.id === previous.payFromWalletId)
      ? previous.payFromWalletId
      : null;
  const [summaries, settings, allowances, rows, officerAmounts, residentTax] = await Promise.all([
    db.attendanceSummary.findMany({ where: { payMonth: month } }),
    getPayrollSettings(db),
    listPayrollAllowances(db),
    db.employee.findMany({
      where: { OR: [{ isActive: true }, { leftOn: { not: null } }] },
      include: { profile: { select: { residentTaxStart: true, residentTaxAmount: true } } },
    }),
    officerAmountsAt(db, month),
    residentTaxDefaults(db, month),
  ]);
  const summaryById = new Map(summaries.map((row) => [row.employeeId, attendanceInput(row)]));
  const employees = monthlyEmployees(
    rows.sort(employeeOrder).map((row) => {
      const employee = toEmployeeRecord(row);
      const transfer = row.profile;
      if (
        transfer?.residentTaxStart &&
        transfer.residentTaxStart <= month &&
        transfer.residentTaxAmount !== null
      ) {
        employee.residentTax = transfer.residentTaxAmount;
      }
      return employee;
    }),
    month,
    summaryById,
  );
  const absences = await absencesByEmployee(
    db,
    employees.map(({ id }) => id),
  );
  const confirmedRuns = employees.some((e) => isAfterLeave(e, month)) ? runs.map(toStoredRun) : [];
  return {
    payMonth: month,
    settings,
    allowances: allowances.map(({ id, name, fixed, kind }) => ({ id, name, fixed, kind })),
    confirmedRunId: confirmed?.id ?? null,
    input: {
      payMonth: month,
      paymentDate,
      wageCutoffDate,
      premiumTiming,
      payFromWalletId,
      withholdingSpecialDue:
        settings.withholdingSpecialDue ?? previous?.withholdingSpecialDue ?? false,
      residentTaxSpecialDue:
        employees.length < 10 &&
        (settings.residentTaxSpecialDue ?? previous?.residentTaxSpecialDue ?? false),
      items: employees.map((employee) => ({
        employeeId: employee.id,
        taxablePay:
          employee.kind === "officer"
            ? (officerAmounts.get(employee.id) ?? employee.basePay)
            : employee.payType === "monthly" && !isAfterLeave(employee, month)
              ? employee.basePay
              : null,
        allowances: allowances
          .filter(({ fixed }) => !fixed)
          .map(({ id, employeeAllowances }) => ({
            id,
            amount: isAfterLeave(employee, month)
              ? 0n
              : (employeeAllowances.find((row) => row.employeeId === employee.id)?.amount ?? 0n),
          })),
        commuteAllowance: employee.commuteDaily
          ? null
          : isAfterLeave(employee, month)
            ? 0n
            : employee.commuteAllowance,
        residentTax: isAfterLeave(employee, month)
          ? 0n
          : (residentTax.amounts.get(employee.id) ?? employee.residentTax),
        incomeTaxAdjustment: 0n,
        salaryCorrection: 0n,
        socialInsuranceAdjustment: 0n,
        adjustmentNote: null,
      })),
    },
    premiumMonth,
    premiumTimingLocked: runs.length > 0,
    employees: employees.map((employee) => ({
      employee,
      afterLeave: isAfterLeave(employee, month),
      ...calculatedAmounts(employee, summaryById.get(employee.id)),
      coverage: coverageAfterLeave(
        monthlyCoverage(employee, premiumMonth, month, confirmedRuns),
        monthlyLeaveExemption(absences.get(employee.id) ?? [], premiumMonth),
      ),
      extraPremiumMonth:
        extraPremiumOf(employee, month, premiumTiming, absences.get(employee.id))?.premiumMonth ??
        null,
    })),
    wallets,
  };
}

// ---------------------------------------------------------------------------------------------
// History, detail and payslip (§6.4・§6.5・§6.6)
// ---------------------------------------------------------------------------------------------

export interface PayrollRunListRow {
  id: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  premiumMonth: YearMonth;
  totals: PayrollRunTotals;
  payEntry: EntryRef | null;
  employerEntry: EntryRef | null;
  confirmedAt: Date;
}

/** 支給の履歴, newest first. */
export async function listPayrollRuns(db: Db): Promise<PayrollRunListRow[]> {
  const runs = (await loadRuns(db)).reverse();
  const refs = await entryRefs(
    db,
    runs.flatMap((run) => [run.row.payEntryId, run.row.employerEntryId]),
  );
  return runs.map((run) => ({
    id: run.row.id,
    payMonth: run.payMonth,
    paymentDate: run.paymentDate,
    premiumMonth: run.premiumMonth,
    totals: totalsOf(run.summary),
    payEntry: refs.get(run.row.payEntryId) ?? null,
    employerEntry: run.row.employerEntryId ? (refs.get(run.row.employerEntryId) ?? null) : null,
    confirmedAt: run.row.confirmedAt,
  }));
}

/** A confirmed run, or `null` when there is none with this id. */
export async function getPayrollRun(db: Db, id: string): Promise<PayrollRunDetail | null> {
  const row = await db.payrollRun.findUnique({ where: { id } });
  if (!row) return null;
  const run = toStoredRun(row);
  const [refs, wallet, schedule] = await Promise.all([
    entryRefs(db, [row.payEntryId, row.employerEntryId]),
    row.payFromWalletId
      ? db.wallet.findUnique({
          where: { id: row.payFromWalletId },
          select: { id: true, name: true },
        })
      : Promise.resolve(null),
    listPayrollSchedule(db),
  ]);
  const ruleKeys = new Set(runPaymentSlots(run.summary).map(({ slot }) => slot.ruleKey));
  return {
    id: row.id,
    payMonth: run.payMonth,
    premiumMonth: run.premiumMonth,
    paymentDate: run.paymentDate,
    premiumTiming: row.premiumTiming,
    payFromWallet: wallet,
    withholdingSpecialDue: row.withholdingSpecialDue,
    residentTaxSpecialDue: row.residentTaxSpecialDue,
    items: run.items,
    tableIds: run.tableIds,
    tables: tableRefsOf(run.tableIds),
    totals: totalsOf(run.summary),
    payEntry: refs.get(row.payEntryId) ?? null,
    employerEntry: row.employerEntryId ? (refs.get(row.employerEntryId) ?? null) : null,
    schedule: schedule.filter((item) => ruleKeys.has(item.ruleKey)),
    confirmedAt: row.confirmedAt,
    confirmedBy: row.confirmedBy,
  };
}

/** 給与明細 (§6.5): A4 一枚の項目. */
export interface Payslip {
  leaveRemaining?: number | { days: number; minutes: number };
  runId: string;
  companyName: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  employee: { id: string; name: string; kind: WorkerKind };
  breakdown?: PayrollRunItemInput["breakdown"];
  pay: { taxablePay: Money; commuteAllowance: Money; grossPay: Money };
  deductions: {
    /** 健康保険（介護・子ども・子育て支援金を含む）の本人負担 */
    health: Money;
    pension: Money;
    employmentInsurance: Money;
    /** 所得税 of the table (the adjustment is separate) */
    incomeTax: Money;
    residentTax: Money;
    adjustments: { incomeTax: Money; socialInsurance: Money };
    /** 退職月の社会保険料 (22-payroll §12.3: the final pay of a month-end leaver), `null` otherwise. */
    extraPremium: { premiumMonth: YearMonth; health: Money; pension: Money } | null;
    total: Money;
  };
  netPay: Money;
  yearEndDelta?: Money;
  reference: {
    /** `null` when not covered in the premium month. */
    healthSmr: Money | null;
    pensionSmr: Money | null;
    taxColumn: TaxColumn;
    premiumMonth: YearMonth;
    coverage: PayrollCoverage;
    socialInsuranceExempt: boolean;
    adjustmentNote: string | null;
  };
}

/** The payslip of one person of a confirmed run, or `null`. Names are as at confirmation. */
export async function loadPayslip(
  db: Db,
  runId: string,
  employeeId: string,
): Promise<Payslip | null> {
  const row = await db.payrollRun.findUnique({ where: { id: runId } });
  if (!row) return null;
  const run = toStoredRun(row);
  const item = run.items.find((candidate) => candidate.employeeId === employeeId);
  if (!item) return null;
  const company = await db.company.findFirst({ select: { name: true } });
  const { input, result } = item;
  const delta = await postedYearEndDelta(db, "monthly", runId, employeeId);
  const leaveRemaining = (
    row.leaveBalances as Record<string, number | { days: number; minutes: number }> | null
  )?.[employeeId];
  return {
    runId: row.id,
    companyName: company?.name ?? "",
    ...(leaveRemaining !== undefined ? { leaveRemaining } : {}),
    payMonth: run.payMonth,
    paymentDate: run.paymentDate,
    employee: { id: item.employeeId, name: item.name, kind: item.kind },
    ...(input.breakdown ? { breakdown: input.breakdown } : {}),
    pay: {
      taxablePay: input.taxablePay,
      commuteAllowance: input.breakdown?.commutePay ?? input.nonTaxablePay,
      grossPay: result.grossPay,
    },
    deductions: {
      health: result.socialInsurance.health.employee,
      pension: result.socialInsurance.pension.employee,
      employmentInsurance: result.employmentInsurance?.employee ?? 0n,
      incomeTax: result.incomeTax,
      residentTax: result.residentTax,
      adjustments: result.adjustments,
      extraPremium: result.extraPremium
        ? {
            premiumMonth: result.extraPremium.premiumMonth,
            health: result.extraPremium.socialInsurance.health.employee,
            pension: result.extraPremium.socialInsurance.pension.employee,
          }
        : null,
      total: result.totalDeductions,
    },
    netPay: result.netPay - delta,
    ...(delta !== 0n ? { yearEndDelta: delta } : {}),
    reference: {
      healthSmr: input.coverage.health ? input.standardRemuneration.health : null,
      pensionSmr: input.coverage.pension ? input.standardRemuneration.pension : null,
      taxColumn: input.taxColumn,
      premiumMonth: run.premiumMonth,
      coverage: input.coverage,
      socialInsuranceExempt: input.socialInsuranceExempt ?? false,
      adjustmentNote: item.adjustmentNote,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 納付の予定 (§7) and 納付 (§5.4)
// ---------------------------------------------------------------------------------------------

export interface PayrollScheduleRow {
  /** The calendar item. */
  id: string;
  category: PayrollPaymentCategory;
  categoryLabel: string;
  ruleKey: string;
  title: string;
  dueDate: CalendarDate;
  /** Derived from the confirmed runs (§7.2). */
  amount: Money;
  /** 預り金 part (all of it for 源泉所得税・住民税; the employee share for 社会保険料). */
  withheld: Money;
  /** 未払費用〔社会保険料〕 part (社会保険料 only). */
  employer: Money;
  /** The pay months of the monthly runs paying into it. */
  payMonths: YearMonth[];
  /** The pay months of the bonus runs paying into it (22-payroll §10.4). */
  bonusMonths: YearMonth[];
  /** The months of the 年末調整 settlements in it (§11.4: the December run's month). */
  yearEndMonths: YearMonth[];
  /** What the runs add up to before the carry-over (negative after a large refund). */
  derived: Money;
  /** 源泉所得税: an earlier deadline's refund taken off this one (充当). */
  refundApplied: Money;
  /** 源泉所得税: the refund left after this deadline (翌月以降の源泉所得税から充当). */
  refundCarried: Money;
  completedAt: Date | null;
  completedBy: string | null;
  /** The entry `postPayrollPayment` made, when it was registered here. */
  paymentEntry: EntryRef | null;
}

export function scheduleRowOf(
  item: CalendarItem,
  amounts: ReadonlyMap<string, ScheduledPayment>,
  paymentEntry: EntryRef | null,
): PayrollScheduleRow | null {
  const category = item.ruleKey ? paymentCategoryOfRuleKey(item.ruleKey) : null;
  if (!category || !item.ruleKey) return null;
  const derived = scheduleAmount(item.ruleKey, []);
  const amount = amounts.get(item.ruleKey) ?? {
    ...derived,
    derived: 0n,
    refundApplied: 0n,
    refundCarried: 0n,
  };
  return {
    id: item.id,
    category,
    categoryLabel: PAYROLL_PAYMENT_CATEGORY_LABELS[category],
    ruleKey: item.ruleKey,
    title: item.title,
    dueDate: fromDbDate(item.dueDate),
    amount: amount.total,
    withheld: amount.withheld,
    employer: amount.employer,
    payMonths: amount.payMonths,
    bonusMonths: amount.bonusMonths,
    yearEndMonths: amount.yearEndMonths,
    derived: amount.derived,
    refundApplied: amount.refundApplied,
    refundCarried: amount.refundCarried,
    completedAt: item.completedAt,
    completedBy: item.completedBy,
    paymentEntry,
  };
}

/** 納付の予定: every deadline made by the pay runs, by due date, with derived amounts and state. */
export async function listPayrollSchedule(db: Db): Promise<PayrollScheduleRow[]> {
  const { items, amounts } = await loadPayrollPayments(db);
  const entries = await db.journalEntry.findMany({
    where: {
      sourceKind: "payroll",
      sourceId: { in: items.map((item) => item.id) },
      status: "posted",
      reversalOfId: null,
    },
    select: { id: true, no: true, entryDate: true, sourceId: true },
    orderBy: { createdAt: "desc" },
  });
  const paymentEntries = new Map<string, EntryRef>();
  for (const entry of entries) {
    if (entry.sourceId && !paymentEntries.has(entry.sourceId)) {
      paymentEntries.set(entry.sourceId, {
        id: entry.id,
        no: entry.no,
        entryDate: fromDbDate(entry.entryDate),
      });
    }
  }
  return items
    .map((item) => scheduleRowOf(item, amounts, paymentEntries.get(item.id) ?? null))
    .filter((row): row is PayrollScheduleRow => row !== null)
    .sort(
      (a, b) =>
        (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) ||
        PAYROLL_PAYMENT_CATEGORIES.indexOf(a.category) -
          PAYROLL_PAYMENT_CATEGORIES.indexOf(b.category),
    );
}

interface PaymentPlan {
  item: CalendarItem;
  category: PayrollPaymentCategory;
  scheduled: PaymentAmount;
  paid: Money;
  plan: PayrollEntryPlan;
  data: ParsedPayrollPayment;
}

async function lockCalendarItem(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "calendar_item" WHERE "id" = ${id} FOR UPDATE`;
}

/** The open payroll deadline `id`, or an owner-facing error. */
async function openPayrollItem(db: Db, id: string, field: string): Promise<CalendarItem> {
  const item = await db.calendarItem.findUnique({ where: { id } });
  const category = item?.ruleKey ? paymentCategoryOfRuleKey(item.ruleKey) : null;
  if (!item || !category || item.fiscalYearId !== null) {
    throw new SettingsError("納付の予定が見つかりません。画面を読み込み直してください", { field });
  }
  if (item.completedAt) {
    throw new SettingsError(`「${item.title}」は納付済みです`, { field });
  }
  return item;
}

async function planPayment(db: Db, data: ParsedPayrollPayment): Promise<PaymentPlan> {
  const item = await openPayrollItem(db, data.calendarItemId, "calendarItemId");
  const category = paymentCategoryOfRuleKey(item.ruleKey ?? "");
  if (!category) throw new Error("unreachable: checked by openPayrollItem");
  const payment = (await loadPayrollPayments(db)).amounts.get(item.ruleKey ?? "");
  const scheduled: PaymentAmount = {
    total: payment?.total ?? 0n,
    withheld: payment?.withheld ?? 0n,
    employer: payment?.employer ?? 0n,
  };
  if (scheduled.total <= 0n) {
    throw new SettingsError(
      `「${item.title}」の納付予定の額は ${formatYen(scheduled.total)} 円です。納付する額がないので「納付済みにする」で片付けてください`,
    );
  }
  const label = PAYROLL_PAYMENT_CATEGORY_LABELS[category];
  if (category !== "social_insurance" && data.amount !== null && data.amount !== scheduled.total) {
    throw new SettingsError(
      `${label}は納付予定の額（${formatYen(scheduled.total)} 円）で登録します。実際に払った額が違うときは、登録した後に取引で直してください`,
      { field: "amount" },
    );
  }
  const paid = data.amount ?? scheduled.total;
  return {
    item,
    category,
    scheduled,
    paid,
    plan: buildPaymentEntry({ category, description: item.title, scheduled, paid }),
    data,
  };
}

export interface PayrollPaymentPreview {
  item: PayrollScheduleRow;
  paid: Money;
  /** 社会保険料: paid − scheduled, booked on 5220 法定福利費 (0 for the others). */
  difference: Money;
  entry: PayrollEntryPreview;
}

/** What `postPayrollPayment` would post (the 法定福利費 line of a 社会保険料 difference included). */
export async function previewPayrollPayment(
  db: Db,
  input: PayrollPaymentInput,
): Promise<PayrollPaymentPreview> {
  const payment = await planPayment(db, payrollPaymentSchema.parse(input));
  try {
    const refs = await loadLedgerRefs(db, {
      date: payment.data.paymentDate,
      walletId: payment.data.walletId,
      lock: false,
      dateField: "paymentDate",
      walletField: "walletId",
    });
    const { entry, preview } = toJournalEntry(payment.plan, refs, {
      date: payment.data.paymentDate,
      sourceId: payment.item.id,
      pendingSubAccounts: true,
    });
    assertPostable(entry, refs);
    const row = scheduleRowOf(payment.item, (await loadPayrollPayments(db)).amounts, null);
    if (!row) throw new Error("unreachable: a payroll deadline");
    return {
      item: row,
      paid: payment.paid,
      difference: payment.paid - payment.scheduled.total,
      entry: preview,
    };
  } catch (error) {
    if (error instanceof LedgerValidationError) throw withDateField(error, "paymentDate");
    throw error;
  }
}

export interface PayrollPaymentResult {
  item: PayrollScheduleRow;
  entry: EntryRef;
}

/**
 * 納付を登録 (§5.4): posts 預り金 (+ 未払費用〔社会保険料〕, + the difference on 法定福利費) against the
 * wallet on the chosen date and marks the deadline paid, in one transaction. 源泉所得税・住民税 are
 * paid at the scheduled amount; 社会保険料 at the 納入告知額 given (default: the scheduled amount).
 */
export async function postPayrollPayment(
  db: Db,
  input: PayrollPaymentInput,
  options: ActorOptions,
): Promise<PayrollPaymentResult> {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const data = payrollPaymentSchema.parse(input);
    await lockCalendarItem(tx, data.calendarItemId);
    const payment = await planPayment(tx, data);
    let entryRef: EntryRef;
    try {
      const refs = await loadLedgerRefs(tx, {
        date: payment.data.paymentDate,
        walletId: payment.data.walletId,
        lock: true,
        dateField: "paymentDate",
        walletField: "walletId",
      });
      await ensurePayrollSubAccounts(tx, refs, options);
      const { entry } = toJournalEntry(payment.plan, refs, {
        date: payment.data.paymentDate,
        sourceId: payment.item.id,
        pendingSubAccounts: false,
      });
      const posted = await postJournalEntryInTransaction(
        tx,
        { ...entry, fiscalYearId: refs.fiscalYear.id },
        options,
      );
      entryRef = { id: posted.id, no: posted.no, entryDate: posted.entryDate };
    } catch (error) {
      if (error instanceof LedgerValidationError) throw withDateField(error, "paymentDate");
      throw error;
    }
    const completedAt = new Date();
    const updated = await tx.calendarItem.update({
      where: { id: payment.item.id },
      data: { completedAt, completedBy: options.actor },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_payment.post",
      entity: "calendar_item",
      entityId: payment.item.id,
      before: { completedAt: null },
      after: {
        completedAt,
        completedBy: options.actor,
        journalEntryId: entryRef.id,
        walletId: payment.data.walletId,
        paymentDate: payment.data.paymentDate,
        paid: payment.paid,
        scheduled: payment.scheduled,
      },
    });
    const row = scheduleRowOf(updated, (await loadPayrollPayments(tx)).amounts, entryRef);
    if (!row) throw new Error("unreachable: a payroll deadline");
    return { item: row, entry: entryRef };
  });
}

/**
 * 納付済みにする: completes the deadline without posting (the payment was registered from the
 * wallet's statement, S5). Audit log `calendar_item.complete`.
 */
export async function markPayrollPaymentDone(
  db: Db,
  calendarItemId: string,
  options: ActorOptions,
): Promise<PayrollScheduleRow> {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    if (typeof calendarItemId !== "string" || calendarItemId === "" || calendarItemId.length > 64) {
      throw new SettingsError("納付の予定が見つかりません。画面を読み込み直してください");
    }
    await lockCalendarItem(tx, calendarItemId);
    const item = await openPayrollItem(tx, calendarItemId, "calendarItemId");
    const completedAt = new Date();
    const updated = await tx.calendarItem.update({
      where: { id: item.id },
      data: { completedAt, completedBy: options.actor },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "calendar_item.complete",
      entity: "calendar_item",
      entityId: item.id,
      before: { completedAt: null, completedBy: null },
      after: { completedAt, completedBy: options.actor },
    });
    const row = scheduleRowOf(updated, (await loadPayrollPayments(tx)).amounts, null);
    if (!row) throw new Error("unreachable: a payroll deadline");
    return row;
  });
}

/** Apply a confirmed assessment to its premium month, including future months. */
export async function saveStandardRemuneration(
  db: Db,
  input: {
    employeeId: string;
    effectiveMonth: string;
    health: string | null;
    pension: string | null;
  },
  options: ActorOptions,
) {
  if (
    !/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(input.effectiveMonth) ||
    (input.health !== null && !/^[1-9][0-9]*$/.test(input.health)) ||
    (input.pension !== null && !/^[1-9][0-9]*$/.test(input.pension))
  ) {
    throw new SettingsError("対象月と標準報酬月額を確かめてください");
  }
  const month = input.effectiveMonth as YearMonth;
  const health = input.health === null ? null : BigInt(input.health);
  const pension = input.pension === null ? null : BigInt(input.pension);
  if (pension !== null && !findPensionTable(month).grades.some((grade) => grade.smr === pension))
    throw new SettingsError("厚生年金の標準報酬月額を確かめてください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    if (health !== null) {
      const { kenpoPrefecture } = requireInsuranceSettings(await getPayrollSettings(tx));
      if (!findKenpoTable(month, kenpoPrefecture).grades.some((grade) => grade.smr === health))
        throw new SettingsError("健康保険の標準報酬月額を確かめてください");
    }
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId } });
    if (!employee || !employee.socialInsured)
      throw new SettingsError("社会保険の対象者を確認してください");
    const existing = await tx.employeeStandardRemuneration.findUnique({
      where: { employeeId_effectiveMonth: { employeeId: employee.id, effectiveMonth: month } },
    });
    if (existing && existing.health === health && existing.pension === pension) return;
    await tx.employeeStandardRemuneration.upsert({
      where: { employeeId_effectiveMonth: { employeeId: employee.id, effectiveMonth: month } },
      create: { id: newId(), employeeId: employee.id, effectiveMonth: month, health, pension },
      update: { health, pension },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "employee",
      entityId: employee.id,
      action: "employee.standard_remuneration",
      before: existing ? { health: existing.health, pension: existing.pension } : null,
      after: { effectiveMonth: month, health, pension },
    });
  });
}

/** Cancel a payroll deadline and its own payment entry together. */
export async function cancelPayrollPayment(db: Db, id: string, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await lockCalendarItem(tx, id);
    const item = await tx.calendarItem.findUnique({ where: { id } });
    if (
      !item ||
      !item.completedAt ||
      item.fiscalYearId !== null ||
      !item.ruleKey ||
      !paymentCategoryOfRuleKey(item.ruleKey)
    ) {
      throw new SettingsError("納付済みの予定を確認してください");
    }
    const entry = await tx.journalEntry.findFirst({
      where: { sourceKind: "payroll", sourceId: id, status: "posted", reversalOfId: null },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (entry) {
      await voidJournalEntryWithOpenDate(
        tx,
        entry.id,
        {
          reason: "納付の登録を取り消す",
        },
        { ...options, owner: "payroll" },
      );
      const statements = await tx.walletTransaction.findMany({
        where: { cancelledAt: null, journalEntryId: entry.id },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      for (const statement of statements) {
        await reopenWalletTransaction(
          tx,
          statement.id,
          { reason: "給与の納付登録を取り消す" },
          { ...options, payrollDetail: true },
        );
      }
    }
    await tx.calendarItem.update({ where: { id }, data: { completedAt: null, completedBy: null } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_payment.cancel",
      entity: "calendar_item",
      entityId: id,
      before: { completedAt: item.completedAt, journalEntryId: entry?.id ?? null },
      after: { completedAt: null },
    });
    return { title: item.title };
  });
}

export interface PayrollPayoutCandidate {
  sourceKind: "monthly" | "bonus" | "year_end";
  sourceId: string;
  employeeIds: string[];
  /** Employees whose year-end refund is already part of this transfer amount. */
  yearEndRefundEmployeeIds: string[];
  amount: Money;
  paymentDate: CalendarDate;
  name: string;
  /** Existing payroll entry when the run was posted directly to a wallet. */
  journalEntryId: string | null;
  directWalletId: string | null;
}

export async function loadPayrollPayoutCandidates(db: Db): Promise<PayrollPayoutCandidate[]> {
  const [runs, bonuses, payouts, yearEnds] = await Promise.all([
    db.payrollRun.findMany(),
    db.payrollBonusRun.findMany(),
    db.payrollPayout.findMany({
      where: { voidedAt: null },
      select: {
        sourceKind: true,
        sourceId: true,
        employeeIds: true,
        yearEndRefundEmployeeIds: true,
      },
    }),
    db.payrollYearEnd.findMany({
      where: { difference: { lt: 0n }, settlementEntry: { status: "posted" } },
      include: { employee: { select: { name: true } } },
    }),
  ]);
  const already = new Map<string, Set<string>>();
  const includedRefunds = new Map<string, Set<string>>();
  for (const payout of payouts) {
    const key = `${payout.sourceKind}:${payout.sourceId}`;
    const people = already.get(key) ?? new Set<string>();
    if (Array.isArray(payout.employeeIds))
      for (const id of payout.employeeIds) if (typeof id === "string") people.add(id);
    already.set(key, people);
    const refundPeople = includedRefunds.get(key) ?? new Set<string>();
    if (Array.isArray(payout.yearEndRefundEmployeeIds))
      for (const id of payout.yearEndRefundEmployeeIds)
        if (typeof id === "string") refundPeople.add(id);
    includedRefunds.set(key, refundPeople);
  }
  const result: PayrollPayoutCandidate[] = [];
  for (const row of runs) {
    const live = await db.journalEntry.findUnique({
      where: { id: row.payEntryId },
      select: { status: true },
    });
    if (live?.status !== "posted") continue;
    const run = toStoredRun(row);
    const unpaid = [];
    for (const item of run.items) {
      const delta = await postedYearEndDelta(db, "monthly", run.row.id, item.employeeId);
      const amount = run.row.payFromWalletId ? item.result.netPay : item.result.netPay - delta;
      if (amount > 0n && !already.get(`monthly:${run.row.id}`)?.has(item.employeeId))
        unpaid.push({
          id: item.employeeId,
          name: item.name,
          amount,
          includesYearEndRefund: !run.row.payFromWalletId && delta < 0n,
        });
    }
    result.push(
      ...unpaid.map((item) => ({
        sourceKind: "monthly" as const,
        sourceId: run.row.id,
        employeeIds: [item.id],
        yearEndRefundEmployeeIds: item.includesYearEndRefund ? [item.id] : [],
        amount: item.amount,
        paymentDate: run.paymentDate,
        name: `${run.payMonth} 給与 · ${item.name}`,
        journalEntryId: run.row.payFromWalletId ? run.row.payEntryId : null,
        directWalletId: run.row.payFromWalletId,
      })),
    );
    const total = unpaid.reduce((sum, item) => sum + item.amount, 0n);
    if (unpaid.length > 1)
      result.push({
        sourceKind: "monthly",
        sourceId: run.row.id,
        employeeIds: unpaid.map((item) => item.id),
        yearEndRefundEmployeeIds: unpaid
          .filter((item) => item.includesYearEndRefund)
          .map((item) => item.id),
        amount: total,
        paymentDate: run.paymentDate,
        name: `${run.payMonth} 給与 · 合計`,
        journalEntryId: run.row.payFromWalletId ? run.row.payEntryId : null,
        directWalletId: run.row.payFromWalletId,
      });
  }
  for (const row of bonuses) {
    const live = await db.journalEntry.findUnique({
      where: { id: row.payEntryId },
      select: { status: true },
    });
    if (live?.status !== "posted") continue;
    const run = toStoredBonusRun(row);
    const unpaid = [];
    for (const item of run.items) {
      const delta = await postedYearEndDelta(db, "bonus", row.id, item.employeeId);
      const amount = run.row.payFromWalletId ? item.result.netPay : item.result.netPay - delta;
      if (amount > 0n && !already.get(`bonus:${row.id}`)?.has(item.employeeId))
        unpaid.push({
          id: item.employeeId,
          name: item.name,
          amount,
          includesYearEndRefund: !run.row.payFromWalletId && delta < 0n,
        });
    }
    result.push(
      ...unpaid.map((item) => ({
        sourceKind: "bonus" as const,
        sourceId: row.id,
        employeeIds: [item.id],
        yearEndRefundEmployeeIds: item.includesYearEndRefund ? [item.id] : [],
        amount: item.amount,
        paymentDate: run.paymentDate,
        name: `${run.payMonth} 賞与 · ${item.name}`,
        journalEntryId: run.row.payFromWalletId ? run.row.payEntryId : null,
        directWalletId: run.row.payFromWalletId,
      })),
    );
    const total = unpaid.reduce((sum, item) => sum + item.amount, 0n);
    if (unpaid.length > 1)
      result.push({
        sourceKind: "bonus",
        sourceId: row.id,
        employeeIds: unpaid.map((item) => item.id),
        yearEndRefundEmployeeIds: unpaid
          .filter((item) => item.includesYearEndRefund)
          .map((item) => item.id),
        amount: total,
        paymentDate: run.paymentDate,
        name: `${run.payMonth} 賞与 · 合計`,
        journalEntryId: run.row.payFromWalletId ? run.row.payEntryId : null,
        directWalletId: run.row.payFromWalletId,
      });
  }
  for (const yearEnd of yearEnds) {
    const sourceKind = yearEnd.settledBonusRunId ? "bonus" : "monthly";
    const sourceId = yearEnd.settledBonusRunId ?? yearEnd.settledRunId;
    if (
      !already.get(`${sourceKind}:${sourceId}`)?.has(yearEnd.employeeId) ||
      includedRefunds.get(`${sourceKind}:${sourceId}`)?.has(yearEnd.employeeId) ||
      already.get(`year_end:${yearEnd.id}`)?.has(yearEnd.employeeId)
    )
      continue;
    result.push({
      sourceKind: "year_end",
      sourceId: yearEnd.id,
      employeeIds: [yearEnd.employeeId],
      yearEndRefundEmployeeIds: [],
      amount: -yearEnd.difference,
      paymentDate: fromDbDate(yearEnd.confirmedAt),
      name: `${yearEnd.year} 年末調整還付 · ${yearEnd.employee.name}`,
      journalEntryId: null,
      directWalletId: null,
    });
  }
  return result;
}

export async function payPayrollFromStatement(
  db: Db,
  input: {
    statementId: string;
    sourceKind: "monthly" | "bonus" | "year_end";
    sourceId: string;
    employeeIds: string[];
  },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${input.statementId} FOR UPDATE`;
    const line = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id: input.statementId },
      include: { wallet: true },
    });
    if (!line || line.status !== "pending" || line.amount >= 0n || !line.wallet.isActive)
      throw new SettingsError("未処理の出金明細を選んでください");
    const candidates = await loadPayrollPayoutCandidates(tx);
    const choice = candidates.find(
      (row) =>
        row.sourceKind === input.sourceKind &&
        row.sourceId === input.sourceId &&
        row.employeeIds.length === input.employeeIds.length &&
        row.employeeIds.every((id) => input.employeeIds.includes(id)),
    );
    if (!choice || choice.amount !== -line.amount)
      throw new SettingsError("給与の支払額が明細と一致しません");
    let entryId = choice.journalEntryId;
    let entryNo: number;
    if (choice.directWalletId) {
      if (choice.directWalletId !== line.walletId || !entryId)
        throw new SettingsError("給与を計上した口座の明細を選んでください");
      const existing = await tx.journalEntry.findUnique({
        where: { id: entryId },
        select: { id: true, no: true, status: true },
      });
      if (!existing || existing.status !== "posted")
        throw new SettingsError("給与の仕訳を確認してください");
      entryNo = existing.no;
    } else {
      const date = fromDbDate(line.txnDate);
      const refs = await loadLedgerRefs(tx, {
        date,
        walletId: line.walletId,
        lock: true,
        dateField: "paymentDate",
        walletField: "walletId",
      });
      await ensurePayrollSubAccounts(tx, refs, options);
      const pay = refs.accounts.get(PAYROLL_ACCOUNT_CODES.accruedPay);
      const subAccountId = refs.subAccounts.get(
        subKey(PAYROLL_ACCOUNT_CODES.accruedPay, PAYROLL_SUB_ACCOUNTS.pay.name),
      );
      const wallet = refs.wallet;
      const walletAccount = refs.walletAccount;
      if (!pay || !subAccountId || !wallet || !walletAccount)
        throw missingAccount(PAYROLL_ACCOUNT_CODES.accruedPay);
      const entry = await postJournalEntryInTransaction(
        tx,
        {
          fiscalYearId: refs.fiscalYear.id,
          entryDate: date,
          description: `給与の支払 ${yearMonthLabel(parseYearMonth(choice.paymentDate.slice(0, 7)))}支給`,
          kind: "normal",
          sourceKind: "payroll",
          sourceId: `payout:${line.id}`,
          lines: [
            {
              side: "debit",
              accountId: pay.id,
              subAccountId,
              amount: choice.amount,
              taxCategoryCode: "na",
              taxAmount: 0n,
            },
            {
              side: "credit",
              accountId: walletAccount.id,
              subAccountId: wallet.subAccountId,
              amount: choice.amount,
              taxCategoryCode: "na",
              taxAmount: 0n,
            },
          ],
        },
        options,
      );
      entryId = entry.id;
      entryNo = entry.no;
    }
    const priorPayout = await tx.payrollPayout.findUnique({
      where: { statementLineId: line.id },
      select: { id: true, voidedAt: true },
    });
    if (priorPayout && priorPayout.voidedAt === null)
      throw new SettingsError("この明細はすでに給与の支払に使われています");
    const payoutData = {
      sourceKind: choice.sourceKind,
      sourceId: choice.sourceId,
      employeeIds: choice.employeeIds,
      yearEndRefundEmployeeIds: choice.yearEndRefundEmployeeIds,
      amount: choice.amount,
      journalEntryId: entryId,
      voidedAt: null,
    };
    if (priorPayout) {
      await tx.payrollPayout.update({ where: { id: priorPayout.id }, data: payoutData });
    } else {
      await tx.payrollPayout.create({
        data: { id: newId(), statementLineId: line.id, ...payoutData },
      });
    }
    await settleWalletTransactionWithEntry(tx, line.id, entryId, options);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll.payout.match",
      entity: "wallet_transaction",
      entityId: line.id,
      after: {
        sourceKind: choice.sourceKind,
        sourceId: choice.sourceId,
        employeeIds: choice.employeeIds,
        journalEntryId: entryId,
      },
    });
    return { id: entryId, no: entryNo };
  });
}

/** Register an exact payroll tax-remittance statement through the same posting path as the schedule. */
export async function payPayrollTaxFromStatement(
  db: Db,
  input: { statementId: string; calendarItemId: string },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await tx.$queryRaw`SELECT "id" FROM "wallet_transaction" WHERE "id" = ${input.statementId} FOR UPDATE`;
    const line = await tx.walletTransaction.findUnique({
      where: { cancelledAt: null, id: input.statementId },
    });
    if (!line || line.status !== "pending" || line.amount >= 0n)
      throw new SettingsError("未処理の出金明細を選んでください");
    const item = (await listPayrollSchedule(tx)).find(
      (row) => row.id === input.calendarItemId && !row.completedAt && row.amount > 0n,
    );
    if (!item || item.amount !== -line.amount)
      throw new SettingsError("納付予定の額が明細と一致しません");
    const result = await postPayrollPayment(
      tx,
      {
        calendarItemId: item.id,
        walletId: line.walletId,
        paymentDate: fromDbDate(line.txnDate),
        amount: null,
      },
      options,
    );
    await settleWalletTransactionWithEntry(tx, line.id, result.entry.id, options);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_payment.match",
      entity: "wallet_transaction",
      entityId: line.id,
      after: { calendarItemId: item.id, journalEntryId: result.entry.id },
    });
    return result.entry;
  });
}
