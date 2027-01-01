// Requires features: attendance payroll
/**
 * 給与 (22-payroll §5–§7, acceptance §7.3 except the screens): employees, a pay run's preview and
 * confirmation, the 2 entries, the payment schedule and its balances, payments, the append-only
 * run and the rejections. Every name and amount is fictional.
 *
 * The runs post into a fiscal year of their own (第 220 期, 2026-04-01〜2026-11-01, 税抜経理, closed
 * through 2026-05-31): the registered tables cover premium months 2026-03〜2027-02, and the other
 * test files keep fiscal year 1 to themselves. A trial balance carries every earlier entry, so the
 * entries are voided at the end (reversals, nothing deleted): other files see fiscal year 1 as seeded
 * whatever the order. Payments use the 役員立替 wallet.
 */
import { LedgerValidationError } from "@niho-finance/ledger";
import {
  calculatePayroll,
  suggestMapping,
  calculateAttendance,
  ATTENDANCE_COLUMNS,
  type TimeFormat,
  parsePayrollRunItems,
  parsePayrollTableIds,
  payrollInputOf,
  PayrollTableMissingError,
  pinnedTables,
  serializePayrollRunItems,
  type YearMonth,
} from "@niho-finance/payroll";
import { attendanceInput, attendanceAdjustments } from "../src/attendance";
import { Prisma, type FiscalYear, type PrismaClient } from "../src/prisma";
import { assert, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import {
  registerLeaveGrants,
  registerLeaveUse,
  cancelLeaveUse,
  activePayrollNoticeIds,
  applyOutgoingMatch,
  cancelPayrollPayment,
  confirmPayrollRun,
  getPayrollDeliveryPlan,
  loadOwnPayrollDelivery,
  listOwnPayrollDeliveries,
  markPayrollDeliverySeen,
  publishPayrollDelivery,
  queueDuePayrollDeliveries,
  recordPayrollHandoff,
  revokePayrollDelivery,
  setPayrollDeliveryConsent,
  createEmployee,
  getPayrollRun,
  listEmployees,
  loadEmployeeDetail,
  listPayrollRuns,
  listPayrollSchedule,
  loadOutgoingMatches,
  loadActionCenter,
  loadResidentTaxYear,
  saveResidentTaxNotice,
  loadPayrollDraft,
  loadPayslip,
  markPayrollPaymentDone,
  postPayrollPayment,
  payPayrollTaxFromStatement,
  cancelPayable,
  reopenWalletTransaction,
  postVoucherEntry,
  previewPayrollPayment,
  previewPayrollRun,
  regularPayRevisionDeadline,
  newId,
  toDbDate,
  savePayrollAllowance,
  savePayrollSettings,
  getPayrollSettings,
  previewAttendance,
  saveAttendance,
  saveDirectoryEmployee,
  setCompanyFeature,
  setEmployeeActive,
  undoPayrollHandoff,
  SettingsError,
  updateEmployee,
  voidJournalEntry,
  type EmployeeCreateInput,
  type PayrollPreview,
  type PayrollRunDetail,
  type PayrollRunValues,
} from "../src";
import { withdrawalFixture } from "./support/withdrawal";
import { hasTestDatabase } from "./support/database";
import { rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear, seededRefs, type SeededRefs } from "./support/refs";

const insurance = { kenpoPrefecture: "14", employmentInsuranceBusiness: "general" } as const;

const actor = "tester@example.com";

/** 第 220 期: only the payroll tests post here. */
async function payrollYear(prisma: PrismaClient): Promise<FiscalYear> {
  const existing = await prisma.fiscalYear.findFirst({ where: { no: 220 } });
  return (
    existing ??
    createFiscalYear(prisma, {
      no: 220,
      startDate: "2026-04-01",
      endDate: "2026-11-01",
      lockedThrough: "2026-05-31",
      tax: { consumptionTax: "general", accountingMethod: "tax_exclusive" },
    })
  );
}

function officerInput(overrides: Partial<Record<string, unknown>> = {}): EmployeeCreateInput {
  return {
    name: "テスト 太郎",
    kind: "officer",
    birthDate: "1990-04-15",
    basePay: "300,000",
    commuteAllowance: "",
    socialInsured: true,
    insuredFrom: "2026-04-01",
    healthSmr: "300000",
    pensionSmr: "300000",
    employmentInsured: false,
    taxColumn: "kou",
    dependents: "0",
    residentTax: "0",
    ...overrides,
  };
}

function employeeInput(overrides: Partial<Record<string, unknown>> = {}): EmployeeCreateInput {
  return {
    name: "テスト 花子",
    kind: "employee",
    birthDate: "1995-06-20",
    basePay: 250_000n,
    commuteAllowance: 10_000n,
    socialInsured: true,
    insuredFrom: "2026-04-01",
    healthSmr: 260_000n,
    pensionSmr: 260_000n,
    employmentInsured: true,
    taxColumn: "kou",
    dependents: 0,
    residentTax: 10_000n,
    ...overrides,
  };
}

function zodPaths(error: unknown): string[] {
  expect(error).toBeInstanceOf(ZodError);
  return (error as ZodError).issues.map((issue) => issue.path.join("."));
}

function ledgerCodes(error: unknown) {
  expect(error).toBeInstanceOf(LedgerValidationError);
  return (error as LedgerValidationError).errors.map(({ code, field }) => ({ code, field }));
}

async function deactivateAllEmployees(prisma: PrismaClient): Promise<void> {
  for (const employee of await listEmployees(prisma)) {
    if (employee.isActive)
      await setEmployeeActive(prisma, { id: employee.id, isActive: false }, { actor });
  }
}

// ---------------------------------------------------------------------------------------------
// 従業員
// ---------------------------------------------------------------------------------------------

describe.skipIf(!hasTestDatabase)("employees (従業員)", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = testPrisma();
    await payrollYear(prisma);
  });

  it("adds, changes and deactivates with the audit log and the officer warnings", async () => {
    const created = await createEmployee(
      prisma,
      officerInput({ name: "テスト 一郎", basePay: "0" }),
      { actor, today: "2026-04-10" },
    );
    expect(created.employee).toMatchObject({
      name: "テスト 一郎",
      kind: "officer",
      basePay: 0n,
      commuteAllowance: 0n,
      healthSmr: 300_000n,
      insuredFrom: "2026-04-01",
      dependents: 0,
      isActive: true,
    });
    expect(created.warnings.map((warning) => warning.code)).toEqual(["OFFICER_ZERO_PAY_INSURED"]);
    const id = created.employee.id;
    expect(
      await prisma.employeeStandardRemuneration.findMany({
        where: { employeeId: id },
        select: { effectiveMonth: true, health: true, pension: true },
      }),
    ).toEqual([{ effectiveMonth: "2026-04", health: 300_000n, pension: 300_000n }]);

    // 期首 (2026-04-01) から 3 か月以内の改定: no 定期同額 warning.
    const early = await updateEmployee(
      prisma,
      { id, ...officerInput({ name: "テスト 一郎", basePay: "200,000" }) },
      { actor, today: "2026-06-30" },
    );
    expect(early.employee.basePay).toBe(200_000n);
    expect(early.warnings).toEqual([]);

    // Legacy employee edits have no resolution date to judge.
    const late = await updateEmployee(
      prisma,
      { id, ...officerInput({ name: "テスト 一郎", basePay: "250000" }) },
      { actor, today: "2026-07-01" },
    );
    expect(late.employee.basePay).toBe(250_000n);
    expect(late.warnings).toEqual([]);

    // 報酬を払う役員に社会保険なし: warned; the insurance fields are not kept.
    const uninsured = await updateEmployee(
      prisma,
      { id, ...officerInput({ name: "テスト 一郎", basePay: "250000", socialInsured: false }) },
      { actor, today: "2026-07-01" },
    );
    expect(uninsured.employee).toMatchObject({
      socialInsured: false,
      insuredFrom: null,
      healthSmr: null,
      pensionSmr: null,
    });
    expect(uninsured.warnings.map((warning) => warning.code)).toEqual(["OFFICER_PAID_NOT_INSURED"]);

    // The same values again: nothing is written.
    const before = await prisma.auditLog.count({ where: { entityId: id } });
    await updateEmployee(
      prisma,
      { id, ...officerInput({ name: "テスト 一郎", basePay: "250000", socialInsured: false }) },
      { actor, today: "2026-07-01" },
    );
    expect(await prisma.auditLog.count({ where: { entityId: id } })).toBe(before);

    const inactive = await setEmployeeActive(prisma, { id, isActive: false }, { actor });
    expect(inactive.isActive).toBe(false);
    expect((await listEmployees(prisma)).find((row) => row.id === id)?.isActive).toBe(false);

    const audit = await prisma.auditLog.findMany({
      where: { entityId: id },
      orderBy: [{ at: "asc" }, { id: "asc" }],
    });
    expect(audit.map((row) => row.action)).toEqual([
      "employee.create",
      "employee.update",
      "employee.update",
      "employee.update",
      "employee.deactivate",
    ]);
    expect(audit[0]?.after).toMatchObject({
      name: "テスト 一郎",
      basePay: "0",
      birthDate: "1990-04-15",
    });
    expect(audit[1]?.before).toMatchObject({ basePay: "0" });
    expect(audit[1]?.after).toMatchObject({ basePay: "200000" });
  });

  it("rejects 雇用保険 for an officer and missing insurance fields", async () => {
    expect(
      zodPaths(
        await rejectionOf(
          createEmployee(prisma, officerInput({ employmentInsured: true }), { actor }),
        ),
      ),
    ).toEqual(["employmentInsured"]);
    expect(
      zodPaths(
        await rejectionOf(
          createEmployee(
            prisma,
            employeeInput({ insuredFrom: "", healthSmr: "", pensionSmr: "0" }),
            { actor },
          ),
        ),
      ),
    ).toEqual(["insuredFrom", "healthSmr", "pensionSmr"]);
    expect(
      zodPaths(
        await rejectionOf(createEmployee(prisma, employeeInput({ basePay: "-1" }), { actor })),
      ),
    ).toEqual(["basePay"]);
  });

  it("rejects a 標準報酬月額 that is not a grade amount of this month's table", async () => {
    const error = await rejectionOf(
      createEmployee(prisma, employeeInput({ healthSmr: "255,000" }), {
        actor,
        today: "2026-10-01",
      }),
    );
    expect(error).toBeInstanceOf(SettingsError);
    expect((error as SettingsError).field).toBe("healthSmr");
    expect((error as SettingsError).message).toMatch(/255,000 円は等級表にありません/);
    const pension = await rejectionOf(
      createEmployee(prisma, employeeInput({ pensionSmr: "58000" }), {
        actor,
        today: "2026-10-01",
      }),
    );
    expect((pension as SettingsError).field).toBe("pensionSmr");
  });

  it("counts 3 months from the start of the fiscal year (民法 143 条)", () => {
    expect(regularPayRevisionDeadline("2026-04-01")).toBe("2026-06-30");
    expect(regularPayRevisionDeadline("2026-11-02")).toBe("2027-02-01");
    expect(regularPayRevisionDeadline("2026-11-30")).toBe("2027-02-28");
  });
});

// ---------------------------------------------------------------------------------------------
// 支給
// ---------------------------------------------------------------------------------------------

type LineRow = [side: string, account: string, amount: bigint, taxAmount: bigint];

describe.skipIf(!hasTestDatabase)("pay runs (支給の計算と確定)", () => {
  let prisma: PrismaClient;
  let refs: SeededRefs;
  let ownerWallet: string;
  let officerId: string;
  let employeeId: string;
  let preview1: Extract<PayrollPreview, { kind: "complete" }>;
  let run1: PayrollRunDetail;
  let preview2: typeof preview1;
  let run2: PayrollRunDetail;

  /** The draft of `payMonth` as the screen would send it. */
  async function draftInput(
    payMonth: string,
    overrides: Partial<PayrollRunValues> = {},
  ): Promise<PayrollRunValues> {
    const draft = await loadPayrollDraft(prisma, payMonth);
    return { ...draft.input, ...overrides };
  }

  /** Lines of a posted entry as `[side, 2300〔源泉所得税〕, amount, tax]`. */
  async function postedLines(entryId: string): Promise<LineRow[]> {
    const lines = await prisma.journalLine.findMany({
      where: { journalEntryId: entryId },
      orderBy: { lineNo: "asc" },
      include: { account: true, subAccount: true },
    });
    return lines.map((line) => [
      line.side,
      line.subAccount ? `${line.account.code}〔${line.subAccount.name}〕` : line.account.code,
      line.amount,
      line.taxAmount,
    ]);
  }

  /** Balance (credit − debit) of a sub-account over every entry. */
  async function subBalance(accountCode: string, name: string): Promise<bigint> {
    const sub = await prisma.subAccount.findFirst({
      where: { name, account: { code: accountCode } },
    });
    if (!sub) return 0n;
    const lines = await prisma.journalLine.findMany({ where: { subAccountId: sub.id } });
    return lines.reduce(
      (sum, line) => sum + (line.side === "credit" ? line.amount : -line.amount),
      0n,
    );
  }

  /** §5.5: each 預り金 / 未払費用 balance equals the open scheduled amounts of its category. */
  async function expectBalancesMatchSchedule(): Promise<void> {
    const open = (await listPayrollSchedule(prisma)).filter((row) => row.completedAt === null);
    const sum = (rows: typeof open, pick: (row: (typeof open)[number]) => bigint) =>
      rows.reduce((total, row) => total + pick(row), 0n);
    const of = (category: string) => open.filter((row) => row.category === category);
    expect(await subBalance("2300", "源泉所得税")).toBe(
      sum(of("withholding"), (row) => row.withheld),
    );
    expect(await subBalance("2300", "住民税")).toBe(sum(of("resident_tax"), (row) => row.withheld));
    expect(await subBalance("2300", "社会保険料")).toBe(
      sum(of("social_insurance"), (row) => row.withheld),
    );
    expect(await subBalance("2110", "社会保険料")).toBe(
      sum(of("social_insurance"), (row) => row.employer),
    );
  }

  beforeAll(async () => {
    prisma = testPrisma();
    refs = await seededRefs(prisma);
    await payrollYear(prisma);
    ownerWallet = (await prisma.wallet.findFirstOrThrow({ where: { name: "役員立替" } })).id;
    // A run takes every active employee: only the two of this file.
    await deactivateAllEmployees(prisma);
    officerId = (await createEmployee(prisma, officerInput(), { actor })).employee.id;
    employeeId = (await createEmployee(prisma, employeeInput(), { actor })).employee.id;

    // 2026 年 9 月支給 (翌月控除: 8 月分の社会保険料), 未払金〔給与〕.
    const input1 = await draftInput("2026-09");
    const shown1 = await previewPayrollRun(prisma, input1);
    assert(shown1.kind === "complete");
    preview1 = shown1;
    run1 = await confirmPayrollRun(
      prisma,
      { ...input1, tableIds: preview1.tableIds, expected: preview1.expected },
      { actor },
    );

    // 2026 年 10 月支給: 役員立替 から、源泉の納期の特例、花子さんに調整.
    const input2 = await draftInput("2026-10", {
      paymentDate: "2026-10-23",
      payFromWalletId: ownerWallet,
      withholdingSpecialDue: true,
    });
    input2.items = input2.items.map((item) =>
      item.employeeId === employeeId
        ? {
            ...item,
            incomeTaxAdjustment: -200n,
            socialInsuranceAdjustment: 100n,
            adjustmentNote: "9 月分の誤りの訂正",
          }
        : item,
    );
    const shown2 = await previewPayrollRun(prisma, input2);
    assert(shown2.kind === "complete");
    preview2 = shown2;
    run2 = await confirmPayrollRun(
      prisma,
      { ...input2, tableIds: preview2.tableIds, expected: preview2.expected },
      { actor },
    );
  });

  afterAll(async () => {
    const year = await payrollYear(prisma);
    const entries = await prisma.journalEntry.findMany({
      where: { fiscalYearId: year.id, status: "posted", reversalOfId: null },
      orderBy: { no: "asc" },
    });
    for (const entry of entries) {
      await voidJournalEntry(prisma, entry.id, { actor, reason: "給与のテストの後片付け" });
    }
    // The deadlines of these test runs are in the past: close them so that other tests (the home's
    // 「やること」) do not see them as overdue.
    await prisma.calendarItem.updateMany({
      where: { ruleKey: { startsWith: "payroll." }, completedAt: null },
      data: { completedAt: new Date(), completedBy: actor },
    });
  });

  it("starts from the employees' monthly amounts and the previous run's settings", async () => {
    const draft = await loadPayrollDraft(prisma, "2026-11");
    expect(draft.confirmedRunId).toBeNull();
    expect(draft.premiumMonth).toBe("2026-10");
    expect(draft.premiumTimingLocked).toBe(true);
    expect(draft.input).toMatchObject({
      paymentDate: "2026-11-23",
      premiumTiming: "next_month",
      payFromWalletId: ownerWallet,
      withholdingSpecialDue: true,
      residentTaxSpecialDue: false,
    });
    expect(draft.input.items).toEqual([
      expect.objectContaining({ employeeId: officerId, taxablePay: 300_000n, residentTax: 0n }),
      expect.objectContaining({ employeeId, taxablePay: 250_000n, commuteAllowance: 10_000n }),
    ]);
    expect(draft.employees.map((row) => row.coverage)).toEqual([
      { health: true, care: false, pension: true, employment: false },
      { health: true, care: false, pension: true, employment: true },
    ]);
    expect((await loadPayrollDraft(prisma, "2026-09")).confirmedRunId).toBe(run1.id);
  });

  it("confirms what the preview showed", async () => {
    expect(run1.items).toEqual(preview1.items);
    expect(run1.totals).toEqual(preview1.totals);
    expect(run1.tableIds).toEqual(preview1.tableIds);
    const byRuleKey = <T extends { ruleKey: string }>(rows: readonly T[]) =>
      [...rows].sort((a, b) => (a.ruleKey < b.ruleKey ? -1 : 1));
    expect(byRuleKey(run1.schedule).map((row) => [row.ruleKey, row.dueDate, row.amount])).toEqual(
      byRuleKey(preview1.schedule).map((row) => [row.ruleKey, row.dueDate, row.scheduledTotal]),
    );
    const previewRows = (lines: (typeof preview1)["entries"]["pay"]["lines"]): LineRow[] =>
      lines.map((line) => [
        line.side,
        line.subAccountName && !line.walletName
          ? `${line.accountCode}〔${line.subAccountName}〕`
          : line.walletName
            ? `${line.accountCode}〔${line.walletName}〕`
            : line.accountCode,
        line.amount,
        line.taxAmount,
      ]);
    for (const [run, preview] of [
      [run1, preview1],
      [run2, preview2],
    ] as const) {
      expect(await postedLines(run.payEntry?.id ?? "")).toEqual(
        previewRows(preview.entries.pay.lines),
      );
      expect(await postedLines(run.employerEntry?.id ?? "")).toEqual(
        previewRows(preview.entries.employer?.lines ?? []),
      );
    }
  });

  it("serializes a mixed withholding transfer and a payroll remittance against the same statement", async () => {
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "t", keys: { t: Buffer.alloc(32, 17).toString("base64url") } }),
    );
    try {
      const tax = (await listPayrollSchedule(prisma)).find(
        (row) => row.category === "withholding" && row.amount > 8979n && !row.completedAt,
      )!;
      const { line, choice, firstId, documentId } = await prisma.$transaction(
        (tx) => withdrawalFixture(tx, actor, "2026-10-15", "payable", tax.amount),
        { timeout: 15000 },
      );
      expect(choice.parts?.map((part) => part.ref)).toEqual([
        "payable:" + firstId,
        "payable:" + documentId,
      ]);
      const results = await Promise.allSettled([
        applyOutgoingMatch(prisma, line.id, choice, { actor }),
        payPayrollTaxFromStatement(
          prisma,
          { statementId: line.id, calendarItemId: tax.id },
          { actor },
        ),
      ]);
      expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((row) => row.status === "rejected")!;
      const error: unknown = rejected.reason;
      expect(error).toBeInstanceOf(SettingsError);
      expect((error as SettingsError).message).toMatch(/明細|支払/);
      if (results[0]?.status === "fulfilled") {
        await reopenWalletTransaction(prisma, line.id, { reason: "試験の取消" }, { actor });
      } else {
        await cancelPayrollPayment(prisma, tax.id, { actor });
      }
      for (const id of [firstId, documentId])
        await cancelPayable(prisma, id, { reason: "試験の取消" }, { actor });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("matches payroll payouts and tax remittances without adding another expense", async () => {
    const rollback = new Error("roll back payroll statement matching");
    const result = prisma.$transaction(async (tx) => {
      const employee = run1.items[0];
      if (!employee) throw new Error("the payroll run has an employee");
      const salaryLine = await tx.walletTransaction.create({
        data: {
          id: newId(),
          walletId: ownerWallet,
          txnDate: toDbDate("2026-09-25"),
          amount: -employee.result.netPay,
          descriptionRaw: "給与振込",
          counterpartyRaw: null,
          externalId: `payroll-match-${newId()}`,
        },
      });
      const salaryMatches = await loadOutgoingMatches(tx, "2026-12-01", { payrollDetail: true });
      expect(salaryMatches.get(salaryLine.id)).toContainEqual(
        expect.objectContaining({
          kind: "payroll",
          id: run1.id,
          sourceKind: "monthly",
          employeeIds: [employee.employeeId],
          amount: employee.result.netPay,
        }),
      );
      const action = await loadActionCenter(tx, "2026-12-01", { payrollDetail: true });
      expect(action.items.find((item) => item.statementId === salaryLine.id)).toMatchObject({
        label: "給与の振込に充てる",
        href: `/payables/match?statement=${salaryLine.id}`,
      });
      const withoutEmployee = await rejectionOf(
        applyOutgoingMatch(
          tx,
          salaryLine.id,
          { kind: "payroll", id: run1.id, sourceKind: "monthly" },
          { actor, payrollDetail: true },
        ),
      );
      expect(withoutEmployee).toBeInstanceOf(SettingsError);
      await applyOutgoingMatch(
        tx,
        salaryLine.id,
        {
          kind: "payroll",
          id: run1.id,
          sourceKind: "monthly",
          employeeIds: [employee.employeeId],
        },
        { actor, payrollDetail: true },
      );
      const paidSalaryLine = await tx.walletTransaction.findUniqueOrThrow({
        where: { id: salaryLine.id },
        include: { journalEntry: true },
      });
      expect(paidSalaryLine.status).toBe("registered");
      expect(paidSalaryLine.journalEntry).toMatchObject({
        sourceKind: "payroll",
        sourceId: `payout:${salaryLine.id}`,
      });
      if (!paidSalaryLine.journalEntryId) throw new Error("the salary statement has an entry");
      const payrollLines = await tx.journalLine.findMany({
        where: { journalEntryId: paidSalaryLine.journalEntryId },
        orderBy: { lineNo: "asc" },
        include: { account: true, subAccount: true },
      });
      expect(
        payrollLines.map((line) => [
          line.side,
          line.subAccount ? `${line.account.code}〔${line.subAccount.name}〕` : line.account.code,
          line.amount,
          line.taxAmount,
        ]),
      ).toEqual([
        ["debit", "2100〔給与〕", employee.result.netPay, 0n],
        ["credit", "2400〔役員立替〕", employee.result.netPay, 0n],
      ]);
      const duplicatePayrollCosts = await tx.journalLine.count({
        where: {
          journalEntry: { id: paidSalaryLine.journalEntryId, status: "posted" },
          account: { code: { in: ["5200", "5210"] } },
        },
      });
      expect(duplicatePayrollCosts).toBe(0);

      const withholding = (await listPayrollSchedule(tx)).find(
        (row) => row.category === "withholding" && row.amount > 0n && !row.completedAt,
      );
      if (!withholding) throw new Error("an unpaid withholding deadline exists");
      const taxLine = await tx.walletTransaction.create({
        data: {
          id: newId(),
          walletId: ownerWallet,
          txnDate: toDbDate(withholding.dueDate),
          amount: -withholding.amount,
          descriptionRaw: "源泉所得税の納付",
          counterpartyRaw: "税務署",
          externalId: `payroll-tax-match-${newId()}`,
        },
      });
      const taxMatches = await loadOutgoingMatches(tx, withholding.dueDate, {
        payrollDetail: true,
      });
      expect(taxMatches.get(taxLine.id)).toContainEqual(
        expect.objectContaining({ kind: "payroll_tax", id: withholding.id }),
      );
      await applyOutgoingMatch(
        tx,
        taxLine.id,
        { kind: "payroll_tax", id: withholding.id },
        { actor, payrollDetail: true },
      );
      const paidWithholding = (await listPayrollSchedule(tx)).find(
        (row) => row.id === withholding.id,
      );
      expect(paidWithholding?.completedAt).toBeInstanceOf(Date);
      expect(paidWithholding?.paymentEntry).not.toBeNull();
      expect(
        await tx.walletTransaction.findUniqueOrThrow({ where: { id: taxLine.id } }),
      ).toMatchObject({ status: "registered" });
      await cancelPayrollPayment(tx, withholding.id, { actor });
      expect(
        await tx.walletTransaction.findUniqueOrThrow({ where: { id: taxLine.id } }),
      ).toMatchObject({
        status: "pending",
        journalEntryId: null,
      });
      expect(
        (await listPayrollSchedule(tx)).find((row) => row.id === withholding.id),
      ).toMatchObject({ completedAt: null, paymentEntry: null });

      throw rollback;
    });
    await expect(result).rejects.toBe(rollback);
  });

  it("§8.4: the officer and the employee, 2 balanced entries with the expected amounts", async () => {
    const [officer, employee] = run1.items;
    expect(officer?.result).toMatchObject({
      grossPay: 300_000n,
      socialInsuranceEmployeeTotal: 42_675n,
      withholdingBase: 257_325n,
      incomeTax: 6_430n,
      netPay: 250_895n,
    });
    expect(employee?.result).toMatchObject({
      grossPay: 260_000n,
      socialInsuranceEmployeeTotal: 36_985n,
      withholdingBase: 211_715n,
      incomeTax: 4_770n,
      residentTax: 10_000n,
      netPay: 206_945n,
    });
    expect(employee?.result.employmentInsurance?.employee).toBe(1_300n);

    const pay = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: run1.payEntry?.id ?? "" },
    });
    expect(pay).toMatchObject({
      description: "給与 2026 年 9 月支給",
      sourceKind: "payroll",
      sourceId: run1.id,
      kind: "normal",
    });
    expect(pay.entryDate.toISOString().slice(0, 10)).toBe("2026-09-25");
    // 税抜経理: 通勤手当 10,000 円 = 旅費交通費 9,091 円 + 仮払消費税 909 円.
    expect(await postedLines(pay.id)).toEqual([
      ["debit", "5200", 300_000n, 0n],
      ["debit", "5210", 250_000n, 0n],
      ["debit", "5360", 9_091n, 909n],
      ["debit", "1400", 909n, 0n],
      ["credit", "2300〔源泉所得税〕", 11_200n, 0n],
      ["credit", "2300〔住民税〕", 10_000n, 0n],
      ["credit", "2300〔社会保険料〕", 79_660n, 0n],
      ["credit", "2300〔雇用保険料〕", 1_300n, 0n],
      ["credit", "2100〔給与〕", 457_840n, 0n],
    ]);
    const segments = await prisma.journalLine.findMany({
      where: { journalEntryId: pay.id, account: { kind: "expense" } },
    });
    expect(new Set(segments.map((line) => line.segmentId))).toEqual(
      new Set([refs.segment("corporate")]),
    );

    const employer = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: run1.employerEntry?.id ?? "" },
    });
    expect(employer.description).toBe("法定福利費 2026 年 8 月分");
    expect(await postedLines(employer.id)).toEqual([
      ["debit", "5220", 81_676n, 0n],
      ["credit", "2110〔社会保険料〕", 81_676n, 0n],
    ]);

    // 10 月: the adjustments (社会保険料 +100 → 対象額 211,615 円, 源泉 −200) and the wallet line.
    const adjusted = run2.items.find((item) => item.employeeId === employeeId);
    expect(adjusted?.result).toMatchObject({
      socialInsuranceEmployeeTotal: 37_085n,
      withholdingBase: 211_615n,
      incomeTax: 4_770n,
      incomeTaxTotal: 4_570n,
      netPay: 207_045n,
    });
    expect(adjusted?.adjustmentNote).toBe("9 月分の誤りの訂正");
    expect((await postedLines(run2.payEntry?.id ?? "")).slice(4)).toEqual([
      ["credit", "2300〔源泉所得税〕", 6_430n + 4_570n, 0n],
      ["credit", "2300〔住民税〕", 10_000n, 0n],
      ["credit", "2300〔社会保険料〕", 42_675n + 37_085n, 0n],
      ["credit", "2300〔雇用保険料〕", 1_300n, 0n],
      ["credit", "2400〔役員立替〕", 250_895n + 207_045n, 0n],
    ]);
    expect(run2.payFromWallet).toEqual({ id: ownerWallet, name: "役員立替" });
  });

  it("records the run, its sub-accounts and its deadlines with the audit log", async () => {
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "payroll_run.confirm", entityId: run1.id },
    });
    expect(audit.actor).toBe(actor);
    expect(audit.after).toMatchObject({
      payMonth: "2026-09",
      premiumMonth: "2026-08",
      payEntryId: run1.payEntry?.id,
      employerEntryId: run1.employerEntry?.id,
    });
    for (const [code, name] of [
      ["2300", "源泉所得税"],
      ["2300", "住民税"],
      ["2300", "社会保険料"],
      ["2300", "雇用保険料"],
      ["2100", "給与"],
      ["2110", "社会保険料"],
    ] as const) {
      const sub = await prisma.subAccount.findFirstOrThrow({
        where: { name, account: { code } },
      });
      expect(
        await prisma.auditLog.count({ where: { action: "sub_account.create", entityId: sub.id } }),
      ).toBe(1);
    }
    const schedule = await listPayrollSchedule(prisma);
    const byKey = new Map(schedule.map((row) => [row.ruleKey, row]));
    expect(byKey.get("payroll.social_insurance.2026-08")).toMatchObject({
      title: "社会保険料の納付（2026 年 8 月分）",
      dueDate: "2026-09-30",
      amount: 79_660n + 81_676n,
    });
    expect(byKey.get("payroll.withholding.2026-09")).toMatchObject({
      dueDate: "2026-10-10",
      amount: 11_200n,
    });
    expect(byKey.get("payroll.withholding.2026-H2")).toMatchObject({
      title: "源泉所得税の納付（2026 年 7〜12 月支給分・納期の特例）",
      dueDate: "2027-01-20",
      amount: 11_000n,
    });
    expect(byKey.get("payroll.resident_tax.2026-10")).toMatchObject({
      dueDate: "2026-11-10",
      amount: 10_000n,
    });
    expect(byKey.get("payroll.social_insurance.2026-09")?.dueDate).toBe("2026-10-31");
    // The payments (the 賞与支払届 of a bonus run is a filing, payroll-bonus.db.test.ts).
    const items = await prisma.calendarItem.findMany({
      where: {
        ruleKey: { startsWith: "payroll." },
        NOT: { ruleKey: { startsWith: "payroll.bonus_report." } },
      },
    });
    expect(items.every((item) => item.kind === "payment" && item.fiscalYearId === null)).toBe(true);

    // This file's runs (payroll-bonus.db.test.ts confirms a run of its own month).
    const runs = (await listPayrollRuns(prisma)).filter((row) =>
      ["2026-09", "2026-10"].includes(row.payMonth),
    );
    expect(runs.map((row) => [row.payMonth, row.totals.headcount, row.totals.netPay])).toEqual([
      ["2026-10", 2, 250_895n + 207_045n],
      ["2026-09", 2, 457_840n],
    ]);
    expect(runs[1]?.payEntry?.id).toBe(run1.payEntry?.id);
    expect(await getPayrollRun(prisma, "missing")).toBeNull();
  });

  it("keeps 預り金 and 未払費用〔社会保険料〕 equal to the open schedule", async () => {
    await expectBalancesMatchSchedule();
  });

  it("keeps confirmed results and payslips after changing the branch and business", async () => {
    const rollback = new Error("restore insurance settings");
    const input = await draftInput("2026-07", { paymentDate: "2026-07-24" });
    const shown = await previewPayrollRun(prisma, input);
    assert(shown.kind === "complete");
    await expect(
      prisma.$transaction(async (tx) => {
        const before = await getPayrollRun(tx, run2.id);
        const slip = await loadPayslip(tx, run2.id, employeeId);
        const settings = await getPayrollSettings(tx);
        const changed = {
          kenpoPrefecture: "13",
          employmentInsuranceBusiness: "construction",
        } as const;
        await savePayrollSettings(
          tx,
          {
            ...settings,
            ...changed,
            residentTaxSpecialDue: settings.residentTaxSpecialDue ?? undefined,
            withholdingSpecialDue: settings.withholdingSpecialDue ?? undefined,
          },
          { actor },
        );
        expect(await getPayrollSettings(tx)).toMatchObject(changed);
        const audit = await tx.auditLog.findFirstOrThrow({
          where: { action: "payroll_settings.update", actor },
          orderBy: { at: "desc" },
        });
        expect(audit.after).toMatchObject(changed);
        expect(await getPayrollRun(tx, run2.id)).toEqual(before);
        expect(await loadPayslip(tx, run2.id, employeeId)).toEqual(slip);
        const preview = await previewPayrollRun(tx, input);
        assert(preview.kind === "complete");
        expect(preview.tableIds).toMatchObject({
          kenpo: "kyokai-kenpo-tokyo-2026",
          employment: "employment-insurance-construction-2026",
        });
        await expect(previewPayrollRun(tx, { ...input, tableIds: shown.tableIds })).rejects.toThrow(
          /保険料率の設定が変わりました/,
        );
        await tx.payrollSettings.delete({ where: { id: 1 } });
        await expect(previewPayrollRun(tx, input)).rejects.toThrow(
          "健康保険の支部と雇用保険の業種を選んでください",
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("reads only the selected employee's 12 latest payments, including inactive and retired staff", async () => {
    const rollback = new Error("rollback");
    await expect(
      prisma.$transaction(async (tx) => {
        expect(await loadEmployeeDetail(tx, "missing", actor)).toBeNull();
        const source = await tx.payrollRun.findUniqueOrThrow({ where: { id: run1.id } });
        const items = parsePayrollRunItems(source.items);
        const personal = items.find((item) => item.employeeId === employeeId)!;
        const other = items.find((item) => item.employeeId === officerId)!;
        const months = Array.from({ length: 13 }, (_, index) => `${2090 + index}-01`);
        const addRun = (month: string, people: typeof items) =>
          tx.payrollRun.create({
            data: {
              ...source,
              leaveBalances: (source.leaveBalances as Prisma.InputJsonValue) ?? Prisma.DbNull,
              id: `test-${month}`,
              payMonth: month,
              premiumMonth: month,
              premiumTiming: "same_month",
              paymentDate: new Date(`${month}-25T00:00:00Z`),
              tableIds: source.tableIds as Prisma.InputJsonValue,
              items: serializePayrollRunItems(people) as Prisma.InputJsonValue,
            },
          });
        for (const month of months) await addRun(month, [other, personal]);
        await addRun("2103-01", [other]);
        const person = await loadEmployeeDetail(tx, employeeId, actor, "2026-12-01");
        expect(person?.employee.kind).toBe("employee");
        expect(person?.payments).toEqual(
          months
            .slice(1)
            .reverse()
            .map((month) => ({
              id: `test-${month}`,
              month,
              grossPay: personal.result.grossPay,
              netPay: personal.result.netPay,
            })),
        );
        const officer = await loadEmployeeDetail(tx, officerId, actor);
        expect(officer?.employee.kind).toBe("officer");
        expect(officer?.payments[0]).toMatchObject({
          id: "test-2103-01",
          grossPay: other.result.grossPay,
        });
        await tx.employee.update({
          where: { id: employeeId },
          data: { leftOn: new Date("2103-01-31T00:00:00Z") },
        });
        expect((await loadEmployeeDetail(tx, employeeId, actor))?.employee.leftOn).toBe(
          "2103-01-31",
        );
        await tx.employee.update({ where: { id: officerId }, data: { isActive: false } });
        expect((await loadEmployeeDetail(tx, officerId, actor))?.employee.isActive).toBe(false);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("給与を切っても確定済みの支給より前の退職日を拒む", async () => {
    const rollback = new Error("rollback");
    await expect(
      prisma.$transaction(async (tx) => {
        await setCompanyFeature(tx, "payroll", false, { actor });
        await setCompanyFeature(tx, "attendance", true, { actor });
        const person = await tx.employee.findUniqueOrThrow({ where: { id: employeeId } });
        await expect(
          saveDirectoryEmployee(
            tx,
            employeeId,
            {
              name: person.name,
              kind: person.kind,
              hiredOn: "2026-01-01",
              leftOn: "2026-01-31",
            },
            { actor: "owner@example.com", role: "owner" },
          ),
        ).rejects.toThrow("支給が確定済み");
        expect(await tx.employee.findUnique({ where: { id: employeeId } })).toEqual(person);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("recalculates every stored run identically with its stored table ids", async () => {
    const rows = await prisma.payrollRun.findMany();
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      const tables = pinnedTables(parsePayrollTableIds(row.tableIds));
      const run = {
        paymentDate: row.paymentDate.toISOString().slice(0, 10) as `${number}-${number}-${number}`,
        premiumMonth: row.premiumMonth as YearMonth,
      };
      const again = parsePayrollRunItems(row.items).map((item) => ({
        ...item,
        result: calculatePayroll(payrollInputOf(run, item, tables), insurance),
      }));
      expect(serializePayrollRunItems(again)).toEqual(row.items);
    }
  });

  it("gives the payslip of a person of a run", async () => {
    const payslip = await loadPayslip(prisma, run2.id, employeeId);
    expect(payslip).toMatchObject({
      companyName: "架空商会株式会社",
      payMonth: "2026-10",
      paymentDate: "2026-10-23",
      employee: { id: employeeId, name: "テスト 花子", kind: "employee" },
      pay: { taxablePay: 250_000n, commuteAllowance: 10_000n, grossPay: 260_000n },
      deductions: {
        health: 13_195n,
        pension: 23_790n,
        employmentInsurance: 1_300n,
        incomeTax: 4_770n,
        residentTax: 10_000n,
        adjustments: { incomeTax: -200n, socialInsurance: 100n },
        total: 52_955n,
      },
      netPay: 207_045n,
      reference: { healthSmr: 260_000n, pensionSmr: 260_000n, premiumMonth: "2026-09" },
    });
    expect(await loadPayslip(prisma, run2.id, "missing")).toBeNull();
  });

  it("publishes a payslip only to its consenting owner at the requested time", async () => {
    const rollback = new Error("ROLLBACK_PAYROLL_DELIVERY_CASE");
    const result = prisma.$transaction(async (tx) => {
      const now = new Date("2026-08-25T00:00:00Z");
      const future = new Date("2026-08-26T00:00:00Z");
      const recipient = {
        id: "payroll-test-recipient",
        email: "payroll-test-recipient@example.com",
        role: "employee" as const,
        employeeId,
      };
      await tx.user.create({ data: recipient });
      await setPayrollDeliveryConsent(tx, employeeId, true, { actor });
      const source = { kind: "monthly", sourceId: run1.id };
      await publishPayrollDelivery(tx, { ...source, at: "2026-08-26T09:00" }, { actor }, now);
      const rows = await tx.payrollDelivery.findMany({ where: { sourceId: run1.id } });
      const own = rows.find((row) => row.employeeId === employeeId)!;
      const paper = rows.find((row) => row.employeeId === officerId)!;
      expect(own.electronic).toBe(true);
      expect(paper.electronic).toBe(false);
      await expect(
        recordPayrollHandoff(tx, { id: paper.id, handedOn: "2098-08-25" }, { actor }),
      ).rejects.toThrow("渡した日は今日以前にしてください");
      const handedOn = "2026-08-26";
      await recordPayrollHandoff(tx, { id: paper.id, handedOn }, { actor });
      expect(
        (await tx.payrollDelivery.findUniqueOrThrow({ where: { id: paper.id } })).handedAt,
      ).toEqual(new Date(handedOn + "T00:00:00.000+09:00"));
      expect(
        await tx.auditLog.count({
          where: { entityId: paper.id, action: "payroll_delivery.handoff" },
        }),
      ).toBe(1);
      await undoPayrollHandoff(tx, paper.id, { actor });
      await undoPayrollHandoff(tx, paper.id, { actor });
      expect(
        (await tx.payrollDelivery.findUniqueOrThrow({ where: { id: paper.id } })).handedAt,
      ).toBeNull();
      expect(
        await tx.auditLog.count({
          where: { entityId: paper.id, action: "payroll_delivery.handoff_undo" },
        }),
      ).toBe(1);
      await tx.user.update({ where: { id: recipient.id }, data: { isActive: false } });
      expect(
        (await getPayrollDeliveryPlan(tx, "monthly", source.sourceId, now))?.recipients.find(
          (row) => row.employeeId === employeeId,
        ),
      ).toMatchObject({ electronic: false });
      await recordPayrollHandoff(tx, { id: own.id, handedOn }, { actor });
      expect(
        (await tx.payrollDelivery.findUniqueOrThrow({ where: { id: own.id } })).handedAt,
      ).toEqual(new Date(handedOn + "T00:00:00.000+09:00"));
      await tx.user.update({ where: { id: recipient.id }, data: { isActive: true } });
      await undoPayrollHandoff(tx, own.id, { actor });
      expect(
        (await tx.payrollDelivery.findUniqueOrThrow({ where: { id: own.id } })).handedAt,
      ).toBeNull();
      expect(
        await tx.auditLog.count({
          where: { entityId: own.id, action: "payroll_delivery.handoff_undo" },
        }),
      ).toBe(1);
      expect(await listOwnPayrollDeliveries(tx, employeeId, now)).toMatchObject({ rows: [] });
      expect(await loadOwnPayrollDelivery(tx, employeeId, own.id, now)).toEqual({
        state: "scheduled",
      });
      expect(await loadOwnPayrollDelivery(tx, officerId, own.id, future)).toBeNull();
      expect(await loadOwnPayrollDelivery(tx, employeeId, own.id, future)).toMatchObject({
        state: "ready",
      });
      await queueDuePayrollDeliveries(tx, now);
      expect(await tx.notification.count({ where: { resourceId: own.id } })).toBe(0);
      await queueDuePayrollDeliveries(tx, future);
      await queueDuePayrollDeliveries(tx, future);
      expect(await tx.notification.count({ where: { resourceId: own.id } })).toBe(1);
      expect(await activePayrollNoticeIds(tx, recipient.id, [own.id, paper.id], future)).toEqual([
        own.id,
      ]);
      await markPayrollDeliverySeen(tx, employeeId, own.id, { actor });
      await markPayrollDeliverySeen(tx, employeeId, own.id, { actor });
      expect(
        await tx.auditLog.count({
          where: { entityId: own.id, action: "payroll_delivery.seen" },
        }),
      ).toBe(1);
      await setPayrollDeliveryConsent(tx, employeeId, false, { actor });
      expect(await loadOwnPayrollDelivery(tx, employeeId, own.id, future)).toBeNull();
      expect(await activePayrollNoticeIds(tx, recipient.id, [own.id], future)).toEqual([]);
      await revokePayrollDelivery(tx, source, { actor });
      expect(await loadOwnPayrollDelivery(tx, employeeId, own.id, future)).toBeNull();
      throw rollback;
    });
    await expect(result).rejects.toBe(rollback);
  });

  async function importAttendance(
    db: Parameters<typeof previewAttendance>[0],
    month: string,
    bytes: Uint8Array,
    input: object,
  ) {
    const { version } = await previewAttendance(db, month, bytes, input);
    return saveAttendance(db, month, bytes, { ...input, confirmed: version }, { actor });
  }

  it("imports three monthly layouts, remembers the mapping and rolls back failures", async () => {
    const rollback = new Error("ROLLBACK_ATTENDANCE");
    const encode = (text: string) => new TextEncoder().encode(text);
    const cases: [TimeFormat, Uint8Array][] = [
      [
        "decimal",
        encode(
          "月の集計\n姓,名,出勤日数,法定内残業,残業時間,深夜残業時間,法定休日労働時間,総勤務時間\nテスト,花子,19.5,0:30,1:00,0:30,1:00,160:30\n合計,,19.5,0:30,1:00,0:30,1:00,160:30",
        ),
      ],
      [
        "decimal",
        encode(
          "実働時間,法定外残業,実働日数,従業員コード,深夜労働時間,法定内残業,法定休日勤務時間\n160.5,1.5,19.5,A7,0.5,0.5,1",
        ),
      ],
      [
        "clock",
        Buffer.from(
          "jtCI9ZTUjYYsjsCTrZP6kJQslkCS6JPgjmOLxo6eitQslkCS6IpPjmOLxo6eitQskFuW6YvOlrGOnorULJZAkuiLeJP6i86WsY6eitQsjsCTrY6eitQKQTcsMTkuNSwwLjMwLDEuMzAsMC4zMCwxLjAwLDE2MC4zMA==",
          "base64",
        ),
      ],
    ];
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.payrollSettings.update({
          where: { id: 1 },
          data: { averageWorkMinutes: null, attendanceMapping: Prisma.DbNull },
        });
        const options = {
          choices: { "0": employeeId },
          scheduledDays: 20,
          averageWorkMinutes: 9600,
        };
        for (const [i, [format, bytes]] of cases.entries()) {
          const month = `2027-0${i + 1}`;
          const preview = await previewAttendance(tx, month, bytes, options);
          const mapping = preview.mapping;
          if (i === 0) {
            expect(preview.open.ambiguous).toEqual(["残業時間", "深夜残業時間"]);
            mapping.fields.overtimeMinutes = ["残業時間", "深夜残業時間"];
            mapping.fields.nightMinutes = ["深夜残業時間"];
          } else {
            const fresh = await previewAttendance(tx, month, bytes, {
              ...options,
              mapping: suggestMapping(preview.columns.map((c) => c.name)),
            });
            Object.assign(mapping, fresh.mapping);
          }
          mapping.timeFormat = format;
          await importAttendance(tx, month, bytes, { ...options, mapping });
          const saved = attendanceInput(
            await tx.attendanceSummary.findUniqueOrThrow({
              where: { payMonth_employeeId: { payMonth: month, employeeId } },
            }),
          );
          expect(saved).toMatchObject({
            attendedDays: 19.5,
            workedMinutes: 9630,
            withinMinutes: 30,
            overtimeMinutes: 90,
            nightMinutes: 30,
          });
          expect(calculateAttendance("2026-12", saved, 320000n, 0n).premium).toBe(7700n);
          expect(
            attendanceAdjustments("2026-12", 320000n, saved, [], {
              mode: "none",
              days: 1,
              total: 1,
            }).detail,
          ).toContain("法定内残業 0 時間 30 分（100%） 1,000 円");
          const next = await previewAttendance(tx, `2027-0${i + 2}`, bytes, { choices: {} });
          expect(next.step).toBe("review");
          expect(next.rows[0]?.employeeId).toBe(employeeId);
          expect(next.needs).toEqual({ scheduledDays: true, averageWorkMinutes: false });
        }
        const changed = encode(
          "社員番号,実働日数,法定内残業時間,法定外残業時間,深夜勤務時間,法定休日勤務時間,総勤務時間\nA7,19.5,0.30,1.30,0.30,1.00,160.30",
        );
        const preview = await previewAttendance(tx, "2027-04", changed, options);
        expect(preview.step).toBe("mapping");
        expect(preview.open.missing).toEqual(["workedMinutes"]);
        const before = await tx.payrollSettings.findUniqueOrThrow({ where: { id: 1 } });
        expect(before.averageWorkMinutes).toBe(9600);
        const template = encode(ATTENDANCE_COLUMNS.join(",") + "\nA7,20,20,0,0,1,0,0,0,160");
        await importAttendance(tx, "2027-04", template, { choices: {} });
        expect(await tx.payrollSettings.findUniqueOrThrow({ where: { id: 1 } })).toEqual(before);
        const bad = encode(
          ATTENDANCE_COLUMNS.join(",") +
            "\n架空別名,20,20,0,0,1,0,0,0,160\n架空社員,20,,0,0,0,0,0,0,160",
        );
        await expect(saveAttendance(tx, "2027-05", bad, options, { actor })).rejects.toThrow();
        expect(await tx.attendanceSummary.count({ where: { payMonth: "2027-05" } })).toBe(0);
        expect(await tx.attendanceAlias.findUnique({ where: { name: "架空別名" } })).toBeNull();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("maps a CSV employee alias, remembers it, and freezes attendance after confirmation", async () => {
    const header =
      "従業員,所定労働日数,出勤日数,欠勤日数,遅刻早退（時間）,時間外（時間）,法定休日（時間）,深夜（時間）,60時間超（時間）,月平均所定労働（時間）";
    const csv = new TextEncoder().encode(header + "\r\n勤怠テスト,20,20,0,0,6:30,0,0,0,160\r\n");
    const month = "2026-12";
    expect(
      (await previewAttendance(prisma, month, csv, { choices: {} })).rows[0]?.errors,
    ).toContain("台帳の従業員を選んでください");
    await importAttendance(prisma, month, csv, { choices: { "0": employeeId } });
    expect((await previewAttendance(prisma, month, csv, { choices: {} })).rows[0]).toMatchObject({
      employeeId,
      attendance: { overtimeMinutes: 390 },
      errors: [],
    });
    await expect(
      saveAttendance(prisma, run1.payMonth, csv, { choices: {} }, { actor }),
    ).rejects.toThrow("確定した支給");
  });

  it("支給の締め日時点の有休残日数を確定し、取得の取消後も明細に残す", async () => {
    const rollback = new Error("rollback leave balance");
    await expect(
      prisma.$transaction(async (tx) => {
        const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
        await tx.company.updateMany({ data: { paidLeaveEnabled: true, attendanceEnabled: false } });
        await registerLeaveGrants(tx, owner, [
          { employeeId, baseOn: "2026-04-01", source: "manual", days: 4 },
        ]);
        await registerLeaveUse(tx, owner, employeeId, "2026-04-15", "half_paid_leave");
        await registerLeaveUse(tx, owner, employeeId, "2026-07-01", "paid_leave");
        const { input } = await loadPayrollDraft(tx, "2026-06");
        const run = await confirmPayrollRun(tx, input, { actor });
        expect(await loadPayslip(tx, run.id, employeeId)).toMatchObject({ leaveRemaining: 3.5 });
        await cancelLeaveUse(tx, owner, employeeId, "2026-04-15", "訂正");
        expect(await loadPayslip(tx, run.id, employeeId)).toMatchObject({ leaveRemaining: 3.5 });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("switches to June's notice and reconciles the municipality with the posted resident-tax credit", async () => {
    const rollback = new Error("ROLLBACK_RESIDENT_TAX_CASE");
    const result = prisma.$transaction(async (tx) => {
      await saveResidentTaxNotice(
        tx,
        {
          year: 2026,
          employeeId,
          municipality: "架空市",
          annual: "60500",
        },
        { actor },
      );
      const taxOf = async (month: string) =>
        (await loadPayrollDraft(tx, month)).input.items.find(
          (item) => item.employeeId === employeeId,
        )?.residentTax;
      expect(await taxOf("2026-05")).toBe(10000n);
      expect(await taxOf("2026-06")).toBe(5500n);
      expect(await taxOf("2026-07")).toBe(5000n);
      const { input } = await loadPayrollDraft(tx, "2026-06");
      const run = await confirmPayrollRun(tx, input, { actor });
      const entry = await tx.journalEntry.findUniqueOrThrow({
        where: { id: run.payEntry?.id },
        include: { lines: { include: { subAccount: true } } },
      });
      const amount = entry.lines.find((line) => line.subAccount?.name === "住民税")?.amount;
      const year = await loadResidentTaxYear(tx, 2026);
      const payment = year.payments.find((group) =>
        group.months.some(({ month }) => month === "2026-06"),
      );
      expect(payment?.breakdown).toEqual([{ municipality: "架空市", amount, designation: null }]);
      expect(amount).toBe(5500n);
      throw rollback;
    });
    await expect(result).rejects.toBe(rollback);
  });

  it("posts payments, completes the deadlines and keeps the balances in line", async () => {
    const schedule = await listPayrollSchedule(prisma);
    const find = (ruleKey: string) => {
      const row = schedule.find((item) => item.ruleKey === ruleKey);
      if (!row) throw new Error(`no ${ruleKey}`);
      return row;
    };

    // 社会保険料 2026 年 8 月分: the notice is 1 円 more; the difference goes to 法定福利費.
    const social = find("payroll.social_insurance.2026-08");
    const withheldBefore = await subBalance("2300", "社会保険料");
    const employerBefore = await subBalance("2110", "社会保険料");
    const paymentInput = {
      calendarItemId: social.id,
      walletId: ownerWallet,
      paymentDate: "2026-09-30",
      amount: (social.amount + 1n).toString(),
    };
    const shown = await previewPayrollPayment(prisma, paymentInput);
    expect(shown.difference).toBe(1n);
    const paid = await postPayrollPayment(prisma, paymentInput, { actor });
    expect(paid.item.completedAt).not.toBeNull();
    expect(paid.item.paymentEntry?.id).toBe(paid.entry.id);
    expect(await postedLines(paid.entry.id)).toEqual([
      ["debit", "2300〔社会保険料〕", 79_660n, 0n],
      ["debit", "2110〔社会保険料〕", 81_676n, 0n],
      ["debit", "5220", 1n, 0n],
      ["credit", "2400〔役員立替〕", 161_337n, 0n],
    ]);
    expect(await postedLines(paid.entry.id)).toEqual(
      shown.entry.lines.map((line) => [
        line.side,
        line.walletName
          ? `${line.accountCode}〔${line.walletName}〕`
          : line.subAccountName
            ? `${line.accountCode}〔${line.subAccountName}〕`
            : line.accountCode,
        line.amount,
        line.taxAmount,
      ]),
    );
    expect(await subBalance("2300", "社会保険料")).toBe(withheldBefore - 79_660n);
    expect(await subBalance("2110", "社会保険料")).toBe(employerBefore - 81_676n);
    expect(
      await prisma.auditLog.count({
        where: { action: "payroll_payment.post", entityId: social.id },
      }),
    ).toBe(1);
    const again = await rejectionOf(postPayrollPayment(prisma, paymentInput, { actor }));
    expect(again).toBeInstanceOf(SettingsError);
    expect((again as SettingsError).message).toMatch(/納付済み/);

    // 源泉所得税: only at the scheduled amount.
    const withholding = find("payroll.withholding.2026-09");
    const wrong = await rejectionOf(
      postPayrollPayment(
        prisma,
        {
          calendarItemId: withholding.id,
          walletId: ownerWallet,
          paymentDate: "2026-10-09",
          amount: "11,000",
        },
        { actor },
      ),
    );
    expect((wrong as SettingsError).field).toBe("amount");
    await postPayrollPayment(
      prisma,
      { calendarItemId: withholding.id, walletId: ownerWallet, paymentDate: "2026-10-09" },
      { actor },
    );

    // 住民税 registered from the statement (S5) as a 伝票, then 納付済みにする only.
    const resident = find("payroll.resident_tax.2026-09");
    const residentSub = await prisma.subAccount.findFirstOrThrow({
      where: { name: "住民税", account: { code: "2300" } },
    });
    const ownerSub = await prisma.wallet.findUniqueOrThrow({ where: { id: ownerWallet } });
    await postVoucherEntry(
      prisma,
      {
        kind: "normal",
        entryDate: "2026-10-09",
        description: "住民税の納付（明細から）",
        partnerId: "",
        lines: [
          {
            side: "debit",
            accountId: refs.account("2300"),
            subAccountId: residentSub.id,
            amount: "10000",
            taxCategoryCode: "na",
            segmentId: "",
            partnerId: "",
            description: "",
          },
          {
            side: "credit",
            accountId: ownerSub.accountId,
            subAccountId: ownerSub.subAccountId,
            amount: "10000",
            taxCategoryCode: "na",
            segmentId: "",
            partnerId: "",
            description: "",
          },
        ],
      },
      { actor },
    );
    const done = await markPayrollPaymentDone(prisma, resident.id, { actor });
    expect(done.completedAt).not.toBeNull();
    expect(done.paymentEntry).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { action: "calendar_item.complete", entityId: resident.id },
      }),
    ).toBe(1);
    expect(
      await rejectionOf(markPayrollPaymentDone(prisma, resident.id, { actor })),
    ).toBeInstanceOf(SettingsError);

    await expectBalancesMatchSchedule();
  });

  it("rejects UPDATE, DELETE and TRUNCATE of a confirmed run", async () => {
    await expect(
      prisma.$executeRaw`UPDATE "payroll_run" SET "confirmed_by" = 'someone' WHERE "id" = ${run1.id}`,
    ).rejects.toThrow(/ledger guard: payroll_run is append-only \(UPDATE/);
    await expect(prisma.payrollRun.delete({ where: { id: run1.id } })).rejects.toThrow(
      /append-only/,
    );
    // payroll_year_end references payroll_run, so PostgreSQL may refuse the TRUNCATE for the foreign
    // key before the guard trigger runs; either way the table cannot be emptied.
    await expect(prisma.$executeRawUnsafe(`TRUNCATE "payroll_run"`)).rejects.toThrow(
      /ledger guard: TRUNCATE on payroll_run is not allowed|cannot truncate a table referenced in a foreign key constraint/,
    );
    expect(await prisma.payrollRun.findUnique({ where: { id: run1.id } })).not.toBeNull();
  });

  it("checks the months of a run in the database too", async () => {
    class Rollback extends Error {}
    const row = (overrides: Record<string, unknown>) => ({
      id: `run_check_${Date.now()}_${Math.random()}`,
      payMonth: "2027-01",
      paymentDate: new Date("2027-01-25T00:00:00Z"),
      premiumTiming: "next_month" as const,
      premiumMonth: "2026-12",
      withholdingSpecialDue: false,
      residentTaxSpecialDue: false,
      tableIds: {},
      items: [],
      payEntryId: "none",
      confirmedBy: actor,
      ...overrides,
    });
    // A valid January row (翌月控除 → 前年 12 月分) passes the checks; it is rolled back.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.payrollRun.create({ data: row({}) });
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    await expect(
      prisma.payrollRun.create({ data: row({ premiumMonth: "2027-01" }) }),
    ).rejects.toThrow(/payroll_run_premium_month_of_timing/);
    await expect(
      prisma.payrollRun.create({ data: row({ paymentDate: new Date("2027-02-01T00:00:00Z") }) }),
    ).rejects.toThrow(/payroll_run_pay_month_of_payment_date/);
  });

  it("rejects a second run of a pay month and a second deduction of a premium month", async () => {
    const duplicate = await rejectionOf(
      confirmPayrollRun(prisma, await draftInput("2026-09"), { actor }),
    );
    expect(duplicate).toBeInstanceOf(SettingsError);
    expect((duplicate as SettingsError).field).toBe("payMonth");
    expect((duplicate as SettingsError).message).toMatch(/2026 年 9 月の支給は確定済みです/);

    // 当月控除 for August would deduct the August premiums again (deducted in September).
    const premium = await rejectionOf(
      previewPayrollRun(
        prisma,
        await draftInput("2026-08", { paymentDate: "2026-08-25", premiumTiming: "same_month" }),
      ),
    );
    expect((premium as SettingsError).field).toBe("premiumTiming");
    expect((premium as SettingsError).message).toMatch(
      /2026 年 8 月分の社会保険料は 2026 年 9 月の支給で控除済みです/,
    );

    // The timing is fixed by the first run.
    const timing = await rejectionOf(
      confirmPayrollRun(
        prisma,
        await draftInput("2026-07", { paymentDate: "2026-07-24", premiumTiming: "same_month" }),
        { actor },
      ),
    );
    expect((timing as SettingsError).field).toBe("premiumTiming");
    expect((timing as SettingsError).message).toMatch(/翌月控除/);
  });

  it("rejects a closed date without writing anything", async () => {
    const before = await prisma.payrollRun.count();
    const input = await draftInput("2026-05", { paymentDate: "2026-05-25" });
    const incomplete = {
      ...input,
      items: input.items.map((item) => ({ ...item, taxablePay: "" })),
    };
    expect(ledgerCodes(await rejectionOf(previewPayrollRun(prisma, incomplete)))).toEqual([
      { code: "PERIOD_LOCKED", field: "paymentDate" },
    ]);
    expect(ledgerCodes(await rejectionOf(previewPayrollRun(prisma, input)))).toEqual([
      { code: "PERIOD_LOCKED", field: "paymentDate" },
    ]);
    const error = await rejectionOf(confirmPayrollRun(prisma, input, { actor }));
    expect(ledgerCodes(error)).toEqual([{ code: "PERIOD_LOCKED", field: "paymentDate" }]);
    expect((error as LedgerValidationError).message).toMatch(/2026\/05\/31 までは締めています/);
    expect(await prisma.payrollRun.count()).toBe(before);
    expect(
      await prisma.calendarItem.count({ where: { ruleKey: "payroll.withholding.2026-05" } }),
    ).toBe(0);
  });

  it("rejects a month whose tables are not registered", async () => {
    const input = await draftInput("2027-04", { paymentDate: "2027-04-24" });
    for (const attempt of [
      previewPayrollRun(prisma, input),
      confirmPayrollRun(prisma, input, { actor }),
    ]) {
      const error = await rejectionOf(attempt);
      expect(error).toBeInstanceOf(PayrollTableMissingError);
      expect((error as PayrollTableMissingError).tableKind).toBe("kyokai-kenpo");
      expect((error as PayrollTableMissingError).message).toMatch(/2027 年 3 月分の協会けんぽ/);
    }
  });

  it("rejects stale input: other totals, missing or unknown employees, a note-less adjustment", async () => {
    const input = await draftInput("2026-07", { paymentDate: "2026-07-24" });
    const shown = await previewPayrollRun(prisma, input);
    assert(shown.kind === "complete");
    const stale = await rejectionOf(
      confirmPayrollRun(
        prisma,
        {
          ...input,
          tableIds: shown.tableIds,
          expected: { ...shown.expected, netPay: shown.expected.netPay + 1n },
        },
        { actor },
      ),
    );
    expect(stale).toBeInstanceOf(SettingsError);
    expect((stale as SettingsError).message).toMatch(/計算の結果が確認した内容と変わりました/);

    const missing = await rejectionOf(
      previewPayrollRun(prisma, { ...input, items: input.items.slice(0, 1) }),
    );
    expect((missing as SettingsError).message).toMatch(/テスト 花子」の入力がありません/);

    const unknown = await rejectionOf(
      previewPayrollRun(prisma, {
        ...input,
        items: [...input.items, { ...input.items[0]!, employeeId: "emp_unknown" }],
      }),
    );
    expect((unknown as SettingsError).field).toBe("items.2.employeeId");

    const payCorrectionNoNote = await rejectionOf(
      confirmPayrollRun(
        prisma,
        {
          ...input,
          items: input.items.map((item, index) =>
            index === 0 ? { ...item, salaryCorrection: 1_000n } : item,
          ),
        },
        { actor },
      ),
    );
    expect(zodPaths(payCorrectionNoNote)).toEqual(["items.0.adjustmentNote"]);

    const correctedInput = {
      ...input,
      items: input.items.map((item) =>
        item.employeeId === employeeId
          ? {
              ...item,
              salaryCorrection: 10_000n,
              adjustmentNote: "2026-06 分の不足額を訂正",
            }
          : item,
      ),
    };
    const corrected = await previewPayrollRun(prisma, correctedInput);
    const regularEmployee = shown.items.find((item) => item.employeeId === employeeId)!;
    const correctedEmployee = corrected.items.find((item) => item.employeeId === employeeId)!;
    expect(correctedEmployee.result.grossPay - regularEmployee.result.grossPay).toBe(10_000n);
    expect(correctedEmployee.adjustmentNote).toContain("課税支給の訂正 10,000 円");
    expect(correctedEmployee.adjustmentNote).toContain("2026-06 分の不足額を訂正");

    const noNote = await rejectionOf(
      confirmPayrollRun(
        prisma,
        {
          ...input,
          items: input.items.map((item) => ({ ...item, incomeTaxAdjustment: 100n })),
        },
        { actor },
      ),
    );
    expect(zodPaths(noNote)).toEqual(["items.0.adjustmentNote", "items.1.adjustmentNote"]);
    const partial = await previewPayrollRun(prisma, {
      ...input,
      items: input.items.map((item) => ({ ...item, incomeTaxAdjustment: 100n })),
    });
    assert(partial.kind === "partial");
    expect(partial.items).toEqual([]);
    expect(partial.issues.map((issue) => issue.field).sort()).toEqual([
      "items.0.adjustmentNote",
      "items.1.adjustmentNote",
    ]);

    const wrongTable = await rejectionOf(
      previewPayrollRun(prisma, {
        ...input,
        tableIds: { ...shown.tableIds, kenpo: "kyokai-kenpo-kanagawa-1999" },
      }),
    );
    expect(wrongTable).toBeInstanceOf(SettingsError);
    // The 令和 8 年分 table seen for July is not the one of a January 2027 payment.
    const nextYear = await rejectionOf(
      previewPayrollRun(prisma, {
        ...(await draftInput("2027-01", { paymentDate: "2027-01-25" })),
        tableIds: shown.tableIds,
      }),
    );
    expect((nextYear as SettingsError).message).toMatch(/表の版（.*令和8年分.*）が変わります/);

    const month = await rejectionOf(
      previewPayrollRun(prisma, { ...input, paymentDate: "2026-08-01" }),
    );
    expect((month as SettingsError).field).toBe("paymentDate");
    expect(await prisma.payrollRun.count({ where: { payMonth: "2026-07" } })).toBe(0);
  });
  it("posts the same totals as a 10-person preview, and detects changed details even with equal totals", async () => {
    await deactivateAllEmployees(prisma);
    const people = [];
    for (let index = 0; index < 10; index++) {
      const employee = (
        await createEmployee(
          prisma,
          employeeInput({
            name: `給与検証 ${index + 1}`,
            hiredOn: index === 0 ? "2026-08-15" : "2026-04-01",
            basePay: 310_000n,
            socialInsured: false,
          }),
          { actor },
        )
      ).employee;
      people.push(employee);
    }
    const allowance = {
      name: "検証用手当",
      kind: "payment",
      fixed: true,
      taxable: true,
      socialInsurance: true,
      employmentInsurance: true,
      isActive: true,
      employeeAllowances: [{ employeeId: people[0]!.id, amount: 31_000n }],
    };
    await savePayrollAllowance(prisma, allowance, { actor });
    const input = await draftInput("2026-08");
    const shown = await previewPayrollRun(prisma, input);
    assert(shown.kind === "complete");
    expect(shown.totals.headcount).toBe(10);
    expect(shown.items[0]?.input.breakdown).toMatchObject({
      basePay: 170_000n,
      proration: { days: 17, total: 31 },
      allowances: [{ name: "検証用手当", amount: 17_000n }],
    });
    expect(shown.entries.pay.debitTotal).toBe(shown.totals.grossPay);
    expect(shown.entries.pay.creditTotal).toBe(shown.totals.grossPay);
    const item = await prisma.allowance.findUniqueOrThrow({ where: { name: allowance.name } });
    await savePayrollAllowance(
      prisma,
      { ...allowance, id: item.id, name: "検証用手当の改称" },
      { actor },
    );
    await expect(
      confirmPayrollRun(
        prisma,
        {
          ...input,
          tableIds: shown.tableIds,
          expected: shown.expected,
          expectedDigest: shown.digest,
        },
        { actor },
      ),
    ).rejects.toThrow(/確認した内容から計算結果が変わりました/);

    const latest = await previewPayrollRun(prisma, input);

    assert(latest.kind === "complete");
    const confirmed = await confirmPayrollRun(
      prisma,
      {
        ...input,
        tableIds: latest.tableIds,
        expected: latest.expected,
        expectedDigest: latest.digest,
      },
      { actor },
    );
    const journal = await prisma.journalLine.findMany({
      where: { journalEntryId: confirmed.payEntry!.id },
    });
    const debit = journal
      .filter(({ side }) => side === "debit")
      .reduce((total, { amount }) => total + amount, 0n);
    const credit = journal
      .filter(({ side }) => side === "credit")
      .reduce((total, { amount }) => total + amount, 0n);
    expect(debit).toBe(shown.totals.grossPay);
    expect(credit).toBe(debit);
    expect(confirmed.totals).toEqual(shown.totals);
    expect(confirmed.items[0]?.input.breakdown?.allowances[0]?.name).toBe("検証用手当の改称");

    await savePayrollAllowance(
      prisma,
      { ...allowance, id: item.id, name: "検証用手当の改称", isActive: false },
      { actor },
    );
    for (const { id } of people)
      await setEmployeeActive(prisma, { id, isActive: false }, { actor });
  });
});
