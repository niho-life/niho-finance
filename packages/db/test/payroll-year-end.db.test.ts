/**
 * 年末調整 (22-payroll §11): the declarations with their audit log, the totals of a fictional
 * officer's and employee's year from the confirmed monthly and bonus runs (by payment date), the
 * December run as the condition of 確定, the balanced settlement entries (不足 then 過納) with 預り金
 * 〔源泉所得税〕 equal to the open schedule after each, the second confirmation refused, 源泉徴収簿, and
 * payroll_year_end append-only. Every name and amount is fictional.
 *
 * Why every scenario runs in a transaction that is rolled back: a 2026 年末調整 needs the December
 * 2026 pay run, whose payment date falls in the seeded 第 1 期 (2026-11-02〜2027-03-31) — the period
 * the other files keep to themselves (seed.db.test.ts counts its entries) — and pay runs are
 * append-only and one per month (a persisted December run would also change the drafts the other
 * payroll files check). So each scenario builds its runs (the October bonus in 第 220 期 of
 * payroll.db.test.ts, the December bonus, the December and January 2027 runs in 第 1 期), checks, and
 * rolls everything back; nothing of this file stays in the database. The months avoid the deadlines
 * the other payroll files complete (源泉 06・07・09・11・H2, 社保 05・07・08・09・11, 住民税 06・09・10): both
 * people join 社会保険 on 2026-12-01, so the December run (社会保険料は 11 月分) has no 社会保険料 and only
 * the December bonus and the January run (12 月分) do. The settlements keep the December 源泉所得税
 * deadline positive, so no refund carries into another file's deadline.
 */
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import banks from "zengin-code";
import {
  calculateYearEnd,
  emptyYearEndDeclaration,
  PayrollTableMissingError,
  type PayrollBonusItem,
  type YearEndDeclaration,
} from "@niho-finance/payroll";
import type { FiscalYear, Prisma, PrismaClient } from "../src/prisma";
import { assert, afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import {
  appendAuditLog,
  confirmBonusRun,
  confirmPayrollRun,
  confirmYearEnd,
  changeEmployeeProfileFields,
  cancelPayrollPayment,
  createEmployee,
  exportAuditLog,
  finishYearEndReview,
  yearEndReviewActionItems,
  pendingPriorYearEnd,
  listYearEndSubmissions,
  setUserEmployeeLink,
  getOwnYearEndSubmission,
  getYearEndDeclaration,
  loadBonusPayslip,
  loadEmployeeDetail,
  loadPayslip,
  loadPayrollPayoutCandidates,
  loadWithholdingSlipValues,
  requestYearEndSubmissions,
  requestOwnYearEndReturnSubmission,
  reviewYearEndSubmission,
  saveOwnYearEndSubmission,
  saveYearEndFile,
  saveYearEndSettlementSetting,
  toDbDate,
  todayInJapan,
  listAuditLog,
  listEmployees,
  listPayrollSchedule,
  loadTransferOptions,
  loadBonusDraft,
  loadPayrollDraft,
  loadWithholdingLedger,
  loadYearEnd,
  previewBonusRun,
  previewPayrollRun,
  postPayrollPayment,
  previewYearEnd,
  payPayrollFromStatement,
  reopenWalletTransaction,
  newId,
  saveStatementFields,
  saveYearEndDeclaration,
  setEmployeeActive,
  toAuditJson,
  SettingsError,
  type BonusRunDetail,
  type EmployeeCreateInput,
  type PayrollRunDetail,
} from "../src";
import { backupTableSpecs, exportBackupSnapshot, readSnapshotTables } from "../src/backup";
import {
  previewPriorPay,
  savePriorPay,
  deletePriorPay,
  loadPriorPay,
  loadStatements,
  workerWageLedger,
  loadEmployeeAnnualPay,
} from "../src";
import { migrateYearEndAddresses } from "../src/year-end-addresses";
import { hasTestDatabase } from "./support/database";
import { rejectionOf } from "./support/fictional";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

type Tx = Prisma.TransactionClient;

const actor = "tester@example.com";
/** 今日 for the 標準報酬月額 check: a day the registered tables cover, whenever the tests run. */
const TODAY = "2026-10-29";

/** 第 220 期 (shared with payroll.db.test.ts and payroll-bonus.db.test.ts). */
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

const officerInput: EmployeeCreateInput = {
  name: "年調 一郎",
  kind: "officer",
  birthDate: "1985-05-05",
  basePay: 300_000n,
  commuteAllowance: 0n,
  socialInsured: true,
  insuredFrom: "2026-12-01",
  healthSmr: 300_000n,
  pensionSmr: 300_000n,
  employmentInsured: false,
  taxColumn: "kou",
  dependents: 0,
  residentTax: 0n,
};

const employeeInput: EmployeeCreateInput = {
  name: "年調 二子",
  kind: "employee",
  birthDate: "1992-09-09",
  basePay: 280_000n,
  commuteAllowance: 10_000n,
  socialInsured: true,
  insuredFrom: "2026-12-01",
  healthSmr: 260_000n,
  pensionSmr: 260_000n,
  employmentInsured: true,
  taxColumn: "kou",
  dependents: 1,
  residentTax: 10_000n,
};

function declaration(patch: Partial<YearEndDeclaration>): YearEndDeclaration {
  const empty = emptyYearEndDeclaration();
  return { ...empty, ...patch, insurance: { ...empty.insurance, ...patch.insurance } };
}

/** The officer: 生命保険料 and 地震保険料 only (a 過納). */
const officerDeclaration = declaration({
  insurance: { ...emptyYearEndDeclaration().insurance, newGeneral: 50_000n, earthquake: 10_000n },
});

/** The employee: one 一般の扶養親族 and a previous employer that withheld little (a 不足). */
const employeeDeclaration = declaration({
  dependents: [{ category: "general", disability: "none", under23: false }],
  insurance: { ...emptyYearEndDeclaration().insurance, newGeneral: 50_000n },
  previousEmployer: { paid: 3_600_000n, socialInsurance: 500_000n, withheld: 20_000n },
});

interface Scenario {
  officerId: string;
  employeeId: string;
  october: BonusRunDetail;
  decemberBonus: BonusRunDetail;
  december: PayrollRunDetail | null;
  january: PayrollRunDetail | null;
}

async function bonus(
  tx: Tx,
  payMonth: string,
  paymentDate: CalendarDate,
  title: string,
  amounts: Record<string, bigint>,
): Promise<BonusRunDetail> {
  const draft = await loadBonusDraft(tx, payMonth);
  const input = {
    ...draft.input,
    paymentDate,
    title,
    payFromWalletId: null,
    withholdingSpecialDue: false,
    items: draft.input.items.map((item) => {
      const amount = amounts[item.employeeId] ?? 0n;
      const officer = draft.employees.find((row) => row.employee.id === item.employeeId);
      return officer?.employee.kind === "officer"
        ? { ...item, bonus: amount, filingDate: paymentDate, filingAmount: amount }
        : { ...item, bonus: amount };
    }),
  };
  const shown = await previewBonusRun(tx, input);
  return confirmBonusRun(
    tx,
    { ...input, tableIds: shown.tableIds, expected: shown.expected },
    { actor },
  );
}

async function monthly(
  tx: Tx,
  payMonth: string,
  paymentDate: CalendarDate,
  employeeId: string,
): Promise<PayrollRunDetail> {
  const draft = await loadPayrollDraft(tx, payMonth);
  const input = {
    ...draft.input,
    paymentDate,
    payFromWalletId: null,
    withholdingSpecialDue: false,
    residentTaxSpecialDue: false,
    items: draft.input.items.map((item) =>
      item.employeeId === employeeId && payMonth === "2026-12"
        ? { ...item, incomeTaxAdjustment: -100n, adjustmentNote: "11 月分の端数の訂正" }
        : item,
    ),
  };
  const shown = await previewPayrollRun(tx, input);
  assert(shown.kind === "complete");
  return confirmPayrollRun(
    tx,
    { ...input, tableIds: shown.tableIds, expected: shown.expected },
    { actor },
  );
}

async function setUp(tx: Tx, options: { december: boolean }): Promise<Scenario> {
  // A run takes every active employee: only the two of this scenario (rolled back with it).
  for (const employee of await listEmployees(tx)) {
    if (employee.isActive) {
      await setEmployeeActive(tx, { id: employee.id, isActive: false }, { actor });
    }
  }
  const officerId = (await createEmployee(tx, officerInput, { actor, today: TODAY })).employee.id;
  const employeeId = (await createEmployee(tx, employeeInput, { actor, today: TODAY })).employee.id;
  const october = await bonus(tx, "2026-10", "2026-10-15", "秋季賞与", {
    [officerId]: 600_000n,
    [employeeId]: 400_000n,
  });
  const decemberBonus = await bonus(tx, "2026-12", "2026-12-10", "冬季賞与", {
    [officerId]: 1_000_000n,
    [employeeId]: 500_000n,
  });
  const december = options.december ? await monthly(tx, "2026-12", "2026-12-25", employeeId) : null;
  const january = options.december ? await monthly(tx, "2027-01", "2027-01-25", employeeId) : null;
  return { officerId, employeeId, october, decemberBonus, december, january };
}

class Rollback extends Error {}

describe.skipIf(!hasTestDatabase)("year-end adjustment (年末調整)", () => {
  let prisma: PrismaClient;

  /** Runs `check` on a fresh scenario and rolls everything back. */
  async function inScenario(
    options: { december: boolean },
    check: (tx: Tx, scenario: Scenario) => Promise<void>,
  ): Promise<void> {
    const error = await rejectionOf(
      prisma.$transaction(
        async (tx) => {
          await check(tx, await setUp(tx, options));
          throw new Rollback();
        },
        { maxWait: 20_000, timeout: 170_000 },
      ),
    );
    if (!(error instanceof Rollback)) throw error;
  }

  /** Balance (credit − debit) of a sub-account over every entry. */
  async function subBalance(tx: Tx, accountCode: string, name: string): Promise<bigint> {
    const sub = await tx.subAccount.findFirst({ where: { name, account: { code: accountCode } } });
    if (!sub) return 0n;
    const lines = await tx.journalLine.findMany({ where: { subAccountId: sub.id } });
    return lines.reduce(
      (sum, line) => sum + (line.side === "credit" ? line.amount : -line.amount),
      0n,
    );
  }

  /**
   * §5.5 with the settlements: 預り金〔源泉所得税〕 equals the open 源泉所得税 deadlines minus the
   * refund still to apply (0 here: the December deadline stays positive).
   */
  async function expectWithholdingMatchesSchedule(tx: Tx): Promise<void> {
    const withholding = (await listPayrollSchedule(tx)).filter(
      (row) => row.category === "withholding",
    );
    const open = withholding
      .filter((row) => row.completedAt === null)
      .reduce((total, row) => total + row.withheld, 0n);
    const carried = withholding.at(-1)?.refundCarried ?? 0n;
    expect(carried).toBe(0n);
    expect(await subBalance(tx, "2300", "源泉所得税")).toBe(open - carried);
  }

  async function postedLines(tx: Tx, entryId: string) {
    const lines = await tx.journalLine.findMany({
      where: { journalEntryId: entryId },
      orderBy: { lineNo: "asc" },
      include: { account: true, subAccount: true },
    });
    return lines.map((line) => [
      line.side,
      line.subAccount ? `${line.account.code}〔${line.subAccount.name}〕` : line.account.code,
      line.amount,
    ]);
  }

  beforeAll(async () => {
    prisma = testPrisma();
    await payrollYear(prisma);
  });

  afterAll(async () => {
    // Nothing of this file persists (every scenario is rolled back); the shared fiscal year stays.
    expect(await prisma.payrollYearEnd.count({ where: { year: 2026 } })).toBe(0);
  });

  const recipient = {
    address: "架空県架空市一丁目",
    furigana: "",
    municipalityCode: "",
    recipientNo: "",
  };
  const payer = { address: "架空県架空市二丁目", name: "架空商会", leftOn: null };
  const withAddresses = declaration({
    recipient,
    previousEmployer: { paid: 12_000n, socialInsurance: 0n, withheld: 0n, payer },
  });
  const testKeyset = JSON.stringify({
    active: "test",
    keys: { test: Buffer.alloc(32, 41).toString("base64url") },
  });

  it("合計行は源泉徴収簿に残し、賃金台帳・賞与の前月分から除く", async () => {
    await inScenario({ december: false }, async (tx, { employeeId }) => {
      const source = {
        paste:
          "氏名\t支給年月\t開始月\t課税支給額\t所得税\t社会保険料\n年調 二子\t2026-06\t1\t1680000\t27000\t250000",
      };
      const preview = await previewPriorPay(tx, source);
      expect(preview.ready).toBe(true);
      expect(preview.months).toBe(6);
      await savePriorPay(tx, source, preview.version, { actor });
      const ledger = await loadWithholdingLedger(tx, 2026, employeeId);
      expect(ledger?.months).toHaveLength(1);
      expect(ledger?.months[0]?.priorLabel).toBe("導入前 1〜6 月の合計");
      expect(ledger?.totals.taxablePay).toBe(1680000n);
      expect(
        (await workerWageLedger(tx, employeeId, 2026)).rows.every((row) => row.kind === "bonus"),
      ).toBe(true);
      expect(
        (await loadBonusDraft(tx, "2026-07")).employees.find(
          (row) => row.employee.id === employeeId,
        )?.previousMonth,
      ).toBeNull();
      const extra = {
        employeeId,
        cells: { paymentDate: "2026-05-25", taxablePay: "100000", dependents: "0" },
      };
      expect((await previewPriorPay(tx, extra)).ready).toBe(false);
    });
  });

  it("導入前の取込・訂正・削除・控え・確定後の拒否を同じ取引で検証する", async () => {
    const error = await rejectionOf(
      prisma.$transaction(
        async (tx) => {
          for (const employee of await listEmployees(tx))
            if (employee.isActive)
              await setEmployeeActive(tx, { id: employee.id, isActive: false }, { actor });
          const others = (await loadStatements(tx, 2026)).totals.all;
          const employeeId = (
            await createEmployee(
              tx,
              { ...employeeInput, hiredOn: "2026-04-01" },
              { actor, today: TODAY },
            )
          ).employee.id;
          await saveYearEndDeclaration(
            tx,
            { year: 2026, employeeId, declaration: employeeDeclaration },
            { actor },
          );
          const csv = (rows: string) => ({
            csv: new TextEncoder().encode(
              "社員名,支給月,課税支給合計,扶養人数,所得税,社会保険料,雇用保険料\n" + rows,
            ),
          });
          const bad = await previewPriorPay(
            tx,
            csv(
              "不明,2026-04,不明,0,0,0,0\n年調 二子,2026-03,100,1,0,0,0\n年調 二子,2026-03,200,0,0,0,0",
            ),
          );
          expect(bad.ready).toBe(false);
          expect(bad.rows[0]?.errors).toContain("従業員を特定できません");
          expect(bad.rows[1]?.errors).toContain("支給期間外です");
          expect(bad.rows[2]?.errors).toContain("同じ月の記録が重なっています");
          const file = csv(
            '年調 二子,2026-04,"￥２８０,０００",0,5000,40000,1500\n年調 二子,2026-06,280000,1,4000,40000,1500',
          );
          // The file does not say whether the total has 雇用保険料 in it: asked before registering.
          const asked = await previewPriorPay(tx, file);
          expect(asked).toMatchObject({ socialTotal: "社会保険料", ready: false });
          await expect(savePriorPay(tx, file, asked.version, { actor })).rejects.toThrow();
          const answer = (socialTotalIncludesEmployment: boolean) => ({
            ...file,
            mapping: { ...asked.mapping!, socialTotalIncludesEmployment },
          });
          const included = await previewPriorPay(tx, answer(true));
          expect(included.ready).toBe(true);
          expect(included.totals[0]).toMatchObject({ socialInsurance: 80000n });
          expect(included.rows[0]?.data).toMatchObject({
            socialInsurance: 38500n,
            employmentInsurance: 1500n,
          });
          const input = answer(false);
          const preview = await previewPriorPay(tx, input);
          expect(preview.ready).toBe(true);
          expect(preview.rows[0]?.warnings).toContain("前職分に入力があります");
          expect(preview.rows[0]?.warnings).toContain("5 月の給与がありません");
          expect(preview.rows[1]?.warnings).toEqual(["前職分に入力があります"]);
          expect(preview.totals[0]).toMatchObject({
            months: 2,
            taxablePay: 560000n,
            socialInsurance: 83000n,
            withheld: 9000n,
          });
          const entries = await tx.journalEntry.count();
          await expect(savePriorPay(tx, input, "changed", { actor })).rejects.toThrow("読み直し");
          await savePriorPay(tx, input, preview.version, { actor });
          expect(await tx.journalEntry.count()).toBe(entries);
          await expect(savePriorPay(tx, input, preview.version, { actor })).rejects.toThrow();
          await tx.company.updateMany({ data: { payrollEnabled: false } });
          await expect(savePriorPay(tx, input, preview.version, { actor })).rejects.toThrow(
            "給与の設定",
          );
          await tx.company.updateMany({ data: { payrollEnabled: true } });
          const [first, last] = await loadPriorPay(tx, { employeeId });
          assert(first && last);
          expect(first.employmentWages).toBe(280000n);
          const edit = { id: first.id, version: first.version, reason: "明細の訂正" };
          const manual = {
            employeeId,
            edit,
            cells: {
              paymentDate: "令和8年4月25日",
              taxablePay: "300000",
              dependents: "0",
              withheld: "5000",
              socialInsurance: "40000",
              employmentInsurance: "1500",
            },
          };
          expect(
            (await previewPriorPay(tx, { ...manual, edit: { ...edit, reason: " " } })).ready,
          ).toBe(false);
          const changed = await previewPriorPay(tx, manual);
          await savePriorPay(tx, manual, changed.version, { actor });
          expect((await previewYearEnd(tx, 2026, employeeId)).totals.pay).toBe(580000n);
          await deletePriorPay(
            tx,
            { id: last.id, version: last.version, reason: "再登録" },
            { actor },
          );
          expect((await previewYearEnd(tx, 2026, employeeId)).totals.pay).toBe(300000n);
          const aggregate = {
            employeeId,
            cells: {
              paymentDate: "2026-06-25",
              fromMonth: "04",
              taxablePay: "600000",
              dependents: "1",
            },
          };
          expect((await previewPriorPay(tx, aggregate)).ready).toBe(false);
          const may = {
            employeeId,
            cells: { paymentDate: "2026-05-25", taxablePay: "280000", dependents: "1" },
          };
          await savePriorPay(tx, may, (await previewPriorPay(tx, may)).version, { actor });
          const bonusInput = {
            employeeId,
            cells: {
              paymentDate: "2026-05-30",
              kind: "賞与",
              taxablePay: "120000",
              withheld: "10000",
              dependents: "1",
            },
          };
          await savePriorPay(tx, bonusInput, (await previewPriorPay(tx, bonusInput)).version, {
            actor,
          });
          expect((await loadBonusDraft(tx, "2026-06")).employees[0]?.previousMonth).toMatchObject({
            pay: 280000n,
            prior: true,
          });
          expect(
            (await loadWithholdingLedger(tx, 2026, employeeId))?.months.map((p) => p.dependents),
          ).toEqual([0, 1]);
          expect((await workerWageLedger(tx, employeeId, 2026)).totals.gross).toBe(700000n);
          const snapshot = await exportBackupSnapshot(tx);
          const restored = readSnapshotTables(snapshot, backupTableSpecs()).get("prior_pay");
          expect(restored?.find((r) => r.id === first.id)).toEqual(
            await tx.priorPay.findUnique({ where: { id: first.id } }),
          );
          expect(restored?.find((r) => r.id === last.id)?.deletedAt).toBeInstanceOf(Date);
          const draft = await loadPayrollDraft(tx, "2026-05");
          await expect(previewPayrollRun(tx, draft.input)).rejects.toThrow("導入前");
          await monthly(tx, "2026-12", "2026-12-25", employeeId);
          expect(
            (
              await previewPriorPay(tx, {
                ...may,
                cells: { ...may.cells, paymentDate: "2026-12-01" },
              })
            ).ready,
          ).toBe(false);
          const annual = await loadEmployeeAnnualPay(tx, employeeId, 2026);
          const confirmed = await confirmYearEnd(tx, 2026, employeeId, { actor });
          expect(confirmed.result.totalPay).toBe(
            annual.pay + annual.bonus + employeeDeclaration.previousEmployer!.paid,
          );
          const statements = await loadStatements(tx, 2026);
          expect(
            statements.recipients.find((r) => r.employee.id === employeeId)?.slip,
          ).toMatchObject({
            paid: confirmed.result.totalPay,
            withheld: confirmed.result.annualTax,
          });
          // Other files share this book and may have paid people in the same year.
          expect(statements.totals.all).toMatchObject({
            people: others.people + 1,
            paid: others.paid + confirmed.result.totalPay,
            withheld: others.withheld + confirmed.result.annualTax,
          });
          expect(
            (
              await previewPriorPay(tx, {
                ...may,
                cells: { ...may.cells, paymentDate: "2026-06-25" },
              })
            ).rows[0]?.errors,
          ).toContain("年末調整が確定済みです");
          expect(
            (await previewPriorPay(tx, { ...manual, edit: { ...edit, version: 2 } })).ready,
          ).toBe(false);
          await expect(deletePriorPay(tx, { ...edit, version: 2 }, { actor })).rejects.toThrow(
            "年末調整が確定済み",
          );
          throw new Rollback();
        },
        { timeout: 170000 },
      ),
    );
    if (!(error instanceof Rollback)) throw error;
  });

  it("encrypts both addresses when saving a declaration and when editing its statement fields", async () => {
    vi.stubEnv("NIHO_FINANCE_PERSONAL_DATA_KEYS", testKeyset);
    try {
      await inScenario({ december: false }, async (tx, { employeeId }) => {
        const saved = await saveYearEndDeclaration(
          tx,
          { year: 2026, employeeId, declaration: withAddresses },
          { actor },
        );
        const row = await tx.payrollYearEndDeclaration.findUniqueOrThrow({
          where: { id: saved.id },
        });
        expect(row.addressesEncrypted).toMatch(/^v1\.test\./);
        expect(row.declarations).toMatchObject({ recipient: { municipalityCode: "" } });
        expect(JSON.stringify(row)).not.toContain(recipient.address);
        expect(JSON.stringify(row)).not.toContain(payer.address);
        expect(JSON.stringify(row.declarations)).not.toContain('"address"');
        expect((await getYearEndDeclaration(tx, 2026, employeeId))?.declaration).toEqual(
          withAddresses,
        );

        const updatedRecipient = { ...recipient, address: "" };
        await saveStatementFields(
          tx,
          {
            year: 2026,
            employeeId,
            recipient: updatedRecipient,
            dependents: [],
            spouse: null,
            specificRelatives: [],
            previousPayer: payer,
          },
          { actor },
        );
        const current = await getYearEndDeclaration(tx, 2026, employeeId);
        expect(current?.declaration).toEqual({ ...withAddresses, recipient: updatedRecipient });
        await saveYearEndDeclaration(
          tx,
          { year: 2026, employeeId, declaration: current!.declaration },
          { actor },
        );
        const actions = await tx.auditLog.findMany({ where: { entityId: saved.id } });
        expect(
          actions.map(({ after }) => (after as Prisma.JsonObject).addressChanged).sort(),
        ).toEqual([false, true, true]);
        expect(JSON.stringify(actions)).not.toContain(recipient.address);
        expect(JSON.stringify(actions)).not.toContain(payer.address);
        expect(JSON.stringify(actions)).not.toContain("addressesEncrypted");
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("moves legacy addresses and omits them from historical audit search and export", async () => {
    vi.stubEnv("NIHO_FINANCE_PERSONAL_DATA_KEYS", testKeyset);
    try {
      await inScenario({ december: false }, async (tx, { employeeId }) => {
        const row = await tx.payrollYearEndDeclaration.create({
          data: {
            id: "legacy-year-end-address",
            year: 2026,
            employeeId,
            declarations: toAuditJson(withAddresses),
            updatedBy: actor,
          },
        });
        const legacyActor = "legacy-address-audit@example.com";
        const legacy = { year: 2026, declarations: withAddresses };
        await appendAuditLog(tx, {
          actor: legacyActor,
          action: "payroll_year_end_declaration.save",
          entity: "payroll_year_end_declaration",
          entityId: row.id,
          before: legacy,
          after: legacy,
        });
        expect((await getYearEndDeclaration(tx, 2026, employeeId))?.declaration).toEqual(
          withAddresses,
        );
        expect(await migrateYearEndAddresses(tx, "migration")).toBe(1);
        expect(await migrateYearEndAddresses(tx, "migration")).toBe(0);
        const migrated = await tx.payrollYearEndDeclaration.findUniqueOrThrow({
          where: { id: row.id },
        });
        expect(migrated.addressesEncrypted).toMatch(/^v1\.test\./);
        expect(JSON.stringify(migrated.declarations)).not.toContain('"address"');
        expect(migrated).toMatchObject({ updatedAt: row.updatedAt, updatedBy: row.updatedBy });
        expect((await getYearEndDeclaration(tx, 2026, employeeId))?.declaration).toEqual(
          withAddresses,
        );
        const legacyAudit = await tx.auditLog.findFirstOrThrow({ where: { actor: legacyActor } });
        expect(JSON.stringify(legacyAudit.after)).toContain(recipient.address);

        expect((await listAuditLog(tx, { actor: legacyActor, q: recipient.address })).rows).toEqual(
          [],
        );
        const exported = await exportAuditLog(tx, { actor: legacyActor }, actor);
        expect(exported).toHaveLength(1);
        expect(JSON.stringify(exported)).not.toContain(recipient.address);
        expect(JSON.stringify(exported)).not.toContain(payer.address);
        await exportAuditLog(tx, { actor: legacyActor, q: recipient.address }, actor);
        const exportLogs = await tx.auditLog.findMany({
          where: { action: "audit_log.export", actor },
        });
        expect(JSON.stringify(exportLogs)).not.toContain(recipient.address);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("saves and updates the declaration with the audit log", async () => {
    await inScenario({ december: false }, async (tx, { officerId }) => {
      const created = await saveYearEndDeclaration(
        tx,
        { year: 2026, employeeId: officerId, declaration: { ...officerDeclaration } },
        { actor },
      );
      expect(created.declaration).toEqual(officerDeclaration);
      const updated = await saveYearEndDeclaration(
        tx,
        {
          year: 2026,
          employeeId: officerId,
          // The form sends text: amounts with grouping, empty fields, a checkbox's "on".
          declaration: {
            dependents: [{ category: "minor", disability: "general", under23: "on" }],
            self: { disability: "none", widowStatus: "none", workingStudent: "" },
            otherIncome: "120,000",
            spouse: { totalIncome: "", elderly: "false", disability: "none" },
            specificRelatives: [],
            incomeAdjustment: false,
            insurance: {
              newGeneral: "50,000",
              oldGeneral: "",
              medical: "",
              newPension: "",
              oldPension: "",
              under23Dependent: "",
              earthquake: "10000",
              oldLongTerm: "",
              socialInsurance: "",
              smallBusinessMutualAid: "",
            },
            housingLoanCredit: "",
            previousEmployer: null,
          },
        },
        { actor },
      );
      expect(updated.id).toBe(created.id);
      expect(updated.declaration).toEqual({
        ...officerDeclaration,
        // 16 歳未満 is always under 23: the flag is only kept for 一般.
        dependents: [{ category: "minor", disability: "general", under23: false }],
        otherIncome: 120_000n,
        spouse: { totalIncome: 0n, elderly: false, disability: "none" },
      });
      expect(await getYearEndDeclaration(tx, 2026, officerId)).toEqual(updated);
      expect(await getYearEndDeclaration(tx, 2027, officerId)).toBeNull();

      const audits = await tx.auditLog.findMany({
        where: { action: "payroll_year_end_declaration.save", entityId: created.id },
      });
      expect(audits).toHaveLength(2);
      const first = audits.find((row) => row.before === null);
      const second = audits.find((row) => row.before !== null);
      expect(first?.after).toMatchObject({ year: 2026, employeeId: officerId });
      expect(second?.before).toMatchObject({
        declarations: { insurance: { newGeneral: "50000", earthquake: "10000" } },
      });
      expect(second?.after).toMatchObject({ declarations: { otherIncome: "120000" } });

      const broken = await rejectionOf(
        saveYearEndDeclaration(
          tx,
          {
            year: 2026,
            employeeId: officerId,
            declaration: {
              ...officerDeclaration,
              dependents: [{ category: "cousin", disability: "none", under23: false }],
            },
          },
          { actor },
        ),
      );
      expect(broken).toBeInstanceOf(ZodError);
      expect((broken as ZodError).issues.map((issue) => issue.path.join("."))).toEqual([
        "declaration.dependents.0.category",
      ]);
      const unknown = await rejectionOf(
        saveYearEndDeclaration(
          tx,
          { year: 2026, employeeId: "emp_unknown", declaration: officerDeclaration },
          { actor },
        ),
      );
      expect((unknown as SettingsError).field).toBe("employeeId");
      const noTable = await rejectionOf(
        saveYearEndDeclaration(
          tx,
          { year: 2027, employeeId: officerId, declaration: officerDeclaration },
          { actor },
        ),
      );
      expect(noTable).toBeInstanceOf(PayrollTableMissingError);
    });
  }, 180_000);

  it("adds up the monthly and bonus runs paid in the year and needs the December run", async () => {
    await inScenario({ december: false }, async (tx, scenario) => {
      const { officerId, employeeId, october, decemberBonus } = scenario;
      await saveYearEndDeclaration(
        tx,
        { year: 2026, employeeId, declaration: employeeDeclaration },
        { actor },
      );
      // Without the December run: the totals so far, and 確定 is refused.
      const early = await previewYearEnd(tx, 2026, employeeId);
      expect(early.decemberRun).toBeNull();
      expect(
        (await loadYearEnd(tx, 2026)).rows.find((row) => row.employee.id === employeeId)
          ?.notAdjustedReason,
      ).toBeNull();
      expect(early.blockers).toEqual([
        "2026 年 12 月の支給がまだ確定していません。年末調整は 12 月の支給を確定した後に行います",
      ]);
      const refused = await rejectionOf(confirmYearEnd(tx, 2026, employeeId, { actor }));
      expect(refused).toBeInstanceOf(SettingsError);
      expect((refused as SettingsError).message).toMatch(/12 月の支給がまだ確定していません/);
      expect(await tx.payrollYearEnd.count({ where: { employeeId } })).toBe(0);

      const december = await monthly(tx, "2026-12", "2026-12-25", employeeId);
      const january = await monthly(tx, "2027-01", "2027-01-25", employeeId);
      const preview = await previewYearEnd(tx, 2026, employeeId);

      // By payment date: the October and December bonuses and the December run; not January 2027.
      const item = (run: { items: readonly { employeeId: string }[] }) =>
        run.items.find((row) => row.employeeId === employeeId);
      const monthItem = december.items.find((row) => row.employeeId === employeeId);
      const octoberItem = october.items.find((row) => row.employeeId === employeeId);
      const bonusItem = decemberBonus.items.find((row) => row.employeeId === employeeId);
      if (!monthItem || !octoberItem || !bonusItem || !item(january)) {
        throw new Error("the employee is in every run of the scenario");
      }
      expect(preview.totals.runs.map((line) => [line.kind, line.paymentDate, line.label])).toEqual([
        ["bonus", "2026-10-15", "秋季賞与（2026 年 10 月）"],
        ["bonus", "2026-12-10", "冬季賞与（2026 年 12 月）"],
        ["monthly", "2026-12-25", "2026 年 12 月の給与"],
      ]);
      const bonusSocial = (row: PayrollBonusItem) =>
        row.result.socialInsurance.employeeTotal + (row.result.employmentInsurance?.employee ?? 0n);
      expect(preview.totals).toMatchObject({
        pay: 280_000n,
        bonus: 900_000n,
        socialInsurance:
          monthItem.result.socialInsuranceEmployeeTotal +
          (monthItem.result.employmentInsurance?.employee ?? 0n) +
          bonusSocial(octoberItem) +
          bonusSocial(bonusItem),
        withheld:
          monthItem.result.incomeTaxTotal +
          octoberItem.result.incomeTax +
          bonusItem.result.incomeTax,
      });
      // The December run (社会保険料は 11 月分、資格取得の前) has 雇用保険 only; the adjustment counts.
      expect(monthItem.result.socialInsuranceEmployeeTotal).toBe(0n);
      expect(monthItem.result.incomeTaxTotal).toBe(monthItem.result.incomeTax - 100n);
      expect(bonusItem.result.socialInsurance.employeeTotal).toBeGreaterThan(0n);

      expect(preview.result).toEqual(
        calculateYearEnd({
          year: 2026,
          taxColumn: "kou",
          salary: {
            pay: preview.totals.pay,
            bonus: preview.totals.bonus,
            socialInsurance: preview.totals.socialInsurance,
            withheld: preview.totals.withheld,
          },
          declaration: employeeDeclaration,
        }),
      );
      // 4,780,000 (前職 3,600,000 を含む) → 3,384,000; a 不足 to collect.
      expect(preview.result.totalPay).toBe(4_780_000n);
      expect(preview.result.salaryIncome).toBe(3_384_000n);
      expect(preview.result.settlement.kind).toBe("shortfall");
      expect(preview.blockers).toEqual([]);
      expect(preview.decemberRun).toMatchObject({ id: december.id, paymentDate: "2026-12-25" });
      expect(preview.settlement?.slot.ruleKey).toBe("payroll.withholding.2026-12");
      expect(preview.settlement?.entry?.lines.map((line) => [line.side, line.accountCode])).toEqual(
        [
          ["debit", "2100"],
          ["credit", "2300"],
        ],
      );

      // The form's unsaved values: computed, not saved.
      const unsaved = await previewYearEnd(tx, 2026, employeeId, {
        declaration: { ...employeeDeclaration, dependents: [] },
      });
      expect(unsaved.result.deductions.dependents.total).toBe(0n);
      expect(unsaved.result.annualTax).toBeGreaterThan(preview.result.annualTax);
      expect((await getYearEndDeclaration(tx, 2026, employeeId))?.declaration).toEqual(
        employeeDeclaration,
      );

      // The list: both people, the officer without a declaration yet.
      const overview = await loadYearEnd(tx, 2026);
      const rows = overview.rows.filter((row) => [officerId, employeeId].includes(row.employee.id));
      expect(
        rows.map((row) => [row.employee.id, row.declaration !== null, row.inDecemberRun]),
      ).toEqual([
        [officerId, false, true],
        [employeeId, true, true],
      ]);
      expect(rows[0]?.blockers).toEqual([
        "申告をまだ保存していません。申告を保存してから確定します",
      ]);
      expect(rows[1]?.result.difference).toBe(preview.result.difference);
      expect(overview.decemberRun?.id).toBe(december.id);
      expect(await pendingPriorYearEnd(tx, 2028)).toBe(0);
      await expect(loadYearEnd(tx, 2027)).rejects.toBeInstanceOf(PayrollTableMissingError);
    });
  }, 180_000);

  it("reviews a returned self-service declaration and settles the same calculation with the December bonus", async () => {
    const oldKeys = process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS;
    process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS = JSON.stringify({
      active: "fixture",
      keys: { fixture: Buffer.alloc(32, 17).toString("base64url") },
    });
    try {
      await inScenario({ december: true }, async (tx, { employeeId, officerId, decemberBonus }) => {
        const email = "year-end-fixture@example.com";
        await tx.user.create({
          data: { id: "year-end-fixture", email, role: "accountant", employeeId },
        });
        await requestYearEndSubmissions(
          tx,
          {
            year: 2026,
            employeeId,
            due: addDays(todayInJapan(), 5),
          },
          { actor },
        );
        const own = await getOwnYearEndSubmission(tx, employeeId, email);
        if (!own) throw new Error("request missing");
        await expect(
          saveOwnYearEndSubmission(
            tx,
            officerId,
            {
              id: own.id,
              revision: 0,
              step: 0,
              declaration: employeeDeclaration,
            },
            { actor: email },
          ),
        ).rejects.toThrow("編集できる");
        await saveYearEndFile(tx, employeeId, own.id, "life", Buffer.from("%PDF-fixture"), {
          actor: email,
        });
        const sent = await saveOwnYearEndSubmission(
          tx,
          employeeId,
          {
            id: own.id,
            revision: 0,
            step: 6,
            declaration: { ...employeeDeclaration, dependents: [] },
            submit: true,
          },
          { actor: email },
        );
        const overview = await loadYearEnd(tx, 2026, actor);
        expect(overview.rows.find((row) => row.employee.id === employeeId)).toMatchObject({
          ledgerDependents: 1,
          declaredDependents: 0,
        });
        await tx.employee.update({ where: { id: employeeId }, data: { taxColumn: "otsu" } });
        expect(
          (await loadYearEnd(tx, 2026, actor)).rows.find((row) => row.employee.id === employeeId),
        ).toMatchObject({ declaredDependents: null });
        await tx.employee.update({ where: { id: employeeId }, data: { taxColumn: "kou" } });
        expect(await reviewYearEndSubmission(tx, 2026, employeeId, actor)).toMatchObject({
          files: [expect.anything()],
          selfReview: false,
        });
        expect(await reviewYearEndSubmission(tx, 2026, employeeId, email)).toMatchObject({
          selfReview: true,
        });
        await finishYearEndReview(
          tx,
          {
            id: own.id,
            revision: sent.revision,
            outcome: "return",
            step: 4,
            reason: "控除額を確認",
          },
          { actor },
        );
        const returned = await getOwnYearEndSubmission(tx, employeeId, email);
        expect(returned).toMatchObject({
          status: "returned",
          returnStep: 4,
          returnReason: "控除額を確認",
        });
        const resubmitted = await saveOwnYearEndSubmission(
          tx,
          employeeId,
          {
            id: own.id,
            revision: returned?.revision,
            step: 6,
            declaration: employeeDeclaration,
            submit: true,
          },
          { actor: email },
        );
        await finishYearEndReview(
          tx,
          { id: own.id, revision: resubmitted.revision, outcome: "accept" },
          { actor: email },
        );
        expect(
          await tx.auditLog.findFirst({
            where: { action: "year_end_submission.accept", entityId: own.id },
          }),
        ).toMatchObject({ actor: email, reason: "本人の申告" });
        expect(await listYearEndSubmissions(tx, 2026, actor)).toContainEqual(
          expect.objectContaining({ id: own.id, status: "accepted", selfReview: true }),
        );
        const accepted = await getOwnYearEndSubmission(tx, employeeId, email);
        if (!accepted) throw new Error("accepted submission missing");
        await requestOwnYearEndReturnSubmission(tx, employeeId, own.id, accepted.revision, email);
        expect(await yearEndReviewActionItems(tx)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              key: `year-end-return-request:2026`,
              status: "本人から依頼",
              href: "/payroll/year-end?year=2026&status=accepted",
            }),
          ]),
        );
        const requestedReturn = await getOwnYearEndSubmission(tx, employeeId, email);
        if (!requestedReturn) throw new Error("return request missing");
        await finishYearEndReview(
          tx,
          {
            id: own.id,
            revision: requestedReturn.revision,
            outcome: "return",
            step: 2,
            reason: "扶養する家族の内容を確認してください",
          },
          { actor },
        );
        const returnedAgain = await getOwnYearEndSubmission(tx, employeeId, email);
        expect(returnedAgain).toMatchObject({
          status: "returned",
          returnStep: 2,
          returnReason: "扶養する家族の内容を確認してください",
          returnRequestedAt: null,
        });
        expect(
          await tx.notification.findFirst({
            where: { kind: "year_end_requested", resourceId: own.id },
          }),
        ).not.toBeNull();
        if (!returnedAgain) throw new Error("returned submission missing");
        const submittedAgain = await saveOwnYearEndSubmission(
          tx,
          employeeId,
          {
            id: own.id,
            revision: returnedAgain.revision,
            step: 6,
            declaration: employeeDeclaration,
            submit: true,
          },
          { actor: email },
        );
        await finishYearEndReview(
          tx,
          { id: own.id, revision: submittedAgain.revision, outcome: "accept" },
          { actor: email },
        );
        await saveYearEndSettlementSetting(
          tx,
          { year: 2026, target: "december_bonus", januaryApproved: false },
          { actor },
        );
        const prepared = await previewYearEnd(tx, 2026, employeeId, {
          declaration: employeeDeclaration,
        });
        expect((await previewYearEnd(tx, 2026, employeeId)).result).toEqual(prepared.result);
        const settled = await confirmYearEnd(tx, 2026, employeeId, { actor });
        expect(settled.settledRun).toMatchObject({ id: decemberBonus.id, kind: "bonus" });
        expect(settled.settlementEntry?.entryDate).toBe(decemberBonus.paymentDate);
        expect((await loadBonusPayslip(tx, decemberBonus.id, employeeId))?.yearEndDelta).toBe(
          settled.result.difference,
        );
        expect(
          await tx.auditLog.count({
            where: { action: "year_end_submission.submit", entityId: own.id },
          }),
        ).toBe(3);
        const unlink = { id: "year-end-fixture", expectedEmployeeId: employeeId, employeeId: null };
        expect(await setUserEmployeeLink(tx, unlink, { actor })).toBe("needs_confirmation");
        expect(await tx.user.findUnique({ where: { id: unlink.id } })).toMatchObject({
          employeeId,
        });
        expect(await setUserEmployeeLink(tx, { ...unlink, confirmed: true }, { actor })).toBe(
          "saved",
        );
        expect(await tx.user.findUnique({ where: { id: unlink.id } })).toMatchObject({
          employeeId: null,
        });
        expect(await reviewYearEndSubmission(tx, 2026, employeeId, actor)).toMatchObject({
          selfReview: true,
        });
      });
    } finally {
      if (oldKeys === undefined) delete process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS;
      else process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS = oldKeys;
    }
  }, 180_000);

  it("requires the January deferral check and uses the January salary for settlement only", async () => {
    await inScenario({ december: true }, async (tx, { employeeId, january }) => {
      if (!january) throw new Error("January run missing");
      await saveYearEndDeclaration(
        tx,
        { year: 2026, employeeId, declaration: employeeDeclaration },
        { actor },
      );
      await saveYearEndSettlementSetting(
        tx,
        {
          year: 2026,
          target: "january_salary",
          januaryApproved: false,
        },
        { actor },
      );
      const shown = await previewYearEnd(tx, 2026, employeeId);
      expect(shown.result.difference).toBeGreaterThan(0n);
      expect(shown.blockers).toContain("翌年に不足額を徴収する条件と承認を確かめてください");
      await expect(confirmYearEnd(tx, 2026, employeeId, { actor })).rejects.toThrow(
        "不足額を徴収する条件",
      );
      await saveYearEndSettlementSetting(
        tx,
        {
          year: 2026,
          target: "january_salary",
          januaryApproved: true,
        },
        { actor },
      );
      await expect(
        confirmYearEnd(tx, 2026, employeeId, {
          actor,
          settlementLabel: "2026 年 12 月の給与",
        }),
      ).rejects.toThrow("精算先が変わりました");
      const before = await pendingPriorYearEnd(tx, 2027);
      expect(before).toBeGreaterThan(0);
      const settled = await confirmYearEnd(tx, 2026, employeeId, {
        actor,
        settlementLabel: shown.settlementLabel,
      });
      expect(await pendingPriorYearEnd(tx, 2027)).toBe(before - 1);
      expect(settled.year).toBe(2026);
      expect(settled.result).toEqual(shown.result);
      expect(settled.settledRun.id).toBe(january.id);
      expect(settled.settlementEntry?.entryDate).toBe("2027-01-25");
      const slip = await loadPayslip(tx, january.id, employeeId);
      expect(slip?.yearEndDelta).toBe(settled.result.difference);
      const detail = await loadEmployeeDetail(tx, employeeId, actor);
      expect(detail?.payments.find(({ id }) => id === january.id)?.netPay).toBe(slip?.netPay);
    });
  }, 180_000);

  it("resolves employee transfers from official bank codes and opens that employee's sheet", async () => {
    const oldKeys = process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS;
    process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS = JSON.stringify({
      active: "fixture",
      keys: { fixture: Buffer.alloc(32, 23).toString("base64url") },
    });
    try {
      await inScenario({ december: true }, async (tx, { officerId, december }) => {
        if (!december) throw new Error("December payroll run missing");
        const bank = Object.values(banks).find((row) => Object.keys(row.branches).length > 0);
        if (!bank) throw new Error("bank directory fixture missing");
        const branch = Object.values(bank.branches)[0];
        if (!branch) throw new Error("branch directory fixture missing");
        await changeEmployeeProfileFields(
          tx,
          officerId,
          {
            kind: "bank",
            bankCode: bank.code,
            branchCode: branch.code,
            bankType: "ordinary",
            bankNumber: "7654321",
            bankHolder: "ｶｸｳ ｲﾁﾛｳ",
          },
          actor,
        );
        const ref = `payroll:${december.id}:${officerId}`;
        expect(
          await loadTransferOptions(tx, "payroll", december.id, [ref], { payrollDetail: true }),
        ).toMatchObject({
          rows: [
            {
              ref,
              problem: null,
              settingsHref: `/payroll/employees/${officerId}`,
            },
          ],
        });
      });
    } finally {
      if (oldKeys === undefined) delete process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS;
      else process.env.NIHO_FINANCE_PERSONAL_DATA_KEYS = oldKeys;
    }
  }, 180_000);

  it("settles a 不足 and a 過納 with balanced entries and keeps 預り金 equal to the schedule", async () => {
    await inScenario({ december: true }, async (tx, scenario) => {
      const { officerId, employeeId, december } = scenario;
      if (!december) throw new Error("the scenario has the December run");
      await saveYearEndDeclaration(
        tx,
        { year: 2026, employeeId, declaration: employeeDeclaration },
        { actor },
      );
      await saveYearEndDeclaration(
        tx,
        { year: 2026, employeeId: officerId, declaration: officerDeclaration },
        { actor },
      );
      await expectWithholdingMatchesSchedule(tx);

      const decemberWithholding = (await listPayrollSchedule(tx)).find(
        (row) => row.ruleKey === "payroll.withholding.2026-12",
      );
      if (!decemberWithholding) throw new Error("the December withholding deadline exists");
      const paymentWallet = await tx.wallet.findFirstOrThrow({ where: { name: "役員立替" } });
      const paidDeadline = await postPayrollPayment(
        tx,
        {
          calendarItemId: decemberWithholding.id,
          walletId: paymentWallet.id,
          paymentDate: "2026-12-30",
        },
        { actor },
      );
      const blocked = await rejectionOf(confirmYearEnd(tx, 2026, officerId, { actor }));
      expect((blocked as SettingsError).message).toMatch(
        /納付を取り消すか、精算先を翌年 1 月の給与/,
      );
      await cancelPayrollPayment(tx, decemberWithholding.id, { actor });
      const reopenedDeadline = (await listPayrollSchedule(tx)).find(
        (row) => row.id === decemberWithholding.id,
      );
      expect(reopenedDeadline).toMatchObject({ completedAt: null, paymentEntry: null });
      expect(
        await tx.journalEntry.findUniqueOrThrow({ where: { id: paidDeadline.entry.id } }),
      ).toMatchObject({ status: "voided" });
      await expectWithholdingMatchesSchedule(tx);

      // The employee: 不足 (collected from the December pay: 未払金〔給与〕 / 預り金〔源泉所得税〕).
      const shown = await previewYearEnd(tx, 2026, employeeId);
      const stale = await rejectionOf(
        confirmYearEnd(tx, 2026, employeeId, {
          actor,
          expected: {
            annualTax: shown.result.annualTax + 100n,
            difference: shown.result.difference,
          },
        }),
      );
      expect((stale as SettingsError).message).toMatch(/計算の結果が確認した内容と変わりました/);
      const shortfall = await confirmYearEnd(tx, 2026, employeeId, {
        actor,
        expected: { annualTax: shown.result.annualTax, difference: shown.result.difference },
      });
      expect(shortfall.result).toEqual(shown.result);
      expect(shortfall.result.difference).toBeGreaterThan(0n);
      expect(shortfall.settledRun).toEqual({
        id: december.id,
        payMonth: "2026-12",
        paymentDate: "2026-12-25",
      });
      expect(shortfall.settlementEntry?.entryDate).toBe("2026-12-25");
      expect(await postedLines(tx, shortfall.settlementEntry?.id ?? "")).toEqual([
        ["debit", "2100〔給与〕", shortfall.result.difference],
        ["credit", "2300〔源泉所得税〕", shortfall.result.difference],
      ]);
      const entry = await tx.journalEntry.findUniqueOrThrow({
        where: { id: shortfall.settlementEntry?.id ?? "" },
      });
      expect(entry).toMatchObject({ sourceKind: "payroll", sourceId: shortfall.id });
      expect(entry.description).toBe("年末調整の精算 2026年分");
      await expectWithholdingMatchesSchedule(tx);

      // The officer: 過納 (paid separately after the December payroll transfer is matched).
      const officer = await previewYearEnd(tx, 2026, officerId);
      expect(officer.result.annualTax).toBe(0n);
      expect(officer.result.settlement).toEqual({
        kind: "refund",
        label: "過納",
        amount: officer.totals.withheld,
      });
      const originalPayout = (await loadPayrollPayoutCandidates(tx)).find(
        (row) =>
          row.sourceKind === "monthly" &&
          row.sourceId === december.id &&
          row.employeeIds.includes(officerId),
      );
      expect(originalPayout).toBeDefined();
      const bank = await tx.wallet.findFirst({
        where: { isActive: true, kind: "bank", name: "架空銀行 普通" },
        select: { id: true },
      });
      if (!bank || !originalPayout) throw new Error("scenario needs a bank and the officer payout");
      const originalLineId = newId();
      await tx.walletTransaction.create({
        data: {
          id: originalLineId,
          walletId: bank.id,
          txnDate: toDbDate("2026-12-25"),
          amount: -originalPayout.amount,
          descriptionRaw: "給与 年調 二子",
          counterpartyRaw: "年調 二子",
          externalId: `year-end-base-${newId()}`,
        },
      });
      await payPayrollFromStatement(
        tx,
        {
          statementId: originalLineId,
          sourceKind: originalPayout.sourceKind,
          sourceId: originalPayout.sourceId,
          employeeIds: originalPayout.employeeIds,
        },
        { actor },
      );
      const refund = await confirmYearEnd(tx, 2026, officerId, { actor });
      expect(await postedLines(tx, refund.settlementEntry?.id ?? "")).toEqual([
        ["debit", "2300〔源泉所得税〕", officer.totals.withheld],
        ["credit", "2100〔給与〕", officer.totals.withheld],
      ]);
      const refundPayout = (await loadPayrollPayoutCandidates(tx)).find(
        (row) => row.sourceKind === "year_end" && row.sourceId === refund.id,
      );
      expect(refundPayout).toMatchObject({
        employeeIds: [officerId],
        amount: -refund.result.difference,
      });
      const refundRef = `payroll:${december.id}:${officerId}:year-end:${refund.id}`;
      const refundOptions = await loadTransferOptions(tx, "payroll", december.id, [refundRef], {
        payrollDetail: true,
      });
      expect(refundOptions.rows).toHaveLength(1);
      expect(refundOptions.rows[0]).toMatchObject({
        ref: refundRef,
        amount: -refund.result.difference,
      });
      expect(refundOptions.rows[0]?.label).toContain("年末調整還付");
      const refundLineId = newId();
      await tx.walletTransaction.create({
        data: {
          id: refundLineId,
          walletId: bank.id,
          txnDate: toDbDate("2026-12-28"),
          amount: -refundPayout!.amount,
          descriptionRaw: "年末調整還付 年調 二子",
          counterpartyRaw: "年調 二子",
          externalId: `year-end-refund-${newId()}`,
        },
      });
      const paidRefund = await payPayrollFromStatement(
        tx,
        {
          statementId: refundLineId,
          sourceKind: refundPayout!.sourceKind,
          sourceId: refundPayout!.sourceId,
          employeeIds: refundPayout!.employeeIds,
        },
        { actor },
      );
      expect(await postedLines(tx, paidRefund.id)).toEqual([
        ["debit", "2100〔給与〕", refundPayout!.amount],
        ["credit", "1100〔架空銀行 普通〕", refundPayout!.amount],
      ]);

      // Reopening both links cancels the payout records and their settlement entries. Re-matching
      // the salary after the refund was confirmed includes the refund exactly once in that transfer.
      await expect(
        reopenWalletTransaction(tx, refundLineId, { reason: "権限の確認" }, { actor }),
      ).rejects.toThrow("給与を扱う権限");
      const refundReopened = await reopenWalletTransaction(
        tx,
        refundLineId,
        { reason: "振込先を確認し直す" },
        { actor, payrollDetail: true },
      );
      expect(refundReopened.reversal).not.toBeNull();
      const salaryReopened = await reopenWalletTransaction(
        tx,
        originalLineId,
        { reason: "給与振込を照合し直す" },
        { actor, payrollDetail: true },
      );
      expect(salaryReopened.reversal).not.toBeNull();
      const adjustedPayout = (await loadPayrollPayoutCandidates(tx)).find(
        (row) =>
          row.sourceKind === "monthly" &&
          row.sourceId === december.id &&
          row.employeeIds.includes(officerId),
      );
      expect(adjustedPayout).toMatchObject({
        employeeIds: [officerId],
        yearEndRefundEmployeeIds: [officerId],
        amount: originalPayout.amount + refundPayout!.amount,
      });
      const adjustedLineId = newId();
      await tx.walletTransaction.create({
        data: {
          id: adjustedLineId,
          walletId: bank.id,
          txnDate: toDbDate("2026-12-29"),
          amount: -adjustedPayout!.amount,
          descriptionRaw: "給与振込 年末調整還付 年調 二子",
          counterpartyRaw: "年調 二子",
          externalId: `year-end-adjusted-${newId()}`,
        },
      });
      await payPayrollFromStatement(
        tx,
        {
          statementId: adjustedLineId,
          sourceKind: adjustedPayout!.sourceKind,
          sourceId: adjustedPayout!.sourceId,
          employeeIds: adjustedPayout!.employeeIds,
        },
        { actor },
      );
      expect(
        (await loadPayrollPayoutCandidates(tx)).some(
          (row) => row.sourceKind === "year_end" && row.sourceId === refund.id,
        ),
      ).toBe(false);
      expect(
        (
          await loadTransferOptions(tx, "payroll", december.id, [refundRef], {
            payrollDetail: true,
          })
        ).rows,
      ).toHaveLength(0);
      await expectWithholdingMatchesSchedule(tx);

      // Both settlements are in the December 源泉所得税 deadline, which stays positive.
      const slot = (await listPayrollSchedule(tx)).find(
        (row) => row.ruleKey === "payroll.withholding.2026-12",
      );
      expect(slot).toMatchObject({
        payMonths: ["2026-12"],
        bonusMonths: ["2026-12"],
        yearEndMonths: ["2026-12", "2026-12"],
        refundCarried: 0n,
      });
      const decemberTax = december.totals.incomeTax + scenario.decemberBonus.totals.incomeTax;
      expect(slot?.amount).toBe(
        decemberTax + shortfall.result.difference + refund.result.difference,
      );
      expect((await loadWithholdingSlipValues(tx, "2026-12"))?.totals).toMatchObject({
        shortage: shortfall.result.difference,
        excess: -refund.result.difference,
        applied: -refund.result.difference,
        taxDue: slot?.amount,
      });
      expect(slot?.amount ?? 0n).toBeGreaterThan(0n);

      // The audit log, the second confirmation, the declaration after 確定.
      const audit = await tx.auditLog.findFirstOrThrow({
        where: { action: "payroll_year_end.confirm", entityId: shortfall.id },
      });
      expect(audit.after).toMatchObject({
        year: 2026,
        employeeId,
        settledRunId: december.id,
        tableId: "year-end-2026",
        difference: shortfall.result.difference.toString(),
        settlementEntryId: shortfall.settlementEntry?.id,
        ruleKey: "payroll.withholding.2026-12",
      });
      const again = await rejectionOf(confirmYearEnd(tx, 2026, employeeId, { actor }));
      expect((again as SettingsError).message).toMatch(/2026 年分の年末調整は確定済みです/);
      const locked = await rejectionOf(
        saveYearEndDeclaration(
          tx,
          { year: 2026, employeeId, declaration: employeeDeclaration },
          { actor },
        ),
      );
      expect((locked as SettingsError).message).toMatch(/確定した後は申告を変えられません/);

      // The list and the screen show the confirmed records.
      const preview = await previewYearEnd(tx, 2026, employeeId);
      expect(preview.confirmed?.id).toBe(shortfall.id);
      expect(preview.blockers).toEqual([]);
      const overview = await loadYearEnd(tx, 2026);
      expect(
        overview.rows
          .filter((row) => [officerId, employeeId].includes(row.employee.id))
          .map((row) => row.confirmed?.id),
      ).toEqual([refund.id, shortfall.id]);

      // 源泉徴収簿: the December pay, both bonuses, and the confirmed 年末調整.
      const ledger = await loadWithholdingLedger(tx, 2026, employeeId);
      if (!ledger) throw new Error("the employee has a 源泉徴収簿");
      expect(ledger.months.map((month) => [month.payMonth, month.adjustment])).toEqual([
        ["2026-12", -100n],
      ]);
      expect(ledger.bonuses.map((row) => [row.title, row.paymentDate])).toEqual([
        ["秋季賞与", "2026-10-15"],
        ["冬季賞与", "2026-12-10"],
      ]);
      expect(ledger.months[0]?.dependents).toBe(1);
      expect(ledger.totals.withheld + ledger.totals.bonusWithheld).toBe(
        shortfall.result.withheld - 20_000n,
      );
      expect(ledger.yearEnd).toMatchObject({ state: "confirmed", result: shortfall.result });
      expect(await loadWithholdingLedger(tx, 2026, "emp_unknown")).toBeNull();
    });
  }, 180_000);

  it("keeps a confirmed 年末調整 append-only and checks its columns", async () => {
    await inScenario({ december: true }, async (tx, { officerId }) => {
      await saveYearEndDeclaration(
        tx,
        { year: 2026, employeeId: officerId, declaration: officerDeclaration },
        { actor },
      );
      const record = await confirmYearEnd(tx, 2026, officerId, { actor });

      /** A statement that must fail, inside a savepoint so the scenario's transaction goes on. */
      async function rejected(sql: string, ...values: unknown[]): Promise<string> {
        await tx.$executeRawUnsafe("SAVEPOINT year_end_guard");
        try {
          await tx.$executeRawUnsafe(sql, ...values);
        } catch (error) {
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT year_end_guard");
          return error instanceof Error ? error.message : String(error);
        }
        throw new Error(`expected a rejection: ${sql}`);
      }

      expect(
        await rejected(
          `UPDATE "payroll_year_end" SET "confirmed_by" = 'someone' WHERE "id" = $1`,
          record.id,
        ),
      ).toMatch(/ledger guard: payroll_year_end is append-only \(UPDATE/);
      expect(await rejected(`DELETE FROM "payroll_year_end" WHERE "id" = $1`, record.id)).toMatch(
        /ledger guard: payroll_year_end is append-only \(DELETE/,
      );
      expect(await rejected(`TRUNCATE "payroll_year_end"`)).toMatch(
        /ledger guard: TRUNCATE on payroll_year_end is not allowed/,
      );
      // 過不足 and the settlement entry go together.
      expect(
        await rejected(
          `INSERT INTO "payroll_year_end" ("id", "year", "employee_id", "settled_run_id", "table_id", "snapshot", "annual_tax", "difference", "settlement_entry_id", "confirmed_by")
           SELECT 'year_end_check', 2025, "employee_id", "settled_run_id", "table_id", "snapshot", 0, 100, NULL, 'tester@example.com'
           FROM "payroll_year_end" WHERE "id" = $1`,
          record.id,
        ),
      ).toMatch(/payroll_year_end_settlement_entry_iff_difference/);
      expect(
        await tx.payrollYearEnd.findUnique({ where: { id: record.id }, select: { id: true } }),
      ).toEqual({ id: record.id });
    });
  }, 180_000);
});
