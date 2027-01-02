import { redactYearEndAuditPayload } from "./audit-redaction";
/**
 * 賞与 (22-payroll §10) and 年末調整 (§11): the bonus run (計算 → 確定), its payslips and what it adds
 * to the payment schedule; the year-end declarations, the year-end adjustment (計算 → 確定 with the
 * settlement entry) and 源泉徴収簿. The statutory reports (§12) follow in this module.
 *
 * - The calculation, the entries, the deadlines and the snapshot are pure functions of
 *   `@niho-finance/payroll` (`bonus.ts`, `year-end.ts`); this layer reads the master data and the
 *   confirmed runs, and posts through the path of the monthly run (`payroll.ts`): the payroll lock,
 *   the fiscal-year lock, `buildVoucherEntry`, `postJournalEntryInTransaction` with
 *   `sourceKind = payroll`.
 * - A confirmed bonus run and a confirmed 年末調整 are append-only (DB triggers). Their 源泉所得税 (and
 *   a bonus's 社会保険料) are derived into the same deadlines as the monthly runs
 *   (`listPayrollSchedule` adds them; a refund larger than its deadline carries over, §11.4).
 */
import { auditPersonalDataAccess } from "./crypto";
import { cipherKey, decryptDeclaration } from "./year-end-submission-data";
import { withholdingDependentCount } from "./payroll-dependents";
import { getPayrollSettings } from "./payroll-settings-read";
import { requireInsuranceSettings, checkPreviewInsurance } from "./payroll-settings";
import {
  dateParts,
  formatYen,
  lastDayOfMonth,
  LedgerValidationError,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import {
  aggregateFeePayments,
  annualSalaryTotals,
  BONUS_WITHHOLDING_METHOD_LABELS,
  buildWithholdingSlip,
  FEE_ACCOUNT_CODES,
  feeLinesOfEntries,
  feeReportTotals,
  inSalaryReportRange,
  inTaxOfficeRange,
  unifiedCsvIssues,
  bonusReportSlot,
  bonusTableIdsOf,
  buildBonusEntries,
  buildYearEndSettlementEntry,
  calculateBonus,
  calculateYearEnd,
  annualReportSlot,
  employedInPayMonth,
  emptyYearEndDeclaration,
  findTableById,
  findYearEndTable,
  insuranceYearOf,
  isTableEffective,
  parseBonusRunItems,
  parseBonusTableIds,
  PAYROLL_BONUS_SUB_ACCOUNTS,
  PAYROLL_PAYMENT_CATEGORY_LABELS,
  PAYROLL_SUB_ACCOUNTS,
  PayrollInputError,
  PayrollTableMissingError,
  pinnedBonusTables,
  predeterminedFilingWarnings,
  runPaymentSlots,
  scheduleAmount,
  serializeBonusRunItems,
  serializeBonusTableIds,
  shiftYearMonth,
  summarizeBonusRun,
  summarizeYearEndSettlement,
  tableRef,
  withholdingSlot,
  yearMonthLabel,
  yearMonthOf,
  yearMonthParts,
  yearEndCalculationPart,
  yearEndRetirementReason,
  type AnnualSalaryTotals,
  type BonusTables,
  type BonusWarning,
  type BonusWarningCode,
  type FeeAggregation,
  type FeeCategory,
  type FeeEntry,
  type FeePayee,
  type FeeTotals,
  type PayrollBonusItem,
  type PayrollBonusItemInput,
  type PayrollBonusTableIds,
  type PayrollCoverage,
  type PayrollEntryPlan,
  type PayrollFilingSlot,
  type PayrollInputIssue,
  type PayrollRunSummary,
  type SocialInsuranceAggregate,
  type StatementPayer,
  type TableRef,
  type TaxColumn,
  type WithholdingSlip,
  type WorkerKind,
  type YearEndDeclaration,
  type YearEndInput,
  type YearEndResult,
  type YearEndTable,
  type YearMonth,
  bonusLeaveExemption,
  coverageAfterLeave,
  bonusInputOf,
  priorLabel,
  standardBonusAmount,
  sumYearEndSalary,
} from "@niho-finance/payroll";
import type {
  Employee,
  PayrollBonusRun,
  PayrollYearEnd,
  PayrollYearEndDeclaration,
  Prisma,
} from "./prisma";
import { z } from "zod";
import { absencesByEmployee } from "./payroll-absences";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { queueNotification } from "./notifications";
import { fromDbDate, toDbDate } from "./dates";
import type { EntryRef } from "./entries";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import { postJournalEntryInTransaction, type ActorOptions } from "./journal";
import {
  assertPaidPaymentsUnchanged,
  assertPostable,
  dateOf,
  employeeCoverage,
  employeeOrder,
  ensurePayrollSubAccounts,
  entryRefs,
  listPayrollSchedule,
  loadLedgerRefs,
  loadRuns,
  taxColumnOf,
  toEmployeeRecord,
  toStoredRun,
  toJournalEntry,
  totalsOf,
  withDateField,
  type EmployeeRecord,
  type PayrollEntryPreview,
  type PayrollRunTotals,
  type PayrollScheduleRow,
  type PayrollSchedulePreviewRow,
  type StoredRun,
} from "./payroll";
import { partnerIndividualSchema, type PartnerIndividualInput } from "./schemas/partners";
import {
  payrollBonusRunSchema,
  yearEndConfirmSchema,
  yearEndDeclarationSaveSchema,
  yearEndDeclarationSchema,
  yearEndSnapshotInputSchema,
  yearEndStatementSaveSchema,
  type ParsedPayrollBonusRun,
  type PayrollBonusRunInput,
  type YearEndConfirmInput,
  type YearEndDeclarationFormInput,
  type YearEndDeclarationSaveInput,
  type YearEndStatementSaveInput,
} from "./schemas/payroll";
import { lockSettings, runInTransaction } from "./transaction";
import {
  loadPriorPay,
  lockPayrollEmployees,
  assertAfterPriorPay,
  type PriorPayment,
} from "./prior-pay";

import { restoreYearEndAddresses, storeYearEndDeclaration } from "./year-end-addresses";

// ---------------------------------------------------------------------------------------------
// Stored bonus runs
// ---------------------------------------------------------------------------------------------

interface StoredBonusRun {
  row: PayrollBonusRun;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  items: PayrollBonusItem[];
  tableIds: PayrollBonusTableIds;
  summary: PayrollRunSummary;
}

export function toStoredBonusRun(row: PayrollBonusRun): StoredBonusRun {
  const payMonth = row.payMonth as YearMonth;
  const items = parseBonusRunItems(row.items);
  return {
    row,
    payMonth,
    paymentDate: fromDbDate(row.paymentDate),
    items,
    tableIds: parseBonusTableIds(row.tableIds),
    summary: summarizeBonusRun({
      payMonth,
      withholdingSpecialDue: row.withholdingSpecialDue,
      items,
    }),
  };
}

async function loadBonusRuns(db: Db): Promise<StoredBonusRun[]> {
  const rows = await db.payrollBonusRun.findMany({ orderBy: { payMonth: "asc" } });
  return rows.map(toStoredBonusRun);
}

/** The tables a bonus run used, for the screens. */
export interface BonusTableRefs {
  bonusWithholding: TableRef;
  withholding: TableRef;
  kenpo: TableRef;
  pension: TableRef;
  employment: TableRef | null;
}

function bonusTableRefsOf(ids: PayrollBonusTableIds): BonusTableRefs {
  const ref = (id: string): TableRef => {
    const table = findTableById(id);
    if (!table) throw new Error(`payroll table ${id} is not registered`);
    return tableRef(table);
  };
  return {
    bonusWithholding: ref(ids.bonusWithholding),
    withholding: ref(ids.withholding),
    kenpo: ref(ids.kenpo),
    pension: ref(ids.pension),
    employment: ids.employment === null ? null : ref(ids.employment),
  };
}

/** A warning about one person of a bonus run (保存は止めない, §10.3). */
export interface BonusRunWarning {
  employeeId: string;
  name: string;
  code: BonusWarningCode;
  /** Owner-facing, with the person's name. */
  message: string;
}

function personWarnings(
  employee: { id: string; name: string },
  warnings: readonly BonusWarning[],
): BonusRunWarning[] {
  return warnings.map((warning) => ({
    employeeId: employee.id,
    name: employee.name,
    code: warning.code,
    message: `${employee.name}: ${warning.message}`,
  }));
}

// ---------------------------------------------------------------------------------------------
// 賞与の計算 (§10.5): shared by the preview and the confirmation
// ---------------------------------------------------------------------------------------------

/** Input fields of `calculateBonus` → the fields of the screen (`items.<n>.…`). */
const ITEM_FIELDS: Readonly<Record<string, string>> = {
  bonus: "bonus",
  "previousMonth.pay": "previousMonthPay",
  "previousMonth.incomeTax": "previousMonthTax",
};

function itemInputError(error: PayrollInputError, index: number, name: string): PayrollInputError {
  return new PayrollInputError(
    error.issues.map((issue): PayrollInputIssue => {
      if (issue.field === "paymentDate" || issue.field === "calcPeriodOver6Months") return issue;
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

interface BonusPlan {
  data: ParsedPayrollBonusRun;
  items: PayrollBonusItem[];
  warnings: BonusRunWarning[];
  tableIds: PayrollBonusTableIds;
  summary: PayrollRunSummary;
  /** Every other confirmed run's summary, monthly and bonus (the schedule adds them). */
  others: PayrollRunSummary[];
  pay: PayrollEntryPlan;
  employer: PayrollEntryPlan | null;
  socialInsurance: SocialInsuranceAggregate;
  filing: PayrollFilingSlot | null;
}

/**
 * Client-sent table ids (the versions the preview used) must be registered versions of their kind
 * in force for the payment date and its month; otherwise the preview is stale.
 */
function requestedBonusTables(
  ids: PayrollBonusTableIds | null,
  paymentDate: CalendarDate,
): Partial<BonusTables> | undefined {
  if (!ids) return undefined;
  const kinds = {
    bonusWithholding: "withholding-bonus",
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
      key === "bonusWithholding" || key === "withholding" ? paymentDate : yearMonthOf(paymentDate);
    if (!isTableEffective(table, when)) {
      throw new SettingsError(
        `支払日が変わったので、計算に使う表の版（${table.title}）が変わります。もう一度計算してから確定してください`,
      );
    }
  }
  return pinnedBonusTables(ids);
}

/** 標準賞与額（健保）of the earlier bonuses of the same 年度, per employee (§10.2). */
function priorHealthStandardBonuses(
  runs: readonly StoredBonusRun[],
  payMonth: YearMonth,
  paymentDate: CalendarDate,
): Map<string, Money> {
  const year = insuranceYearOf(paymentDate);
  const prior = new Map<string, Money>();
  for (const run of runs) {
    // Every other confirmed bonus of the 年度 counts (one entered late still sees them all).
    if (run.payMonth === payMonth || insuranceYearOf(run.paymentDate) !== year) continue;
    for (const item of run.items) {
      prior.set(
        item.employeeId,
        (prior.get(item.employeeId) ?? 0n) + item.result.standardBonus.health,
      );
    }
  }
  return prior;
}

async function planBonus(db: Db, data: ParsedPayrollBonusRun): Promise<BonusPlan> {
  if (yearMonthOf(data.paymentDate) !== data.payMonth) {
    throw new SettingsError(
      `支払日は ${yearMonthLabel(data.payMonth)}の日付にしてください（支給月は支払日の月です）`,
      { field: "paymentDate" },
    );
  }
  await assertAfterPriorPay(
    db,
    data.items.map((item) => item.employeeId),
    data.payMonth,
  );
  const [priorPayments, bonusRuns, monthlyRuns, settings] = await Promise.all([
    loadPriorPay(db),
    loadBonusRuns(db),
    loadRuns(db),
    getPayrollSettings(db),
  ]);
  const insurance = requireInsuranceSettings(settings);
  if (bonusRuns.some((run) => run.payMonth === data.payMonth)) {
    throw new SettingsError(
      `${yearMonthLabel(data.payMonth)}の賞与は確定済みです。賞与は 1 か月に 1 回です。確定した賞与は変えられないので、確定した内容を確認してください`,
      { field: "payMonth" },
    );
  }

  // 退職した月より後の賞与には出さない (§12.3); 資格喪失月の賞与には保険料をかけない (coverage).
  const employees = (await db.employee.findMany({ where: { payrollReady: true, isActive: true } }))
    .sort(employeeOrder)
    .map(toEmployeeRecord)
    .filter((employee) => employedInPayMonth(employee.leftOn, data.payMonth, employee.hiredOn));
  const absences = await absencesByEmployee(
    db,
    employees.map(({ id }) => id),
  );
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const rows = new Map<string, { row: ParsedPayrollBonusRun["items"][number]; index: number }>();
  data.items.forEach((row, index) => {
    if (!byId.has(row.employeeId)) {
      throw new SettingsError(
        "賞与の計算にない従業員（無効にした従業員・前の月までに退職した従業員）が入っています。画面を読み込み直してください",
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

  const tables = requestedBonusTables(data.tableIds, data.paymentDate);
  checkPreviewInsurance(tables, insurance);
  const prior = priorHealthStandardBonuses(bonusRuns, data.payMonth, data.paymentDate);
  for (const payment of priorPayments) {
    if (
      payment.kind === "bonus" &&
      insuranceYearOf(payment.paymentDate) === insuranceYearOf(data.paymentDate)
    ) {
      prior.set(
        payment.employeeId,
        (prior.get(payment.employeeId) ?? 0n) + standardBonusAmount(payment.taxablePay),
      );
    }
  }
  const run = { paymentDate: data.paymentDate, calcPeriodOver6Months: data.calcPeriodOver6Months };
  const items: PayrollBonusItem[] = [];
  const warnings: BonusRunWarning[] = [];
  for (const employee of employees) {
    const entry = rows.get(employee.id);
    if (!entry) throw new Error("unreachable: every employee has a row");
    const { row, index } = entry;
    const filing =
      employee.kind === "officer" ? { date: row.filingDate, amount: row.filingAmount } : null;
    warnings.push(
      ...personWarnings(
        employee,
        predeterminedFilingWarnings(
          { kind: employee.kind, bonus: row.bonus, filing },
          data.paymentDate,
        ),
      ),
    );
    // No bonus: the person is not in this run.
    if (row.bonus === 0n) continue;
    const normalCoverage = employeeCoverage(employee, data.payMonth);
    const exempt =
      (normalCoverage.health || normalCoverage.pension) &&
      bonusLeaveExemption(absences.get(employee.id) ?? [], data.payMonth);
    const input: PayrollBonusItemInput = {
      bonus: row.bonus,
      coverage: normalCoverage,
      ...(exempt ? { socialInsuranceExempt: true } : {}),
      taxColumn: taxColumnOf(employee),
      previousMonth:
        row.previousMonthPay === null
          ? null
          : { pay: row.previousMonthPay, incomeTax: row.previousMonthTax },
      priorHealthStandardBonus: prior.get(employee.id) ?? 0n,
      filing,
    };
    try {
      items.push({
        employeeId: employee.id,
        name: employee.name,
        kind: employee.kind,
        input,
        result: calculateBonus(
          bonusInputOf(run, { kind: employee.kind, input }, tables),
          insurance,
        ),
      });
    } catch (error) {
      if (error instanceof PayrollInputError) throw itemInputError(error, index, employee.name);
      throw error;
    }
  }
  if (items.length === 0) {
    throw new SettingsError("賞与の額がすべて 0 円です。支給する人の賞与の額を入れてください", {
      field: "items.0.bonus",
    });
  }

  const tableIds = bonusTableIdsOf(items.map((item) => item.result));
  const summary = summarizeBonusRun({
    payMonth: data.payMonth,
    withholdingSpecialDue: data.withholdingSpecialDue,
    items,
  });
  const entries = buildBonusEntries({
    payMonth: data.payMonth,
    title: data.title,
    items,
    payFrom: data.payFromWalletId ? "wallet" : "accrued",
  });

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

  const insured = items.some((item) => item.input.coverage.health || item.input.coverage.pension);
  return {
    data,
    items,
    warnings,
    tableIds,
    summary,
    others: [
      ...monthlyRuns.map((stored) => stored.summary),
      ...bonusRuns.map((stored) => stored.summary),
    ],
    pay: entries.pay,
    employer: entries.employer,
    socialInsurance: entries.socialInsurance,
    filing: insured ? bonusReportSlot(data.payMonth, data.paymentDate) : null,
  };
}

function schedulePreview(plan: BonusPlan): PayrollSchedulePreviewRow[] {
  const all = [...plan.others, plan.summary];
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

export interface BonusPreview {
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  title: string;
  calcPeriodOver6Months: boolean;
  payFromWalletId: string | null;
  withholdingSpecialDue: boolean;
  /** The people with a bonus (an amount of 0 leaves the person out), in the employee order. */
  items: PayrollBonusItem[];
  /** 事前確定届出給与 (§10.3): shown, never blocking. */
  warnings: BonusRunWarning[];
  tableIds: PayrollBonusTableIds;
  tables: BonusTableRefs;
  socialInsurance: SocialInsuranceAggregate;
  totals: PayrollRunTotals;
  entries: { pay: PayrollEntryPreview; employer: PayrollEntryPreview | null };
  schedule: PayrollSchedulePreviewRow[];
  /** 被保険者賞与支払届 (none when nobody is insured). */
  filing: PayrollFilingSlot | null;
  /** Send back as `expected` (with `tableIds`) when confirming what this preview showed. */
  expected: { grossPay: Money; netPay: Money; employerTotal: Money };
}

function previewOf(
  plan: BonusPlan,
  entries: { pay: PayrollEntryPreview; employer: PayrollEntryPreview | null },
): BonusPreview {
  return {
    payMonth: plan.data.payMonth,
    paymentDate: plan.data.paymentDate,
    title: plan.data.title,
    calcPeriodOver6Months: plan.data.calcPeriodOver6Months,
    payFromWalletId: plan.data.payFromWalletId,
    withholdingSpecialDue: plan.data.withholdingSpecialDue,
    items: plan.items,
    warnings: plan.warnings,
    tableIds: plan.tableIds,
    tables: bonusTableRefsOf(plan.tableIds),
    socialInsurance: plan.socialInsurance,
    totals: totalsOf(plan.summary),
    entries,
    schedule: schedulePreview(plan),
    filing: plan.filing,
    expected: {
      grossPay: plan.summary.grossPay,
      netPay: plan.summary.netPay,
      employerTotal: plan.summary.socialInsuranceEmployer,
    },
  };
}

/**
 * The results, the 2 entries and the deadlines of a bonus run, without writing anything. It runs
 * the confirmation's checks, so what it shows is what `confirmBonusRun` posts.
 */
export async function previewBonusRun(db: Db, input: PayrollBonusRunInput): Promise<BonusPreview> {
  const data = payrollBonusRunSchema.parse(input);
  const plan = await planBonus(db, data);
  try {
    const refs = await loadLedgerRefs(db, {
      date: data.paymentDate,
      walletId: data.payFromWalletId,
      lock: false,
      dateField: "paymentDate",
      walletField: "payFromWalletId",
    });
    const context = { date: data.paymentDate, sourceId: "preview", pendingSubAccounts: true };
    const pay = toJournalEntry(plan.pay, refs, context);
    const employer = plan.employer ? toJournalEntry(plan.employer, refs, context) : null;
    assertPostable(pay.entry, refs);
    if (employer) assertPostable(employer.entry, refs);
    return previewOf(plan, { pay: pay.preview, employer: employer?.preview ?? null });
  } catch (error) {
    if (error instanceof LedgerValidationError) throw withDateField(error, "paymentDate");
    throw error;
  }
}

/** A confirmed bonus run (読み取りだけ). */
export interface BonusRunDetail {
  id: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  title: string;
  calcPeriodOver6Months: boolean;
  /** `null`: 未払金〔給与〕. */
  payFromWallet: { id: string; name: string } | null;
  withholdingSpecialDue: boolean;
  items: PayrollBonusItem[];
  /** 事前確定届出給与 of the officers paid, as at confirmation. */
  warnings: BonusRunWarning[];
  tableIds: PayrollBonusTableIds;
  tables: BonusTableRefs;
  totals: PayrollRunTotals;
  payEntry: EntryRef | null;
  employerEntry: EntryRef | null;
  /** The payment deadlines this run pays into, with their derived amounts and state. */
  schedule: PayrollScheduleRow[];
  /** 被保険者賞与支払届, when one was added. */
  filing: { id: string; title: string; dueDate: CalendarDate; completedAt: Date | null } | null;
  confirmedAt: Date;
  confirmedBy: string;
}

/**
 * 確定: in one transaction — the payroll lock → the checks and the calculation (as the preview) →
 * the deadlines must still be open → the sub-accounts (§5.2 and 「賞与」) → the 2 entries → the
 * `PayrollBonusRun` row → the payment deadlines and 被保険者賞与支払届 → the audit log
 * `payroll_bonus_run.confirm`.
 */
export async function confirmBonusRun(
  db: Db,
  input: PayrollBonusRunInput,
  options: ActorOptions,
): Promise<BonusRunDetail> {
  const data = payrollBonusRunSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await lockPayrollEmployees(
      tx,
      data.items.map((item) => item.employeeId),
    );
    const plan = await planBonus(tx, data);
    const slots = runPaymentSlots(plan.summary);
    for (const { slot } of slots) {
      const existing = await tx.calendarItem.findFirst({
        where: { fiscalYearId: null, ruleKey: slot.ruleKey },
      });
      if (existing?.completedAt) {
        throw new SettingsError(
          `「${existing.title}」は納付済みにしています。この賞与の分を同じ納付に足せないので、納期の特例の設定か支払日を確かめてください`,
          { field: slot.category === "withholding" ? "withholdingSpecialDue" : "paymentDate" },
        );
      }
    }
    await assertPaidPaymentsUnchanged(tx, [plan.summary], "paymentDate");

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
      await ensurePayrollSubAccounts(tx, refs, options, [
        ...Object.values(PAYROLL_SUB_ACCOUNTS),
        ...Object.values(PAYROLL_BONUS_SUB_ACCOUNTS),
      ]);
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

    await tx.payrollBonusRun
      .create({
        data: {
          id: runId,
          payMonth: data.payMonth,
          paymentDate: toDbDate(data.paymentDate),
          title: data.title,
          calcPeriodOver6Months: data.calcPeriodOver6Months,
          payFromWalletId: data.payFromWalletId,
          withholdingSpecialDue: data.withholdingSpecialDue,
          tableIds: serializeBonusTableIds(plan.tableIds) as Prisma.InputJsonValue,
          items: serializeBonusRunItems(plan.items) as Prisma.InputJsonValue,
          payEntryId,
          employerEntryId,
          confirmedBy: options.actor,
        },
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new SettingsError(
            `${yearMonthLabel(data.payMonth)}の賞与は確定済みです。画面を読み込み直してください`,
            { field: "payMonth" },
          );
        }
        throw error;
      });

    for (const { slot } of slots) {
      const existing = await tx.calendarItem.findFirst({
        where: { fiscalYearId: null, ruleKey: slot.ruleKey },
      });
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
    if (plan.filing) {
      const existing = await tx.calendarItem.findFirst({
        where: { fiscalYearId: null, ruleKey: plan.filing.ruleKey },
      });
      if (!existing) {
        await tx.calendarItem.create({
          data: {
            id: newId(),
            fiscalYearId: null,
            kind: "filing",
            title: plan.filing.title,
            dueDate: toDbDate(plan.filing.dueDate),
            ruleKey: plan.filing.ruleKey,
            note: "健康保険・厚生年金保険 被保険者賞与支払届を日本年金機構へ（支払日から 5 日以内）",
          },
        });
      }
    }

    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_bonus_run.confirm",
      entity: "payroll_bonus_run",
      entityId: runId,
      after: {
        payMonth: data.payMonth,
        paymentDate: data.paymentDate,
        title: data.title,
        calcPeriodOver6Months: data.calcPeriodOver6Months,
        payFromWalletId: data.payFromWalletId,
        withholdingSpecialDue: data.withholdingSpecialDue,
        tableIds: plan.tableIds,
        payEntryId,
        employerEntryId,
        employeeIds: plan.items.map((item) => item.employeeId),
        totals: totalsOf(plan.summary),
        warnings: plan.warnings.map(({ employeeId, code }) => ({ employeeId, code })),
      },
    });

    const detail = await getBonusRun(tx, runId);
    if (!detail) throw new Error(`payroll bonus run ${runId} disappeared`);
    return detail;
  });
}

// ---------------------------------------------------------------------------------------------
// 賞与の計算の初期値 (§10.5)
// ---------------------------------------------------------------------------------------------

export interface BonusRunItemValues {
  employeeId: string;
  bonus: Money;
  /** `null`: 前月の給与なし. */
  previousMonthPay: Money | null;
  previousMonthTax: Money;
  filingDate: CalendarDate | null;
  filingAmount: Money | null;
}

/** A complete input of `previewBonusRun` / `confirmBonusRun`, typed. */
export interface BonusRunValues {
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  title: string;
  calcPeriodOver6Months: boolean;
  payFromWalletId: string | null;
  withholdingSpecialDue: boolean;
  items: BonusRunItemValues[];
  tableIds?: PayrollBonusTableIds | null;
  expected?: { grossPay: Money; netPay: Money; employerTotal: Money } | null;
}

export interface BonusDraftEmployee {
  employee: EmployeeRecord;
  /** Coverage in the pay month (介護・厚年・健保 by age, from 資格取得日). */
  coverage: PayrollCoverage;
  taxColumn: TaxColumn;
  /** From the confirmed run of the month before, when the person was in it. */
  previousMonth: { pay: Money; incomeTax: Money; prior?: boolean } | null;
}

export interface BonusDraft {
  payMonth: YearMonth;
  /** Set when the month's bonus is confirmed already (the screen then opens it). */
  confirmedRunId: string | null;
  /** The month before (前月の給与). */
  previousPayMonth: YearMonth;
  /** The confirmed monthly run of the month before, if any. */
  previousRunId: string | null;
  input: BonusRunValues;
  employees: BonusDraftEmployee[];
  /** The active wallets that can pay (支払元). */
  wallets: { id: string; name: string }[];
}

/** 夏季賞与 (6〜8 月), 冬季賞与 (11〜1 月), otherwise 賞与. */
function defaultTitle(payMonth: YearMonth): string {
  const { month } = yearMonthParts(payMonth);
  if (month >= 6 && month <= 8) return "夏季賞与";
  if (month >= 11 || month === 1) return "冬季賞与";
  return "賞与";
}

/**
 * The defaults of 賞与の計算 for `payMonth` (§10.5): the active employees, 前月の給与 and its tax from
 * the confirmed run of the month before (課税支給 − 社会保険料等 and the table's tax), the latest
 * monthly run's 支払元 and 源泉の納期の特例, the officers' filing left empty.
 */
export async function loadBonusDraft(db: Db, payMonth: string): Promise<BonusDraft> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(payMonth)) {
    throw new SettingsError("支給月は 2026-12 の形にしてください", { field: "payMonth" });
  }
  const month = payMonth as YearMonth;
  const previousPayMonth = shiftYearMonth(month, -1);
  const [prior, runs, bonus, settings] = await Promise.all([
    loadPriorPay(db, { month: previousPayMonth }),
    loadRuns(db),
    db.payrollBonusRun.findUnique({ where: { payMonth: month }, select: { id: true } }),
    getPayrollSettings(db),
  ]);
  const previous = runs.find((run) => run.payMonth === previousPayMonth) ?? null;
  const sameMonth = runs.find((run) => run.payMonth === month) ?? null;
  const latest = [...runs].reverse().find((run) => run.payMonth <= month) ?? runs.at(-1) ?? null;

  // 支払日: the monthly run's of the same month, else the latest run's day of the month (25 first).
  const { year, month: monthNumber } = yearMonthParts(month);
  const lastDay = dateParts(lastDayOfMonth(year, monthNumber)).day;
  const latestDay = latest ? dateParts(latest.paymentDate).day : 25;
  const paymentDate =
    sameMonth?.paymentDate ?? dateOf(year, monthNumber, latestDay > lastDay ? lastDay : latestDay);

  const wallets = await db.wallet.findMany({
    where: { isActive: true },
    orderBy: [{ createdAt: "asc" }],
    select: { id: true, name: true },
  });
  const payFromWalletId =
    latest?.row.payFromWalletId &&
    wallets.some((wallet) => wallet.id === latest.row.payFromWalletId)
      ? latest.row.payFromWalletId
      : null;
  const employees = (await db.employee.findMany({ where: { payrollReady: true, isActive: true } }))
    .sort(employeeOrder)
    .map(toEmployeeRecord)
    .filter((employee) => employedInPayMonth(employee.leftOn, month, employee.hiredOn));
  const absences = await absencesByEmployee(
    db,
    employees.map(({ id }) => id),
  );
  const draftEmployees = employees.map((employee): BonusDraftEmployee => {
    const item = previous?.items.find((candidate) => candidate.employeeId === employee.id);
    const imported = prior.find(
      (p) => p.employeeId === employee.id && p.kind === "monthly" && !p.fromMonth,
    );
    return {
      employee,
      coverage: coverageAfterLeave(
        employeeCoverage(employee, month),
        bonusLeaveExemption(absences.get(employee.id) ?? [], month),
      ),
      taxColumn: taxColumnOf(employee),
      previousMonth: item
        ? { pay: item.result.withholdingBase, incomeTax: item.result.incomeTax }
        : imported
          ? { pay: imported.withholdingBase, incomeTax: imported.withheld, prior: true }
          : null,
    };
  });
  return {
    payMonth: month,
    confirmedRunId: bonus?.id ?? null,
    previousPayMonth,
    previousRunId: previous?.row.id ?? null,
    input: {
      payMonth: month,
      paymentDate,
      title: defaultTitle(month),
      calcPeriodOver6Months: false,
      payFromWalletId,
      withholdingSpecialDue:
        settings.withholdingSpecialDue ?? latest?.row.withholdingSpecialDue ?? false,
      items: draftEmployees.map(({ employee, previousMonth }) => ({
        employeeId: employee.id,
        bonus: 0n,
        previousMonthPay: previousMonth?.pay ?? null,
        previousMonthTax: previousMonth?.incomeTax ?? 0n,
        filingDate: null,
        filingAmount: null,
      })),
    },
    employees: draftEmployees,
    wallets,
  };
}

// ---------------------------------------------------------------------------------------------
// History, detail and payslip
// ---------------------------------------------------------------------------------------------

export interface BonusRunListRow {
  id: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  title: string;
  totals: PayrollRunTotals;
  payEntry: EntryRef | null;
  employerEntry: EntryRef | null;
  confirmedAt: Date;
}

/** 賞与の履歴, newest first. */
export async function listBonusRuns(db: Db): Promise<BonusRunListRow[]> {
  const runs = (await loadBonusRuns(db)).reverse();
  const refs = await entryRefs(
    db,
    runs.flatMap((run) => [run.row.payEntryId, run.row.employerEntryId]),
  );
  const adjustments = await Promise.all(
    runs.map(async (run) => {
      const deltas = await Promise.all(
        run.items.map((item) => postedYearEndDelta(db, "bonus", run.row.id, item.employeeId)),
      );
      return deltas.reduce((sum, delta) => sum + delta, 0n);
    }),
  );
  return runs.map((run, index) => ({
    id: run.row.id,
    payMonth: run.payMonth,
    paymentDate: run.paymentDate,
    title: run.row.title,
    totals: { ...totalsOf(run.summary), netPay: run.summary.netPay - (adjustments[index] ?? 0n) },
    payEntry: refs.get(run.row.payEntryId) ?? null,
    employerEntry: run.row.employerEntryId ? (refs.get(run.row.employerEntryId) ?? null) : null,
    confirmedAt: run.row.confirmedAt,
  }));
}

function storedWarnings(run: StoredBonusRun): BonusRunWarning[] {
  return run.items.flatMap((item) =>
    personWarnings(
      { id: item.employeeId, name: item.name },
      predeterminedFilingWarnings(
        { kind: item.kind, bonus: item.input.bonus, filing: item.input.filing },
        run.paymentDate,
      ),
    ),
  );
}

/** A confirmed bonus run, or `null` when there is none with this id. */
export async function getBonusRun(db: Db, id: string): Promise<BonusRunDetail | null> {
  const row = await db.payrollBonusRun.findUnique({ where: { id } });
  if (!row) return null;
  const run = toStoredBonusRun(row);
  const filingKey = bonusReportSlot(run.payMonth, run.paymentDate).ruleKey;
  const [refs, wallet, schedule, filing] = await Promise.all([
    entryRefs(db, [row.payEntryId, row.employerEntryId]),
    row.payFromWalletId
      ? db.wallet.findUnique({
          where: { id: row.payFromWalletId },
          select: { id: true, name: true },
        })
      : Promise.resolve(null),
    listPayrollSchedule(db),
    db.calendarItem.findFirst({ where: { fiscalYearId: null, ruleKey: filingKey } }),
  ]);
  const ruleKeys = new Set(runPaymentSlots(run.summary).map(({ slot }) => slot.ruleKey));
  return {
    id: row.id,
    payMonth: run.payMonth,
    paymentDate: run.paymentDate,
    title: row.title,
    calcPeriodOver6Months: row.calcPeriodOver6Months,
    payFromWallet: wallet,
    withholdingSpecialDue: row.withholdingSpecialDue,
    items: run.items,
    warnings: storedWarnings(run),
    tableIds: run.tableIds,
    tables: bonusTableRefsOf(run.tableIds),
    totals: totalsOf(run.summary),
    payEntry: refs.get(row.payEntryId) ?? null,
    employerEntry: row.employerEntryId ? (refs.get(row.employerEntryId) ?? null) : null,
    schedule: schedule.filter((item) => ruleKeys.has(item.ruleKey)),
    filing: filing
      ? {
          id: filing.id,
          title: filing.title,
          dueDate: fromDbDate(filing.dueDate),
          completedAt: filing.completedAt,
        }
      : null,
    confirmedAt: row.confirmedAt,
    confirmedBy: row.confirmedBy,
  };
}

/** 賞与明細: A4 一枚の項目. */
export interface BonusPayslip {
  runId: string;
  companyName: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  /** 題名 (夏季賞与 など). */
  title: string;
  employee: { id: string; name: string; kind: WorkerKind };
  bonus: Money;
  deductions: {
    /** 健康保険（介護・子ども・子育て支援金を含む）の本人負担 */
    health: Money;
    pension: Money;
    employmentInsurance: Money;
    incomeTax: Money;
    total: Money;
  };
  netPay: Money;
  yearEndDelta?: Money;
  reference: {
    /** 標準賞与額 (1,000 円未満切り捨て). */
    standardBonus: Money;
    /** The capped amounts charged; `null` when not covered. */
    healthStandardBonus: Money | null;
    pensionStandardBonus: Money | null;
    taxColumn: TaxColumn;
    withholdingBase: Money;
    withholding: PayrollBonusItem["result"]["withholding"];
    previousMonthPay: Money | null;
    coverage: PayrollCoverage;
    socialInsuranceExempt: boolean;
  };
}

/** The bonus payslip of one person of a confirmed bonus run, or `null`. */
export async function loadBonusPayslip(
  db: Db,
  runId: string,
  employeeId: string,
): Promise<BonusPayslip | null> {
  const row = await db.payrollBonusRun.findUnique({ where: { id: runId } });
  if (!row) return null;
  const run = toStoredBonusRun(row);
  const item = run.items.find((candidate) => candidate.employeeId === employeeId);
  if (!item) return null;
  const company = await db.company.findFirst({ select: { name: true } });
  const { input, result } = item;
  const delta = await postedYearEndDelta(db, "bonus", runId, employeeId);
  return {
    runId: row.id,
    companyName: company?.name ?? "",
    payMonth: run.payMonth,
    paymentDate: run.paymentDate,
    title: row.title,
    employee: { id: item.employeeId, name: item.name, kind: item.kind },
    bonus: result.bonus,
    deductions: {
      health: result.socialInsurance.health.employee,
      pension: result.socialInsurance.pension.employee,
      employmentInsurance: result.employmentInsurance?.employee ?? 0n,
      incomeTax: result.incomeTax,
      total: result.totalDeductions,
    },
    netPay: result.netPay - delta,
    ...(delta !== 0n ? { yearEndDelta: delta } : {}),
    reference: {
      standardBonus: result.standardBonus.amount,
      healthStandardBonus: input.coverage.health ? result.standardBonus.health : null,
      pensionStandardBonus: input.coverage.pension ? result.standardBonus.pension : null,
      taxColumn: input.taxColumn,
      withholdingBase: result.withholdingBase,
      withholding: result.withholding,
      previousMonthPay: input.previousMonth?.pay ?? null,
      coverage: input.coverage,
      socialInsuranceExempt: input.socialInsuranceExempt ?? false,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 年末調整 (§11): 申告
// ---------------------------------------------------------------------------------------------

/** A saved 年末調整の申告 (one person and year). */
export interface YearEndDeclarationRecord {
  id: string;
  year: number;
  employeeId: string;
  declaration: YearEndDeclaration;
  /**
   * The 申告 was saved from the 年末調整 screen. `false` for a row the 法定調書 screen made to keep
   * only names and addresses (§12.2): the 年末調整 still waits for its 申告.
   */
  declared: boolean;
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string;
}

/** The key a row made by the 法定調書 screen carries (its calculation part is empty). */
const STATEMENT_ONLY_KEY = "statementOnly";

/** A stored declaration read back through the same schema as the form (a mismatch is a data bug). */
function readStoredDeclaration(json: unknown, id: string): YearEndDeclaration {
  const parsed = yearEndDeclarationSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`payroll year-end declaration ${id}: the stored declarations are malformed`);
  }
  return parsed.data;
}

function toDeclarationRecord(row: PayrollYearEndDeclaration): YearEndDeclarationRecord {
  const json = row.declarations;
  const statementOnly =
    typeof json === "object" &&
    json !== null &&
    !Array.isArray(json) &&
    (json as Record<string, unknown>)[STATEMENT_ONLY_KEY] === true;
  return {
    id: row.id,
    year: row.year,
    employeeId: row.employeeId,
    declaration: readStoredDeclaration(restoreYearEndAddresses(row), row.id),
    declared: !statementOnly,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
  };
}

/**
 * The 法定調書 fields of `saved` kept through a save from the 年末調整 screen that does not send
 * them (§12.2): the recipient, 前職の支払者, and a person's name when the row at the same place
 * has the same category.
 */
function keepStatementFields(
  next: YearEndDeclaration,
  saved: YearEndDeclaration | null,
): YearEndDeclaration {
  if (!saved) return next;
  return {
    ...next,
    recipient: next.recipient ?? saved.recipient,
    dependents: next.dependents.map((dependent, index) => {
      const before = saved.dependents[index];
      return dependent.person === undefined &&
        before?.person !== undefined &&
        before.category === dependent.category
        ? { ...dependent, person: before.person }
        : dependent;
    }),
    spouse:
      next.spouse && next.spouse.person === undefined && saved.spouse?.person
        ? { ...next.spouse, person: saved.spouse.person }
        : next.spouse,
    specificRelatives: next.specificRelatives.map((relative, index) => {
      const before = saved.specificRelatives[index];
      return relative.person === undefined && before?.person !== undefined
        ? { ...relative, person: before.person }
        : relative;
    }),
    previousEmployer:
      next.previousEmployer &&
      next.previousEmployer.payer === undefined &&
      saved.previousEmployer?.payer
        ? { ...next.previousEmployer, payer: saved.previousEmployer.payer }
        : next.previousEmployer,
  };
}

function declarationAddressChanged(
  previous: YearEndDeclaration | undefined,
  current: YearEndDeclaration,
) {
  return (
    (previous?.recipient?.address ?? "") !== (current.recipient?.address ?? "") ||
    (previous?.previousEmployer?.payer?.address ?? "") !==
      (current.previousEmployer?.payer?.address ?? "")
  );
}

/** The saved declaration of `employeeId` for `year`, or `null`. */
export async function getYearEndDeclaration(
  db: Db,
  year: number,
  employeeId: string,
): Promise<YearEndDeclarationRecord | null> {
  if (!Number.isSafeInteger(year) || typeof employeeId !== "string" || employeeId === "") {
    return null;
  }
  const row = await db.payrollYearEndDeclaration.findUnique({
    where: { year_employeeId: { year, employeeId } },
  });
  return row ? toDeclarationRecord(row) : null;
}

/**
 * 申告を保存 (§11.4): creates or replaces the declaration, with the audit log
 * `payroll_year_end_declaration.save` (before and after). Refused once the person's 年末調整 of the
 * year is confirmed (the confirmed snapshot is the record) and for a year without data.
 */
export async function saveYearEndDeclaration(
  db: Db,
  input: YearEndDeclarationSaveInput,
  options: ActorOptions,
): Promise<YearEndDeclarationRecord> {
  const data = yearEndDeclarationSaveSchema.parse(input);
  findYearEndTable(data.year);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findUnique({
      where: { payrollReady: true, id: data.employeeId },
    });
    if (!employee) {
      throw new SettingsError("従業員が見つかりません。画面を読み込み直してください", {
        field: "employeeId",
      });
    }
    const key = { year_employeeId: { year: data.year, employeeId: data.employeeId } };
    if (await tx.payrollYearEnd.findUnique({ where: key, select: { id: true } })) {
      throw new SettingsError(
        `${employee.name}さんの ${data.year} 年分の年末調整は確定済みです。確定した後は申告を変えられません`,
      );
    }
    const existing = await tx.payrollYearEndDeclaration.findUnique({ where: key });
    const previous = existing ? toDeclarationRecord(existing).declaration : undefined;
    const declaration = keepStatementFields(data.declaration, previous ?? null);
    const id = existing?.id ?? newId();
    const stored = storeYearEndDeclaration(id, declaration);
    const row = existing
      ? await tx.payrollYearEndDeclaration.update({
          where: { id },
          data: { ...stored, updatedBy: options.actor },
        })
      : await tx.payrollYearEndDeclaration.create({
          data: {
            id,
            year: data.year,
            employeeId: data.employeeId,
            ...stored,
            updatedBy: options.actor,
          },
        });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_year_end_declaration.save",
      entity: "payroll_year_end_declaration",
      entityId: row.id,
      ...(existing
        ? {
            before: redactYearEndAuditPayload({
              year: existing.year,
              employeeId: existing.employeeId,
              declarations: existing.declarations,
            }),
          }
        : {}),
      after: {
        year: data.year,
        employeeId: data.employeeId,
        declarations: stored.declarations,
        addressChanged: declarationAddressChanged(previous, declaration),
      },
    });
    return toDeclarationRecord(row);
  });
}

// ---------------------------------------------------------------------------------------------
// 年末調整 (§11): その年の集計と計算
// ---------------------------------------------------------------------------------------------

/** One confirmed run's share of a person's year (支払日がその年). */
export interface YearEndRunLine {
  prior?: boolean;
  version?: number;
  dependents?: number | null;
  kind: "monthly" | "bonus";
  runId: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  /** 「2026 年 12 月の給与」 / 「冬季賞与（2026 年 12 月）」 */
  label: string;
  /** 課税支給額 (monthly) or 賞与の額. */
  pay: Money;
  /** 社会保険料等: 健保・介護・支援金・厚年（調整後）と雇用保険の本人分. */
  socialInsurance: Money;
  /** 源泉所得税（調整後）. */
  withheld: Money;
}

/** This employer's totals of a person's year, from the confirmed monthly and bonus runs. */
export interface YearEndTotals {
  pay: Money;
  bonus: Money;
  socialInsurance: Money;
  withheld: Money;
  runs: YearEndRunLine[];
}

const inYear = (date: CalendarDate, year: number) => dateParts(date).year === year;

/** The totals of `employeeId` over the runs paid in `year` (by payment date). */
function yearTotalsOf(
  employeeId: string,
  year: number,
  runs: readonly StoredRun[],
  bonuses: readonly StoredBonusRun[],
  prior: readonly PriorPayment[],
): YearEndTotals {
  const lines: YearEndRunLine[] = [];
  for (const run of runs) {
    if (!inYear(run.paymentDate, year)) continue;
    const item = run.items.find((candidate) => candidate.employeeId === employeeId);
    if (!item) continue;
    lines.push({
      kind: "monthly",
      runId: run.row.id,
      payMonth: run.payMonth,
      paymentDate: run.paymentDate,
      label: `${yearMonthLabel(run.payMonth)}の給与`,
      pay: item.input.taxablePay,
      socialInsurance:
        item.result.socialInsuranceEmployeeTotal +
        (item.result.employmentInsurance?.employee ?? 0n),
      withheld: item.result.incomeTaxTotal,
    });
  }
  for (const run of bonuses) {
    if (!inYear(run.paymentDate, year)) continue;
    const item = run.items.find((candidate) => candidate.employeeId === employeeId);
    if (!item || item.result.bonus === 0n) continue;
    lines.push({
      kind: "bonus",
      runId: run.row.id,
      payMonth: run.payMonth,
      paymentDate: run.paymentDate,
      label: `${run.row.title}（${yearMonthLabel(run.payMonth)}）`,
      pay: item.result.bonus,
      socialInsurance:
        item.result.socialInsurance.employeeTotal +
        (item.result.employmentInsurance?.employee ?? 0n),
      withheld: item.result.incomeTax,
    });
  }
  for (const p of prior) {
    if (p.employeeId !== employeeId || !inYear(p.paymentDate, year)) continue;
    lines.push({
      kind: p.kind,
      runId: p.id,
      payMonth: p.payMonth,
      paymentDate: p.paymentDate,
      label: priorLabel(p),
      pay: p.taxablePay,
      socialInsurance: p.socialInsurance + p.employmentInsurance,
      withheld: p.withheld,
      prior: true,
      version: p.version,
      dependents: p.taxColumn === "kou" && p.dependents === null ? undefined : p.dependents,
    });
  }
  lines.sort(
    (a, b) =>
      (a.paymentDate < b.paymentDate ? -1 : a.paymentDate > b.paymentDate ? 1 : 0) ||
      (a.kind === b.kind ? 0 : a.kind === "monthly" ? -1 : 1),
  );
  return { ...sumYearEndSalary(lines), runs: lines };
}

export async function loadEmployeeAnnualPay(db: Db, employeeId: string, year: number) {
  const [runs, bonuses, prior] = await Promise.all([
    loadRuns(db),
    loadBonusRuns(db),
    loadPriorPay(db, { employeeId, year }),
  ]);
  return yearTotalsOf(employeeId, year, runs, bonuses, prior);
}

/** What every person's 年末調整 of one year reads. */
import { getYearEndSettlementSetting, postedYearEndDelta } from "./year-end-self-service";

interface YearEndContext {
  year: number;
  table: YearEndTable;
  runs: StoredRun[];
  bonuses: StoredBonusRun[];
  prior: PriorPayment[];
  /** The year's December monthly run (最後の給与), when confirmed. */
  decemberRun: StoredRun | null;
}

async function loadYearEndContext(db: Db, year: number): Promise<YearEndContext> {
  const table = findYearEndTable(year);
  const [runs, bonuses, prior] = await Promise.all([
    loadRuns(db),
    loadBonusRuns(db),
    loadPriorPay(db, { year }),
  ]);
  const december = `${String(year).padStart(4, "0")}-12`;
  return {
    year,
    table,
    runs,
    bonuses,
    prior,
    decemberRun: runs.find((run) => run.payMonth === december) ?? null,
  };
}

async function settlementChoice(db: Db, context: YearEndContext, employeeId: string) {
  const choice = await getYearEndSettlementSetting(db, context.year);
  const month = choice.target.startsWith("january")
    ? `${context.year + 1}-01`
    : `${context.year}-12`;
  const bonus = choice.target.endsWith("bonus");
  const run = (bonus ? context.bonuses : context.runs).find(({ payMonth }) => payMonth === month);
  const posted = run
    ? await db.journalEntry.findFirst({
        where: { id: run.row.payEntryId, status: "posted" },
        select: { id: true },
      })
    : null;
  const present = run?.items.some((item) => item.employeeId === employeeId) ?? false;
  return { ...choice, bonus, run: posted && present ? (run ?? null) : null };
}

interface YearEndPlan {
  employee: EmployeeRecord;
  declaration: YearEndDeclarationRecord | null;
  totals: YearEndTotals;
  input: YearEndInput;
  result: YearEndResult;
  inDecemberRun: boolean;
  notAdjustedReason: string | null;
  /** Why 確定 is not possible (empty: it is). */
  blockers: string[];
}

function planFor(
  context: YearEndContext,
  employee: EmployeeRecord,
  declaration: YearEndDeclarationRecord | null,
  override: YearEndDeclaration | null,
): YearEndPlan {
  const totals = yearTotalsOf(
    employee.id,
    context.year,
    context.runs,
    context.bonuses,
    context.prior,
  );
  const decemberItem =
    context.decemberRun?.items.find((item) => item.employeeId === employee.id) ?? null;
  const input: YearEndInput = {
    year: context.year,
    // 最後の給与の支払時の区分 (the December run's), else the master data.
    taxColumn: decemberItem ? decemberItem.input.taxColumn.column : employee.taxColumn,
    salary: {
      pay: totals.pay,
      bonus: totals.bonus,
      socialInsurance: totals.socialInsurance,
      withheld: totals.withheld,
    },
    declaration:
      override ??
      (declaration?.declared ? declaration.declaration : null) ??
      emptyYearEndDeclaration(),
    table: context.table,
  };
  const result = calculateYearEnd(input);
  const blockers: string[] = [];
  const inDecemberRun = decemberItem !== null;
  const reason = notAdjustedReason({ employee, result, inDecemberRun }, context);
  if (reason) blockers.push(reason);
  const december = `${context.year} 年 12 月の支給`;
  if (!context.decemberRun) {
    blockers.push(
      `${december}がまだ確定していません。年末調整は 12 月の支給を確定した後に行います`,
    );
  }
  if (!declaration?.declared) {
    blockers.push("申告をまだ保存していません。申告を保存してから確定します");
  }
  for (const item of result.ineligible) if (item.message !== reason) blockers.push(item.message);
  return {
    employee,
    declaration,
    totals,
    input,
    result,
    inDecemberRun,
    notAdjustedReason: reason,
    blockers,
  };
}

// ---------------------------------------------------------------------------------------------
// 年末調整 (§11): 確定した記録
// ---------------------------------------------------------------------------------------------

/** A confirmed 年末調整 (read back from its snapshot and recalculated with its table). */
export interface YearEndRecord {
  id: string;
  year: number;
  employeeId: string;
  settledRun: { id: string; payMonth: YearMonth; paymentDate: CalendarDate; kind?: "bonus" };
  /** What was calculated (the table pinned to the version used). */
  input: Omit<YearEndInput, "table">;
  /** The runs the totals came from, as at confirmation. */
  runs: YearEndRunLine[];
  result: YearEndResult;
  /** 精算の仕訳; `null` when 過不足 was 0. */
  settlementEntry: EntryRef | null;
  confirmedAt: Date;
  confirmedBy: string;
}

const snapshotRunSchema = z.object({
  kind: z.enum(["monthly", "bonus"]),
  runId: z.string().min(1),
  payMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  label: z.string().min(1),
  pay: z.string().regex(/^\d+$/),
  socialInsurance: z.string().regex(/^\d+$/),
  prior: z.boolean().optional(),
  dependents: z.number().int().nonnegative().nullable().optional(),
  withheld: z.string().regex(/^\d+$/),
});

const yearEndSnapshotSchema = z.object({
  input: yearEndSnapshotInputSchema,
  runs: z.array(snapshotRunSchema),
  result: z.record(z.string(), z.unknown()),
});

/**
 * The snapshot read back: the inputs through the declaration's schema, the result recalculated with
 * the pinned table and checked against the stored 年調年税額 and 過不足 (a mismatch is a data bug).
 */
function readYearEnd(
  row: PayrollYearEnd,
  run: StoredRun | StoredBonusRun | undefined,
  entry: EntryRef | null,
): YearEndRecord {
  const parsed = yearEndSnapshotSchema.safeParse(row.snapshot);
  if (!parsed.success) throw new Error(`payroll year-end ${row.id}: the snapshot is malformed`);
  const table = findTableById(row.tableId);
  if (table?.kind !== "year-end") {
    throw new Error(
      `payroll year-end ${row.id}: ${row.tableId} is not a registered year-end table`,
    );
  }
  if (!run) throw new Error(`payroll year-end ${row.id}: run ${row.settledRunId} is missing`);
  const input = parsed.data.input;
  const result = calculateYearEnd({ ...input, table });
  if (result.annualTax !== row.annualTax || result.difference !== row.difference) {
    throw new Error(`payroll year-end ${row.id}: the recalculation differs from the stored result`);
  }
  return {
    id: row.id,
    year: row.year,
    employeeId: row.employeeId,
    settledRun: {
      id: run.row.id,
      payMonth: run.payMonth,
      paymentDate: run.paymentDate,
      ...(row.settledBonusRunId ? { kind: "bonus" as const } : {}),
    },
    input,
    runs: parsed.data.runs.map((line) => ({
      kind: line.kind,
      runId: line.runId,
      payMonth: line.payMonth as YearMonth,
      paymentDate: line.paymentDate as CalendarDate,
      label: line.label,
      pay: BigInt(line.pay),
      socialInsurance: BigInt(line.socialInsurance),
      withheld: BigInt(line.withheld),
      ...(line.prior ? { prior: true } : {}),
      ...(line.dependents !== undefined ? { dependents: line.dependents } : {}),
    })),
    result,
    settlementEntry: entry,
    confirmedAt: row.confirmedAt,
    confirmedBy: row.confirmedBy,
  };
}

async function readYearEnds(
  db: Db,
  rows: readonly PayrollYearEnd[],
  runs: readonly StoredRun[],
): Promise<Map<string, YearEndRecord>> {
  const [refs, bonusRows] = await Promise.all([
    entryRefs(
      db,
      rows.map((row) => row.settlementEntryId),
    ),
    db.payrollBonusRun.findMany({
      where: {
        id: {
          in: rows.flatMap(({ settledBonusRunId }) =>
            settledBonusRunId ? [settledBonusRunId] : [],
          ),
        },
      },
    }),
  ]);
  const bonusById = new Map(bonusRows.map((row) => [row.id, toStoredBonusRun(row)]));
  const byId = new Map(runs.map((run) => [run.row.id, run]));
  return new Map(
    rows.map((row) => [
      row.employeeId,
      readYearEnd(
        row,
        row.settledBonusRunId ? bonusById.get(row.settledBonusRunId) : byId.get(row.settledRunId),
        row.settlementEntryId ? (refs.get(row.settlementEntryId) ?? null) : null,
      ),
    ]),
  );
}

/** The confirmed 年末調整 of `employeeId` for `year`, or `null`. */
export async function getYearEndRecord(
  db: Db,
  year: number,
  employeeId: string,
): Promise<YearEndRecord | null> {
  if (!Number.isSafeInteger(year) || typeof employeeId !== "string" || employeeId === "") {
    return null;
  }
  const row = await db.payrollYearEnd.findUnique({
    where: { year_employeeId: { year, employeeId } },
  });
  if (!row) return null;
  const records = await readYearEnds(db, [row], await loadRuns(db));
  return records.get(employeeId) ?? null;
}

// ---------------------------------------------------------------------------------------------
// 年末調整 (§11.5): 一覧・プレビュー・確定
// ---------------------------------------------------------------------------------------------

/** The December run a settlement goes with, as the screens show it. */
export interface YearEndDecemberRun {
  id: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  /** `null`: 未払金〔給与〕. */
  payFromWallet: { id: string; name: string } | null;
}

async function decemberRunView(db: Db, run: StoredRun | null): Promise<YearEndDecemberRun | null> {
  if (!run) return null;
  const wallet = run.row.payFromWalletId
    ? await db.wallet.findUnique({
        where: { id: run.row.payFromWalletId },
        select: { id: true, name: true },
      })
    : null;
  return {
    id: run.row.id,
    payMonth: run.payMonth,
    paymentDate: run.paymentDate,
    payFromWallet: wallet,
  };
}

/** One person of 年末調整の一覧. */
export interface YearEndListRow {
  prior?: boolean;
  employee: Pick<EmployeeRecord, "id" | "name" | "kind" | "isActive" | "taxColumn">;
  /** The saved declaration's time, `null` = 未入力. */
  declaration: { updatedAt: Date; updatedBy: string } | null;
  ledgerDependents: number;
  declaredDependents: number | null;
  inDecemberRun: boolean;
  notAdjustedReason: string | null;
  /** The confirmed result, or the preview's (概算) when not confirmed. */
  result: YearEndResult;
  /** Why 確定 is not possible yet (empty when confirmed or ready). */
  blockers: string[];
  confirmed: {
    id: string;
    confirmedAt: Date;
    confirmedBy: string;
    settlementEntry: EntryRef | null;
  } | null;
}

export interface YearEndOverview {
  year: number;
  table: TableRef;
  decemberRun: YearEndDecemberRun | null;
  rows: YearEndListRow[];
}

/**
 * 年末調整の一覧 (§11.5) of `year`: everyone paid in the year (monthly or bonus), every active
 * employee and everyone with a declaration or a confirmed 年末調整 of the year; the declaration's
 * state, the estimated (or confirmed) 過不足, and what still blocks 確定. Throws
 * `PayrollTableMissingError` for a year without data.
 */
export async function loadYearEnd(
  db: Db,
  year: number,
  reviewer?: string,
): Promise<YearEndOverview> {
  const context = await loadYearEndContext(db, year);
  const [employees, declarations, confirmedRows, submissions] = await Promise.all([
    db.employee.findMany({ where: { payrollReady: true } }),
    db.payrollYearEndDeclaration.findMany({ where: { year } }),
    db.payrollYearEnd.findMany({ where: { year } }),
    reviewer
      ? db.yearEndSubmission.findMany({
          where: { year, status: "submitted" },
          select: { id: true, employeeId: true, encrypted: true },
        })
      : [],
  ]);
  const submitted = new Map(submissions.map((row) => [row.employeeId, row]));
  const confirmed = await readYearEnds(db, confirmedRows, context.runs);
  const declared = new Map(declarations.map((row) => [row.employeeId, toDeclarationRecord(row)]));
  const paid = new Set(context.prior.map((p) => p.employeeId));
  for (const run of context.runs) {
    if (inYear(run.paymentDate, year)) for (const item of run.items) paid.add(item.employeeId);
  }
  for (const run of context.bonuses) {
    if (inYear(run.paymentDate, year)) for (const item of run.items) paid.add(item.employeeId);
  }
  const listed = employees
    .filter(
      (row: Employee) =>
        row.isActive ||
        paid.has(row.id) ||
        declared.has(row.id) ||
        confirmed.has(row.id) ||
        submitted.has(row.id),
    )
    .sort(employeeOrder)
    .map(toEmployeeRecord);
  const rows = listed.map((employee): YearEndListRow => {
    const declaration = declared.get(employee.id) ?? null;
    const record = confirmed.get(employee.id) ?? null;
    const plan = planFor(context, employee, declaration, null);
    const submission = submitted.get(employee.id);
    const review = submission ? decryptDeclaration(submission) : null;
    const comparison = review ?? (declaration?.declared ? declaration.declaration : null);
    const income = review
      ? calculateYearEnd({ ...plan.input, declaration: review }).totalIncome
      : plan.result.totalIncome;
    return {
      employee: {
        id: employee.id,
        name: employee.name,
        kind: employee.kind,
        isActive: employee.isActive,
        taxColumn: plan.input.taxColumn,
      },
      prior: context.prior.some((p) => p.employeeId === employee.id),
      ledgerDependents: employee.dependents,
      // 乙欄の人数は従たる給与の申告によるため、年末調整の申告とは比べない。
      declaredDependents:
        comparison && employee.taxColumn === "kou"
          ? withholdingDependentCount(comparison, context.table, income)
          : null,
      declaration: declaration?.declared
        ? { updatedAt: declaration.updatedAt, updatedBy: declaration.updatedBy }
        : null,
      inDecemberRun: plan.inDecemberRun,
      notAdjustedReason: record ? null : plan.notAdjustedReason,
      result: record?.result ?? plan.result,
      blockers: record ? [] : plan.blockers,
      confirmed: record
        ? {
            id: record.id,
            confirmedAt: record.confirmedAt,
            confirmedBy: record.confirmedBy,
            settlementEntry: record.settlementEntry,
          }
        : null,
    };
  });
  if (reviewer) {
    for (const { id } of submissions) {
      await auditPersonalDataAccess(db, reviewer, "view", cipherKey(id));
    }
  }
  return {
    year,
    table: tableRef(context.table),
    decemberRun: await decemberRunView(db, context.decemberRun),
    rows,
  };
}

/** The 源泉所得税 deadline the settlement goes into and the entry it posts. */
export interface YearEndSettlementPreview {
  slot: { ruleKey: string; title: string; dueDate: CalendarDate };
  /** `null` when 過不足 is 0 (nothing is posted) or the ledger refuses it (see `blockers`). */
  entry: PayrollEntryPreview | null;
}

/** 年末調整の画面 (§11.5): the declaration, the year's totals, every step and what 確定 does. */
export interface YearEndPreview {
  year: number;
  table: TableRef;
  /** The year's birth-date ranges (特定扶養・老人・16 歳以上・23 歳未満), for the form's help. */
  birthDates: YearEndTable["birthDates"];
  employee: EmployeeRecord;
  /** The saved declaration, `null` = 未入力. */
  declaration: YearEndDeclarationRecord | null;
  /** What the result was computed with: the form's values, else the saved declaration, else empty. */
  usedDeclaration: YearEndDeclaration;
  totals: YearEndTotals;
  /** 甲欄 / 乙欄 at the last pay (the December run's), else the master data's. */
  taxColumn: "kou" | "otsu";
  result: YearEndResult;
  decemberRun: YearEndDecemberRun | null;
  inDecemberRun: boolean;
  /** Why 確定 is not possible now; empty when it is. */
  blockers: string[];
  /** `null` until the December run is confirmed. */
  settlement: YearEndSettlementPreview | null;
  settlementLabel: string;
  /** Set once confirmed (the screen then shows this record instead of the preview). */
  confirmed: YearEndRecord | null;
}

/**
 * The 年末調整 of one person (§11.5), without writing anything: the totals of the confirmed runs paid
 * in the year, the saved declaration (or `options.declaration`, the form's unsaved values) and every
 * step, the December run, the settlement entry it would post (the ledger's checks included) and the
 * blockers of 確定.
 */
export async function previewYearEnd(
  db: Db,
  year: number,
  employeeId: string,
  options: { declaration?: YearEndDeclarationFormInput } = {},
): Promise<YearEndPreview> {
  const override = options.declaration ? yearEndDeclarationSchema.parse(options.declaration) : null;
  const context = await loadYearEndContext(db, year);
  const row =
    typeof employeeId === "string" && employeeId !== ""
      ? await db.employee.findUnique({ where: { payrollReady: true, id: employeeId } })
      : null;
  if (!row) {
    throw new SettingsError("従業員が見つかりません。画面を読み込み直してください", {
      field: "employeeId",
    });
  }
  const employee = toEmployeeRecord(row);
  const [declarationRow, confirmedRow] = await Promise.all([
    db.payrollYearEndDeclaration.findUnique({
      where: { year_employeeId: { year, employeeId } },
    }),
    db.payrollYearEnd.findUnique({ where: { year_employeeId: { year, employeeId } } }),
  ]);
  const declaration = declarationRow ? toDeclarationRecord(declarationRow) : null;
  const confirmed = confirmedRow
    ? ((await readYearEnds(db, [confirmedRow], context.runs)).get(employeeId) ?? null)
    : null;
  const plan = planFor(context, employee, declaration, override);
  const blockers = confirmed ? [] : [...plan.blockers];
  const choice = await settlementChoice(db, context, employeeId);
  const run = choice.run;
  if (!confirmed) {
    const submission = await db.yearEndSubmission.findUnique({
      where: { year_employeeId: { year, employeeId } },
    });
    if (submission && submission.status !== "accepted")
      blockers.push("本人の申告を確認してから確定してください");
    if (!run && context.decemberRun)
      blockers.push(`${choice.label}を確定し、この人の支給を確かめてください`);
    if (
      choice.target.startsWith("january") &&
      plan.result.difference > 0n &&
      !choice.januaryApproved
    ) {
      blockers.push("翌年に不足額を徴収する条件と承認を確かめてください");
    }
  }
  let settlement: YearEndSettlementPreview | null = null;
  if (run) {
    const slot = withholdingSlot(run.payMonth, run.row.withholdingSpecialDue);
    const difference = confirmed?.result.difference ?? plan.result.difference;
    let entry: PayrollEntryPreview | null = null;
    const entryPlan = buildYearEndSettlementEntry({
      year,
      name: employee.name,
      difference,
      payFrom: "accrued",
    });
    if (entryPlan) {
      try {
        const refs = await loadLedgerRefs(db, {
          date: run.paymentDate,
          walletId: null,
          lock: false,
          dateField: "paymentDate",
          walletField: "payFromWalletId",
        });
        const built = toJournalEntry(entryPlan, refs, {
          date: run.paymentDate,
          sourceId: "preview",
          pendingSubAccounts: true,
        });
        if (!confirmed) assertPostable(built.entry, refs);
        entry = built.preview;
      } catch (error) {
        if (!(error instanceof LedgerValidationError || error instanceof SettingsError))
          throw error;
        if (!confirmed) blockers.push(error.message);
      }
    }
    if (!confirmed && difference !== 0n) {
      const item = await db.calendarItem.findFirst({
        where: { fiscalYearId: null, ruleKey: slot.ruleKey },
      });
      if (item?.completedAt) {
        blockers.push(
          `「${item.title}」は納付済みにしています。給与 › 毎月 › 納付の予定 で納付を取り消すか、精算先を翌年 1 月の給与にしてください`,
        );
      }
    }
    settlement = {
      slot: { ruleKey: slot.ruleKey, title: slot.title, dueDate: slot.dueDate },
      entry,
    };
  }
  return {
    year,
    table: tableRef(context.table),
    birthDates: context.table.birthDates,
    employee,
    declaration: declaration?.declared ? declaration : null,
    usedDeclaration: plan.input.declaration,
    totals: plan.totals,
    taxColumn: plan.input.taxColumn,
    result: confirmed?.result ?? plan.result,
    decemberRun: await decemberRunView(db, context.decemberRun),
    inDecemberRun: plan.inDecemberRun,
    blockers,
    settlement,
    settlementLabel: choice.label,
    confirmed,
  };
}

/**
 * 年末調整を確定 (§11.4): in one transaction — the payroll lock → the plan (as the preview, with the
 * saved declaration) → the checks (the December run includes the person, a saved declaration, 対象,
 * not confirmed yet, what the dialog showed, the deadline still open, no paid deadline moves) → the
 * settlement entry on the December run's payment date (過納 2300 預り金〔源泉所得税〕 / 2100 未払金
 * 〔給与〕 or the run's wallet, 不足 the reverse, none for 0) → the `PayrollYearEnd` row → the 源泉所得税
 * deadline when there was none → the audit log `payroll_year_end.confirm`.
 */
export async function confirmYearEnd(
  db: Db,
  year: number,
  employeeId: string,
  options: ActorOptions & {
    /** 年調年税額 and 過不足 the confirmation dialog showed (whole yen, as bigint or digits). */
    expected?: YearEndConfirmInput["expected"];
    settlementLabel?: string;
  },
): Promise<YearEndRecord> {
  const data = yearEndConfirmSchema.parse({
    year,
    employeeId,
    expected: options.expected ?? null,
    settlementLabel: options.settlementLabel,
  });
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await lockPayrollEmployees(tx, [data.employeeId]);
    const context = await loadYearEndContext(tx, data.year);
    const row = await tx.employee.findUnique({
      where: { payrollReady: true, id: data.employeeId },
    });
    if (!row) {
      throw new SettingsError("従業員が見つかりません。画面を読み込み直してください", {
        field: "employeeId",
      });
    }
    const employee = toEmployeeRecord(row);
    const key = { year_employeeId: { year: data.year, employeeId: data.employeeId } };
    if (await tx.payrollYearEnd.findUnique({ where: key, select: { id: true } })) {
      throw new SettingsError(
        `${employee.name}さんの ${data.year} 年分の年末調整は確定済みです。画面を読み込み直してください`,
      );
    }
    const declarationRow = await tx.payrollYearEndDeclaration.findUnique({ where: key });
    const declaration = declarationRow ? toDeclarationRecord(declarationRow) : null;
    const plan = planFor(context, employee, declaration, null);
    const [blocker] = plan.blockers;
    if (blocker !== undefined) throw new SettingsError(blocker);
    const submission = await tx.yearEndSubmission.findUnique({
      where: key,
      select: { status: true, returnRequestedAt: true },
    });
    if (submission && submission.status !== "accepted")
      throw new SettingsError("本人の申告を確認してから確定してください");
    if (submission?.returnRequestedAt)
      throw new SettingsError("本人の差戻し依頼を確認してから年末調整を確定してください");
    const choice = await settlementChoice(tx, context, employeeId);
    if (data.settlementLabel !== undefined && data.settlementLabel !== choice.label) {
      throw new SettingsError("精算先が変わりました。画面を読み込み直してから確定してください");
    }
    const run = choice.run;
    const { result } = plan;
    if (!run) throw new SettingsError(`${choice.label}を確定し、この人の支給を確かめてください`);
    if (choice.target.startsWith("january") && result.difference > 0n && !choice.januaryApproved) {
      throw new SettingsError("翌年に不足額を徴収する条件と承認を確かめてください");
    }
    const settledRunId = choice.bonus ? context.decemberRun!.row.id : run.row.id;
    const settledBonusRunId = choice.bonus ? run.row.id : null;
    if (
      data.expected &&
      (data.expected.annualTax !== result.annualTax ||
        data.expected.difference !== result.difference)
    ) {
      throw new SettingsError(
        `計算の結果が確認した内容と変わりました（年調年税額 ${formatYen(data.expected.annualTax)} 円 → ${formatYen(result.annualTax)} 円、過不足 ${formatYen(data.expected.difference)} 円 → ${formatYen(result.difference)} 円）。画面を読み込み直して、もう一度確かめてください`,
      );
    }

    const slot = withholdingSlot(run.payMonth, run.row.withholdingSpecialDue);
    const existingSlot =
      result.difference === 0n
        ? null
        : await tx.calendarItem.findFirst({ where: { fiscalYearId: null, ruleKey: slot.ruleKey } });
    if (existingSlot?.completedAt) {
      throw new SettingsError(
        `「${existingSlot.title}」は納付済みにしています。給与 › 毎月 › 納付の予定 で納付を取り消すか、精算先を翌年 1 月の給与にしてください`,
      );
    }
    const summary = summarizeYearEndSettlement({
      payMonth: run.payMonth,
      withholdingSpecialDue: run.row.withholdingSpecialDue,
      difference: result.difference,
    });
    if (result.difference !== 0n) await assertPaidPaymentsUnchanged(tx, [summary]);

    const id = newId();
    let settlementEntryId: string | null = null;
    const entryPlan = buildYearEndSettlementEntry({
      year: data.year,
      name: employee.name,
      difference: result.difference,
      payFrom: "accrued",
    });
    if (entryPlan) {
      try {
        const refs = await loadLedgerRefs(tx, {
          date: run.paymentDate,
          walletId: null,
          lock: true,
          dateField: "paymentDate",
          walletField: "payFromWalletId",
        });
        await ensurePayrollSubAccounts(tx, refs, options);
        const { entry } = toJournalEntry(entryPlan, refs, {
          date: run.paymentDate,
          sourceId: id,
          pendingSubAccounts: false,
        });
        settlementEntryId = (
          await postJournalEntryInTransaction(
            tx,
            { ...entry, fiscalYearId: refs.fiscalYear.id },
            options,
          )
        ).id;
      } catch (error) {
        if (error instanceof LedgerValidationError) throw withDateField(error, "paymentDate");
        throw error;
      }
    }

    const { table: _table, ...input } = plan.input;
    // The snapshot keeps what the calculation read; the names of §12.2 stay in the declaration.
    const snapshot = toAuditJson({
      input: { ...input, declaration: yearEndCalculationPart(input.declaration) },
      runs: plan.totals.runs,
      result,
    });
    await tx.payrollYearEnd
      .create({
        data: {
          id,
          year: data.year,
          employeeId: data.employeeId,
          settledRunId,
          settledBonusRunId,
          tableId: context.table.id,
          snapshot,
          annualTax: result.annualTax,
          difference: result.difference,
          settlementEntryId,
          confirmedBy: options.actor,
        },
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new SettingsError(
            `${employee.name}さんの ${data.year} 年分の年末調整は確定済みです。画面を読み込み直してください`,
          );
        }
        throw error;
      });
    const deliveryKind = settledBonusRunId ? "bonus" : "monthly";
    const deliverySourceId = settledBonusRunId ?? settledRunId;
    const publishedDelivery = await tx.payrollDelivery.findFirst({
      where: {
        kind: deliveryKind,
        sourceId: deliverySourceId,
        employeeId: employee.id,
        revokedAt: null,
      },
      select: { id: true },
    });
    if (publishedDelivery) {
      const recipient = await tx.user.findUnique({
        where: { employeeId: employee.id },
        select: { id: true },
      });
      if (recipient)
        await queueNotification(tx, {
          recipientId: recipient.id,
          kind: "payroll_adjusted",
          eventKey: `payroll_adjusted:${id}`,
          resourceId: publishedDelivery.id,
        });
    }
    if (result.difference !== 0n && !existingSlot) {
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
    // 給与支払報告書・法定調書合計表の提出 (§12.4): made by the year's first 年末調整 (once).
    const annual = annualReportSlot(data.year);
    if (
      !(await tx.calendarItem.findFirst({
        where: { fiscalYearId: null, ruleKey: annual.ruleKey },
        select: { id: true },
      }))
    ) {
      await tx.calendarItem.create({
        data: {
          id: newId(),
          fiscalYearId: null,
          kind: "filing",
          title: annual.title,
          dueDate: toDbDate(annual.dueDate),
          ruleKey: annual.ruleKey,
        },
      });
    }
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_year_end.confirm",
      entity: "payroll_year_end",
      entityId: id,
      after: {
        year: data.year,
        employeeId: data.employeeId,
        settledRunId,
        settledBonusRunId,
        tableId: context.table.id,
        declarationId: declaration?.id ?? null,
        totalPay: result.totalPay,
        annualTax: result.annualTax,
        withheld: result.withheld,
        difference: result.difference,
        settlementEntryId,
        ruleKey: result.difference === 0n ? null : slot.ruleKey,
      },
    });
    const record = await getYearEndRecord(tx, data.year, data.employeeId);
    if (!record) throw new Error(`payroll year-end ${id} disappeared`);
    return record;
  });
}

// ---------------------------------------------------------------------------------------------
// 源泉徴収簿 (§11.4)
// ---------------------------------------------------------------------------------------------

/** One monthly pay of 源泉徴収簿. */
export interface WithholdingLedgerMonth {
  priorLabel?: string;
  dependentsMissing?: boolean;
  runId: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  /** 総支給金額 (課税). */
  taxablePay: Money;
  /** 非課税 (通勤手当). */
  nonTaxablePay: Money;
  /** 社会保険料 (健保・介護・支援金・厚年、調整後). */
  socialInsurance: Money;
  employmentInsurance: Money;
  /** 社会保険料等控除後の給与等の金額. */
  withholdingBase: Money;
  /** 甲欄の扶養親族等の数, `null` for 乙欄. */
  dependents: number | null;
  /** 算出税額 (税額表) and the adjustment. */
  tableTax: Money;
  adjustment: Money;
  /** 差引徴収税額. */
  withheld: Money;
}

/** One bonus of 源泉徴収簿. */
export interface WithholdingLedgerBonus {
  runId: string;
  payMonth: YearMonth;
  paymentDate: CalendarDate;
  title: string;
  bonus: Money;
  socialInsurance: Money;
  employmentInsurance: Money;
  withholdingBase: Money;
  /** 「4.084%」 or how the monthly table was used. */
  rate: string;
  withheld: Money;
}

/** 源泉徴収簿 of one person and year (§11.4), derived from the confirmed records. */
export interface WithholdingLedger {
  year: number;
  companyName: string;
  employee: { id: string; name: string; kind: WorkerKind };
  months: WithholdingLedgerMonth[];
  bonuses: WithholdingLedgerBonus[];
  totals: {
    taxablePay: Money;
    socialInsurance: Money;
    employmentInsurance: Money;
    withheld: Money;
    bonus: Money;
    bonusSocialInsurance: Money;
    bonusEmploymentInsurance: Money;
    bonusWithheld: Money;
  };
  /** 年末調整の欄: the confirmed one, or the estimate (概算) while not confirmed. */
  yearEnd:
    | {
        state: "confirmed" | "estimate";
        result: YearEndResult;
        confirmedAt: Date | null;
        settlementEntry: EntryRef | null;
      }
    | { state: "unavailable"; message: string };
}

/**
 * 源泉徴収簿 (§11.4): the person's monthly pays and bonuses paid in `year` (by payment date) from the
 * confirmed runs, and the 年末調整 columns (confirmed, or the estimate with the saved declaration).
 * `null` when there is no such employee.
 */
export async function loadWithholdingLedger(
  db: Db,
  year: number,
  employeeId: string,
): Promise<WithholdingLedger | null> {
  if (!Number.isSafeInteger(year) || typeof employeeId !== "string" || employeeId === "") {
    return null;
  }
  const row = await db.employee.findUnique({ where: { payrollReady: true, id: employeeId } });
  if (!row) return null;
  const [prior, runs, bonusRuns, company] = await Promise.all([
    loadPriorPay(db, { year, employeeId }),
    loadRuns(db),
    loadBonusRuns(db),
    db.company.findFirst({ select: { name: true } }),
  ]);
  const months: WithholdingLedgerMonth[] = [];
  for (const run of runs) {
    if (!inYear(run.paymentDate, year)) continue;
    const item = run.items.find((candidate) => candidate.employeeId === employeeId);
    if (!item) continue;
    const { input, result } = item;
    months.push({
      runId: run.row.id,
      payMonth: run.payMonth,
      paymentDate: run.paymentDate,
      taxablePay: input.taxablePay,
      nonTaxablePay: input.nonTaxablePay,
      socialInsurance: result.socialInsuranceEmployeeTotal,
      employmentInsurance: result.employmentInsurance?.employee ?? 0n,
      withholdingBase: result.withholdingBase,
      dependents: input.taxColumn.column === "kou" ? input.taxColumn.dependents : null,
      tableTax: result.incomeTax,
      adjustment: result.adjustments.incomeTax,
      withheld: result.incomeTaxTotal,
    });
  }
  const bonuses: WithholdingLedgerBonus[] = [];
  for (const run of bonusRuns) {
    if (!inYear(run.paymentDate, year)) continue;
    const item = run.items.find((candidate) => candidate.employeeId === employeeId);
    if (!item || item.result.bonus === 0n) continue;
    const { result } = item;
    bonuses.push({
      runId: run.row.id,
      payMonth: run.payMonth,
      paymentDate: run.paymentDate,
      title: run.row.title,
      bonus: result.bonus,
      socialInsurance: result.socialInsurance.employeeTotal,
      employmentInsurance: result.employmentInsurance?.employee ?? 0n,
      withholdingBase: result.withholdingBase,
      rate:
        result.withholding.method === "rate" && result.withholding.ratePercent !== null
          ? `${result.withholding.ratePercent}%`
          : BONUS_WITHHOLDING_METHOD_LABELS[result.withholding.method],
      withheld: result.incomeTax,
    });
  }
  for (const p of prior) {
    const common = {
      runId: p.id,
      payMonth: p.payMonth,
      paymentDate: p.paymentDate,
      socialInsurance: p.socialInsurance,
      employmentInsurance: p.employmentInsurance,
      withholdingBase: p.withholdingBase,
      withheld: p.withheld,
    };
    if (p.kind === "bonus")
      bonuses.push({ ...common, bonus: p.taxablePay, title: priorLabel(p), rate: "—" });
    else
      months.push({
        ...common,
        priorLabel: priorLabel(p),
        dependentsMissing: p.taxColumn === "kou" && p.dependents === null,
        taxablePay: p.taxablePay,
        nonTaxablePay: p.nonTaxablePay,
        dependents: p.dependents,
        tableTax: p.withheld,
        adjustment: 0n,
      });
  }
  const byDate = <T extends { paymentDate: CalendarDate }>(a: T, b: T) =>
    a.paymentDate < b.paymentDate ? -1 : a.paymentDate > b.paymentDate ? 1 : 0;
  months.sort(byDate);
  bonuses.sort(byDate);
  const sum = <T>(rows: readonly T[], pick: (row: T) => Money) =>
    rows.reduce((total, item) => total + pick(item), 0n);

  let yearEnd: WithholdingLedger["yearEnd"];
  try {
    const preview = await previewYearEnd(db, year, employeeId);
    yearEnd = preview.confirmed
      ? {
          state: "confirmed",
          result: preview.confirmed.result,
          confirmedAt: preview.confirmed.confirmedAt,
          settlementEntry: preview.confirmed.settlementEntry,
        }
      : { state: "estimate", result: preview.result, confirmedAt: null, settlementEntry: null };
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    yearEnd = { state: "unavailable", message: error.message };
  }

  return {
    year,
    companyName: company?.name ?? "",
    employee: { id: row.id, name: row.name, kind: row.kind },
    months,
    bonuses,
    totals: {
      taxablePay: sum(months, (month) => month.taxablePay),
      socialInsurance: sum(months, (month) => month.socialInsurance),
      employmentInsurance: sum(months, (month) => month.employmentInsurance),
      withheld: sum(months, (month) => month.withheld),
      bonus: sum(bonuses, (bonus) => bonus.bonus),
      bonusSocialInsurance: sum(bonuses, (bonus) => bonus.socialInsurance),
      bonusEmploymentInsurance: sum(bonuses, (bonus) => bonus.employmentInsurance),
      bonusWithheld: sum(bonuses, (bonus) => bonus.withheld),
    },
    yearEnd,
  };
}

// ---------------------------------------------------------------------------------------------
// 法定調書 (§12): 源泉徴収票・給与支払報告書・合計表・報酬の支払調書
// ---------------------------------------------------------------------------------------------

/** Whether a recipient's 源泉徴収票 has the 年末調整 in it. */
export type StatementState = "adjusted" | "not_adjusted" | "pending";

/** One recipient of the year (everyone paid in it): the slip and what to do with it. */
export interface StatementRecipient {
  prior?: boolean;
  employee: Pick<EmployeeRecord, "id" | "name" | "kind" | "isActive" | "leftOn">;
  slip: WithholdingSlip;
  /**
   * `adjusted`: the confirmed 年末調整 is in the slip. `not_adjusted`: 年末調整の対象外 (乙欄・年の
   * 中途の退職・2,000 万円超など; `reason`). `pending`: 対象 but not confirmed yet (`reason`): the slip
   * waits for it.
   */
  state: StatementState;
  reason: string | null;
  /** 給与支払報告書を市区町村に出す (年の中途の退職者で 30 万円以下を除く). */
  inSalaryReport: boolean;
  /** 源泉徴収票を税務署に出す範囲 (2027 年 1 月以後は給与支払報告書でみなし提出). */
  inTaxOffice: boolean;
  /** What the unified CSV and the 報告書 still lack (住所・フリガナ・市町村コード・氏名). */
  missing: string[];
  /** The saved declaration (with the names), `null` = none. */
  declaration: YearEndDeclarationRecord | null;
}

export interface StatementsOverview {
  year: number;
  payer: StatementPayer;
  table: TableRef;
  recipients: StatementRecipient[];
  /** 給与所得の源泉徴収票合計表の元データ (pending people counted as not adjusted). */
  totals: AnnualSalaryTotals;
  /** People whose 年末調整 is still to confirm. */
  pending: number;
}

async function loadPayer(db: Db): Promise<StatementPayer> {
  const company = await db.company.findFirst({
    select: { name: true, address: true, corporateNumber: true },
  });
  return {
    name: company?.name ?? "",
    address: company?.address ?? "",
    phone: null,
    corporateNumber: company?.corporateNumber ?? null,
  };
}

/** 甲欄 / 乙欄 at the year's last monthly pay of the person, else the master data's. */
function lastTaxColumn(employee: EmployeeRecord, context: YearEndContext): "kou" | "otsu" {
  const last = [...context.runs]
    .filter((run) => inYear(run.paymentDate, context.year))
    .reverse()
    .find((run) => run.items.some((item) => item.employeeId === employee.id));
  const item = last?.items.find((candidate) => candidate.employeeId === employee.id);
  const prior = [...context.prior]
    .reverse()
    .find((p) => p.employeeId === employee.id && p.kind === "monthly");
  return item
    ? item.input.taxColumn.column
    : prior
      ? prior.taxColumn === "otsu"
        ? "otsu"
        : "kou"
      : employee.taxColumn;
}

/** Why a person paid in the year has no 年末調整 (`null`: they should have one). */
function notAdjustedReason(
  plan: Pick<YearEndPlan, "employee" | "result" | "inDecemberRun">,
  context: YearEndContext,
): string | null {
  const retired = yearEndRetirementReason(
    plan.employee.leftOn,
    context.year,
    context.decemberRun?.paymentDate ?? null,
  );
  if (retired !== null) return retired;
  if (!context.decemberRun) return null;
  const [ineligible] = plan.result.ineligible;
  if (ineligible) return ineligible.message;
  if (!plan.inDecemberRun) {
    return `${context.year} 年 12 月の支給に入っていないので、年末調整の対象外です（最後の給与の支払時に在職していない）`;
  }
  return null;
}

async function statementRecipients(
  db: Db,
  year: number,
  onlyEmployeeId: string | null,
): Promise<{ context: YearEndContext; payer: StatementPayer; recipients: StatementRecipient[] }> {
  const context = await loadYearEndContext(db, year);
  const paid = new Set(context.prior.map((p) => p.employeeId));
  for (const run of context.runs) {
    if (inYear(run.paymentDate, year)) for (const item of run.items) paid.add(item.employeeId);
  }
  for (const run of context.bonuses) {
    if (!inYear(run.paymentDate, year)) continue;
    for (const item of run.items) if (item.result.bonus > 0n) paid.add(item.employeeId);
  }
  const wanted =
    onlyEmployeeId === null ? [...paid] : paid.has(onlyEmployeeId) ? [onlyEmployeeId] : [];
  const [rows, declarations, confirmedRows, payer] = await Promise.all([
    db.employee.findMany({ where: { payrollReady: true, id: { in: wanted } } }),
    db.payrollYearEndDeclaration.findMany({ where: { year, employeeId: { in: wanted } } }),
    db.payrollYearEnd.findMany({ where: { year, employeeId: { in: wanted } } }),
    loadPayer(db),
  ]);
  const confirmed = await readYearEnds(db, confirmedRows, context.runs);
  const declared = new Map(declarations.map((row) => [row.employeeId, toDeclarationRecord(row)]));
  const recipients = rows.sort(employeeOrder).map((row): StatementRecipient => {
    const employee = toEmployeeRecord(row);
    const declaration = declared.get(employee.id) ?? null;
    const record = confirmed.get(employee.id) ?? null;
    const plan = planFor(context, employee, declaration, null);
    const reason = record
      ? null
      : (plan.notAdjustedReason ?? plan.result.ineligible[0]?.message ?? null);
    const state: StatementState = record
      ? "adjusted"
      : reason !== null
        ? "not_adjusted"
        : "pending";
    const joinedOn =
      employee.hiredOn !== null && inYear(employee.hiredOn, year) ? employee.hiredOn : null;
    const slip = buildWithholdingSlip({
      year,
      payer,
      employee: {
        id: employee.id,
        name: employee.name,
        kind: employee.kind,
        birthDate: employee.birthDate,
        taxColumn: lastTaxColumn(employee, context),
        leftOn: employee.leftOn,
        joinedOn,
      },
      totals: plan.totals,
      declaration: declaration?.declaration ?? null,
      declared: declaration?.declared ?? false,
      yearEnd: record?.result ?? null,
      table: context.table,
    });
    return {
      employee: {
        id: employee.id,
        name: employee.name,
        kind: employee.kind,
        isActive: employee.isActive,
        leftOn: employee.leftOn,
      },
      slip,
      prior: context.prior.some((p) => p.employeeId === employee.id),
      state,
      reason:
        state === "pending"
          ? "年末調整をまだ確定していません。給与 › 年末調整 で確定してから源泉徴収票を出します"
          : reason,
      inSalaryReport: inSalaryReportRange(slip),
      inTaxOffice: inTaxOfficeRange(slip),
      missing: unifiedCsvIssues(slip),
      declaration,
    };
  });
  return { context, payer, recipients };
}

/**
 * 法定調書 of `year` (§12.2): everyone paid in the year (monthly or bonus) with the 源泉徴収票 (受給者
 * 交付用 for everyone; 給与支払報告書 for those in range: not 年の中途の退職者で 30 万円以下), the state
 * of the 年末調整, what the CSV still lacks, and the 合計表's rows. Throws `PayrollTableMissingError`
 * for a year without data.
 */
export async function loadStatements(db: Db, year: number): Promise<StatementsOverview> {
  const { context, payer, recipients } = await statementRecipients(db, year, null);
  return {
    year,
    payer,
    table: tableRef(context.table),
    recipients,
    totals: annualSalaryTotals(recipients.map((recipient) => recipient.slip)),
    pending: recipients.filter((recipient) => recipient.state === "pending").length,
  };
}

export async function invalidWithholdingRecipients(db: Db, year: number, employeeId?: string) {
  const paymentDate = { gte: new Date(`${year}-01-01`), lt: new Date(`${year + 1}-01-01`) };
  const [monthly, bonuses, yearEnds] = await Promise.all([
    db.payrollRun.findMany({ where: { paymentDate } }),
    db.payrollBonusRun.findMany({ where: { paymentDate } }),
    db.payrollYearEnd.findMany({
      where: { year, employeeId },
      select: { employeeId: true, settlementEntryId: true },
    }),
  ]);
  const sources = [
    ...monthly.map((row) => ({
      id: row.payEntryId,
      employees: toStoredRun(row).items.map(({ employeeId }) => employeeId),
    })),
    ...bonuses.map((row) => ({
      id: row.payEntryId,
      employees: toStoredBonusRun(row)
        .items.filter(({ result }) => result.bonus > 0n)
        .map(({ employeeId }) => employeeId),
    })),
    ...yearEnds.flatMap(({ employeeId, settlementEntryId }) =>
      settlementEntryId ? [{ id: settlementEntryId, employees: [employeeId] }] : [],
    ),
  ].filter((source) => employeeId === undefined || source.employees.includes(employeeId));
  const posted = new Set(
    (
      await db.journalEntry.findMany({
        where: { id: { in: sources.map(({ id }) => id) }, status: "posted" },
        select: { id: true },
      })
    ).map(({ id }) => id),
  );
  return new Set(sources.filter(({ id }) => !posted.has(id)).flatMap(({ employees }) => employees));
}

/** The 源泉徴収票 of one person and year, or `null` when the person was not paid in the year. */
export async function loadWithholdingSlip(
  db: Db,
  year: number,
  employeeId: string,
): Promise<StatementRecipient | null> {
  if (!Number.isSafeInteger(year) || typeof employeeId !== "string" || employeeId === "") {
    return null;
  }
  if ((await invalidWithholdingRecipients(db, year, employeeId)).has(employeeId)) return null;
  const { recipients } = await statementRecipients(db, year, employeeId);
  return recipients[0] ?? null;
}

/**
 * 法定調書の欄を保存 (§12.2): the recipient's フリガナ・住所・市町村コード・受給者番号, the names of the
 * saved declaration's people (in their order there) and 前職の支払者, merged into the declaration
 * (DB only; never a マイナンバー). Allowed after the 年末調整 is confirmed: nothing of the calculation
 * changes. Without a saved declaration only the recipient's fields are kept (a row the 年末調整 still
 * treats as 未入力). Audit log `payroll_year_end_declaration.save_statement`.
 */
export async function saveStatementFields(
  db: Db,
  input: YearEndStatementSaveInput,
  options: ActorOptions,
): Promise<YearEndDeclarationRecord> {
  const data = yearEndStatementSaveSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employee = await tx.employee.findUnique({
      where: { payrollReady: true, id: data.employeeId },
    });
    if (!employee) {
      throw new SettingsError("従業員が見つかりません。画面を読み込み直してください", {
        field: "employeeId",
      });
    }
    const key = { year_employeeId: { year: data.year, employeeId: data.employeeId } };
    const existing = await tx.payrollYearEndDeclaration.findUnique({ where: key });
    const current = existing ? toDeclarationRecord(existing) : null;
    const base = current?.declaration ?? emptyYearEndDeclaration();
    const changedShape =
      data.dependents.length !== base.dependents.length ||
      data.specificRelatives.length !== base.specificRelatives.length ||
      (data.spouse !== null) !== (base.spouse !== null);
    if (changedShape) {
      throw new SettingsError(
        "申告の配偶者・扶養親族が変わりました。画面を読み込み直してから氏名を入れてください",
      );
    }
    const merged: YearEndDeclaration = {
      ...base,
      recipient: data.recipient,
      dependents: base.dependents.map((dependent, index) => ({
        ...dependent,
        person: data.dependents[index]!,
      })),
      spouse: base.spouse && data.spouse ? { ...base.spouse, person: data.spouse } : base.spouse,
      specificRelatives: base.specificRelatives.map((relative, index) => ({
        ...relative,
        person: data.specificRelatives[index]!,
      })),
      previousEmployer:
        base.previousEmployer && data.previousPayer
          ? { ...base.previousEmployer, payer: data.previousPayer }
          : base.previousEmployer,
    };
    const id = existing?.id ?? newId();
    const stored = storeYearEndDeclaration(id, merged);
    const declarations =
      current && current.declared
        ? stored.declarations
        : { ...stored.declarations, [STATEMENT_ONLY_KEY]: true };
    const values = { addressesEncrypted: stored.addressesEncrypted, declarations };
    const row = existing
      ? await tx.payrollYearEndDeclaration.update({
          where: { id },
          data: { ...values, updatedBy: options.actor },
        })
      : await tx.payrollYearEndDeclaration.create({
          data: {
            id,
            year: data.year,
            employeeId: data.employeeId,
            ...values,
            updatedBy: options.actor,
          },
        });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "payroll_year_end_declaration.save_statement",
      entity: "payroll_year_end_declaration",
      entityId: row.id,
      ...(existing
        ? { before: redactYearEndAuditPayload({ declarations: existing.declarations }) }
        : {}),
      after: {
        year: data.year,
        employeeId: data.employeeId,
        declarations,
        addressChanged: declarationAddressChanged(current?.declaration, merged),
      },
    });
    return toDeclarationRecord(row);
  });
}

// 報酬、料金、契約金及び賞金の支払調書 -------------------------------------------------------

/** 報酬の支払調書 of `year`: the payees, the 合計表's rows and what the owner still has to settle. */
export interface FeeReportsOverview {
  year: number;
  payer: StatementPayer;
  aggregation: FeeAggregation;
  totals: FeeTotals;
  /** Payees not marked 個人 or 法人 yet (paid through 5410 / 5110 in the year). */
  undecided: FeePayee[];
  /** The account names of 5410 / 5110 (the screen's labels). */
  accountNames: Record<string, string>;
}

/**
 * 報酬の支払調書 (§12.2) of `year`: the posted entries dated in the year (a voided entry and its
 * reversal both left out, so a correction counts once) with a line of 5410 支払報酬料 or 5110 業務委託費,
 * read whole: each fee line's 支払金額 is its amount plus its share of the entry's 1400 仮払消費税
 * (`feeLinesOfEntries`: right for a 伝票, which keeps the tax in the line, and for a 支出 of a 税抜経理
 * year, which books it on 1400), the entry's 2300 預り金 is the 源泉徴収税額. Only partners marked 個人
 * get a 支払調書 (年間 5 万円超); unmarked ones are listed for the owner. `categories` is the 区分 chosen
 * on the screen (`<partnerId>.<accountCode>`), never stored.
 */
export async function loadFeeReports(
  db: Db,
  year: number,
  categories: Readonly<Record<string, FeeCategory>> = {},
): Promise<FeeReportsOverview> {
  const from = toDbDate(dateOf(year, 1, 1));
  const to = toDbDate(dateOf(year, 12, 31));
  const feeAccounts = await db.account.findMany({
    where: { code: { in: [...FEE_ACCOUNT_CODES] } },
    select: { id: true, code: true, name: true },
  });
  const [entries, payer] = await Promise.all([
    db.journalEntry.findMany({
      where: {
        status: "posted",
        reversalOfId: null,
        entryDate: { gte: from, lte: to },
        OR: [
          { lines: { some: { accountId: { in: feeAccounts.map((account) => account.id) } } } },
          {
            payableWithholding: {
              kind: { in: ["creative", "professional", "judicial_scrivener"] },
            },
          },
        ],
      },
      orderBy: [{ entryDate: "asc" }, { no: "asc" }],
      select: {
        id: true,
        no: true,
        entryDate: true,
        payableWithholding: {
          select: {
            kind: true,
            payments: { where: { entry: { status: "posted" } }, select: { amount: true } },
          },
        },
        lines: {
          orderBy: { lineNo: "asc" },
          select: {
            side: true,
            amount: true,
            taxAmount: true,
            partnerId: true,
            account: { select: { code: true } },
          },
        },
      },
    }),
    loadPayer(db),
  ]);
  const { lines, withholding } = feeLinesOfEntries(
    entries.map((entry): FeeEntry => {
      const fee = entry.payableWithholding;
      const declared = fee && fee.kind !== "none" && fee.kind !== "unknown";
      const listed = entry.lines.some((line) =>
        FEE_ACCOUNT_CODES.some((code) => code === line.account.code),
      );
      return {
        id: entry.id,
        no: entry.no,
        date: fromDbDate(entry.entryDate),
        lines: entry.lines.map((line) => ({
          accountCode:
            declared && !listed && line.side === "debit" && line.partnerId
              ? fee.kind === "creative"
                ? "5110"
                : "5410"
              : line.account.code,
          side: line.side,
          amount: line.amount,
          taxAmount: line.taxAmount,
          partnerId: line.partnerId,
        })),
      };
    }),
  );
  for (const entry of entries) {
    const amounts = entry.payableWithholding?.payments ?? [];
    if (amounts.length)
      withholding.push({
        entryId: entry.id,
        partnerId: null,
        amount: amounts.reduce((total, payment) => total + payment.amount, 0n),
      });
  }
  const partnerIds = [
    ...new Set(lines.flatMap((line) => (line.partnerId === null ? [] : [line.partnerId]))),
  ];
  const partners = await db.partner.findMany({
    where: { id: { in: partnerIds } },
    select: { id: true, name: true, address: true, isIndividual: true },
  });
  const aggregation = aggregateFeePayments({ lines, withholding, partners, categories });
  return {
    year,
    payer,
    aggregation,
    totals: feeReportTotals(aggregation.payees),
    undecided: aggregation.payees.filter((payee) => payee.partner.isIndividual === null),
    accountNames: Object.fromEntries(feeAccounts.map((account) => [account.code, account.name])),
  };
}

/** 法定調書合計表の元データ (§12.2): 給与 and 報酬 of the year. */
export interface AnnualTotals {
  year: number;
  payer: StatementPayer;
  salary: AnnualSalaryTotals;
  /** People whose 年末調整 is still to confirm (the salary rows change once they are). */
  pending: number;
  fees: FeeTotals;
  /** Payees not marked 個人 or 法人 yet (not in the 報酬 rows). */
  undecidedFees: number;
}

export async function loadAnnualTotals(
  db: Db,
  year: number,
  categories: Readonly<Record<string, FeeCategory>> = {},
): Promise<AnnualTotals> {
  const [statements, fees] = await Promise.all([
    loadStatements(db, year),
    loadFeeReports(db, year, categories),
  ]);
  return {
    year,
    payer: statements.payer,
    salary: statements.totals,
    pending: statements.pending,
    fees: fees.totals,
    undecidedFees: fees.undecided.length,
  };
}

/**
 * 個人 / 法人 / 未確認 of a partner (§12.2: only individuals get a 報酬の支払調書). Audit log
 * `partner.update` with the flag before and after.
 */
export async function setPartnerIndividual(
  db: Db,
  input: PartnerIndividualInput,
  options: ActorOptions,
): Promise<{ id: string; name: string; isIndividual: boolean | null }> {
  const data = partnerIndividualSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const current = await tx.partner.findUnique({ where: { id: data.id } });
    if (!current) throw new SettingsError("取引先が見つかりません。画面を読み込み直してください");
    if (current.isIndividual === data.isIndividual) {
      return { id: current.id, name: current.name, isIndividual: current.isIndividual };
    }
    const row = await tx.partner.update({
      where: { id: current.id },
      data: { isIndividual: data.isIndividual },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "partner.update",
      entity: "partner",
      entityId: row.id,
      before: { isIndividual: current.isIndividual },
      after: { isIndividual: row.isIndividual },
    });
    return { id: row.id, name: row.name, isIndividual: row.isIndividual };
  });
}

export async function pendingPriorYearEnd(db: Db, year: number) {
  const prior = year - 1;
  const hasRun = await db.payrollRun.findFirst({
    where: { payMonth: { startsWith: `${prior}-` } },
    select: { id: true },
  });
  if (!hasRun && !(await loadPriorPay(db, { year: prior })).length) return 0;
  try {
    const overview = await loadYearEnd(db, prior);
    return overview.rows.filter((row) => !row.notAdjustedReason && !row.confirmed).length;
  } catch (error) {
    if (error instanceof PayrollTableMissingError) return 0;
    throw error;
  }
}
